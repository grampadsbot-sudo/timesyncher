import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { HOUSEHOLD_PLAN_YEAR_LINE } from '../src/vacation/household-plan-year-copy.mjs';
import { STATIC_REPLY_RULES } from '../src/vacation/reply-prompt-sections.mjs';
import {
  DEFAULT_ACCESS_RIGHTS,
  DEFAULT_PRODUCT_FACTS,
  tripStateCapabilities,
} from '../src/vacation/trip-state-action-registry.mjs';
import {
  TRIP_STATE_SYSTEM_INSTRUCTION,
  buildTripStateChatCall,
  buildTripStateJevPayload,
  pinTripStateContext,
  selectBoundedTripState,
} from '../src/vacation/trip-state-model-context.mjs';
import {
  buildTripStateAccount,
  createTripStateRevisionStore,
} from '../src/vacation/trip-state-revision-store.mjs';

const readText = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const ajv = new Ajv2020({ strictRequired: false, strictTypes: false });
addFormats(ajv);
const schema = JSON.parse(readText('../src/vacation/trip-state.schema.json'));
const validateState = ajv.compile(schema);
const validateAccount = ajv.compile({ ...schema.$defs.account, $defs: schema.$defs });

{
  const caps = tripStateCapabilities({ env: {} });
  assert.ok(Array.isArray(caps.access_rights.view) && caps.access_rights.view.length > 0);
  assert.ok(Array.isArray(caps.access_rights.edit_after_accept) && caps.access_rights.edit_after_accept.length > 0);
  assert.ok(caps.access_rights.view.some((line) => /without signing in/i.test(line)));
  assert.ok(caps.access_rights.view.some((line) => /cannot edit/i.test(line)));
  assert.ok(caps.access_rights.edit_after_accept.some((line) => /email invite/i.test(line) && /accept/i.test(line)));
  assert.ok(caps.access_rights.edit_after_accept.some((line) => /vacation owner/i.test(line)));

  assert.ok(Array.isArray(caps.product_facts) && caps.product_facts.length >= 4);
  const factKeys = new Set(caps.product_facts.map((row) => row.key));
  for (const key of ['family_sharing', 'collaborator_invites', 'keepsake_book', 'plan_coverage']) {
    assert.ok(factKeys.has(key), `missing product fact ${key}`);
  }
  assert.ok(caps.product_facts.some((row) => row.value.includes(HOUSEHOLD_PLAN_YEAR_LINE)));

  caps.access_rights.view.push('mutated');
  caps.product_facts[0].value = 'mutated';
  const fresh = tripStateCapabilities({ env: {} });
  assert.deepEqual(fresh.access_rights.view, [...DEFAULT_ACCESS_RIGHTS.view]);
  assert.equal(fresh.product_facts[0].value, DEFAULT_PRODUCT_FACTS[0].value);

  const customRights = { view: ['Custom viewer rule.'], edit_after_accept: ['Custom editor rule.'] };
  const customFacts = [{ key: 'custom_fact', value: 'Custom catalog detail.', catalog_revision: 'custom-v1' }];
  const overridden = tripStateCapabilities({ env: {}, accessRights: customRights, productFacts: customFacts });
  assert.deepEqual(overridden.access_rights, customRights);
  assert.deepEqual(overridden.product_facts, customFacts);
}

{
  const validOwner = buildTripStateAccount({
    trip: { metadata: {} },
    grant: 'owner',
    entitlement: { plan: 'unlimited', status: 'active', metadata: {} },
  });
  assert.equal(validateAccount(validOwner), true, ajv.errorsText(validateAccount.errors));
  assert.equal(validOwner.role, 'owner');
  assert.equal(validOwner.status, 'owner_active');
  assert.equal(validOwner.plan, 'unlimited');
  assert.equal(validOwner.coupon, false);
  assert.ok(validOwner.coverage.includes(HOUSEHOLD_PLAN_YEAR_LINE));

  const unknownOwner = buildTripStateAccount({ trip: { metadata: {} }, grant: 'owner' });
  assert.equal(validateAccount(unknownOwner), true, ajv.errorsText(validateAccount.errors));
  assert.equal(unknownOwner.role, 'owner');
  assert.equal(unknownOwner.status, 'unknown');
  assert.equal(unknownOwner.plan, 'unknown');
  assert.equal(unknownOwner.coupon, false);

  const collaboratorAccount = buildTripStateAccount({ trip: { metadata: {} }, grant: 'collaborator' });
  assert.equal(validateAccount(collaboratorAccount), true, ajv.errorsText(validateAccount.errors));
  assert.equal(collaboratorAccount.role, 'collaborator');
  assert.equal(collaboratorAccount.status, 'collaborator_active');
  assert.equal(collaboratorAccount.plan, 'unknown');

  assert.equal(validateAccount({ ...validOwner, fabricated_billing_id: 'bad' }), false);
  assert.equal(validateAccount({ ...validOwner, status: 'made_up' }), false);
  assert.equal(validateAccount({ ...validOwner, plan: 'enterprise' }), false);
  assert.equal(validateAccount({ ...validOwner, invites: { held: -1, pending: 0, accepted: 0 } }), false);
}

{
  const bannedPhrases = [
    'the vacation state I can see',
    'vacation state',
    'Trip State',
    'self entry',
    'active since turn',
    'the record I can see',
    'record I can see',
  ];
  for (const [label, prompt] of [
    ['TRIP_STATE_SYSTEM_INSTRUCTION', TRIP_STATE_SYSTEM_INSTRUCTION],
    ['STATIC_REPLY_RULES', STATIC_REPLY_RULES],
  ]) {
    for (const phrase of bannedPhrases) {
      assert.equal(prompt.includes(phrase), true, `${label} must explicitly ban "${phrase}"`);
    }
    assert.match(prompt, /plain English/i, `${label} must require plain English`);
    assert.match(prompt, /account/i, `${label} must reference verified account`);
    assert.match(prompt, /access_rights/i, `${label} must reference access_rights`);
    assert.match(prompt, /product_facts/i, `${label} must reference product_facts`);
  }
}

const raw = new PGlite({ extensions: { pgcrypto } });
let serial = Promise.resolve();
const pool = {
  async connect() {
    const prior = serial;
    let release;
    serial = new Promise((resolve) => { release = resolve; });
    await prior;
    return { query: raw.query.bind(raw), release };
  },
};
const db = async (parts, ...params) => {
  const sql = parts.reduce((out, part, index) => (index ? `${out}$${index}${part}` : part), '');
  return (await raw.query(sql, params)).rows;
};

try {
  await raw.exec(readText('../db/migrations/001_vacation_mvp.sql'));
  await raw.exec(readText('../db/migrations/003_trip_things_source.sql'));
  await raw.exec(readText('../db/migrations/010_vacation_trip_state_actions.sql'));
  await raw.exec(readText('../db/migrations/011_vacation_trip_state_revisions.sql'));

  const ownerId = '85b0757c-a9d7-4bb0-96d4-78c28a4c86d5';
  const tripId = 'b24d0645-8dea-4cbe-97de-fce01f5a4814';
  const couponId = '95c1868d-b0e8-4cc1-a7e5-89d39b5d97e6';
  const trip = {
    id: tripId,
    customer_id: ownerId,
    title: 'Harbor Family Vacation',
    destination: 'Harbor City',
    start_date: '2027-04-05',
    end_date: '2027-04-09',
    status: 'planning',
    metadata: { trip_state_actions: true, intakeShare: true },
  };
  await db`insert into customers (id, email, display_name) values (${ownerId}, 'owner@example.com', 'Owner')`;
  await db`
    insert into trips (id, customer_id, title, destination, start_date, end_date, status, metadata)
    values (${tripId}, ${ownerId}, ${trip.title}, ${trip.destination}, ${trip.start_date}, ${trip.end_date}, ${trip.status}, ${trip.metadata})
  `;

  const store = createTripStateRevisionStore({ env: {}, pool });

  const revUnknown = await store.prepare({
    trip, requestId: 'req-unknown', turn: 1, actorId: ownerId, text: 'Is my account active?',
  });
  const stateUnknown = JSON.parse(revUnknown.state_json);
  assert.equal(validateState(stateUnknown), true, ajv.errorsText(validateState.errors));
  assert.deepEqual(stateUnknown.account, {
    role: 'owner',
    status: 'unknown',
    plan: 'unknown',
    coverage: 'You are the vacation owner; billing and plan coverage details are not recorded on this vacation yet.',
    coupon: false,
    invites: { held: 0, pending: 0, accepted: 0 },
  });
  assert.ok(stateUnknown.capabilities.access_rights.view.length > 0);
  assert.ok(stateUnknown.capabilities.access_rights.edit_after_accept.length > 0);
  assert.ok(stateUnknown.capabilities.product_facts.length > 0);

  await db`
    insert into entitlements (customer_id, trip_id, plan, status, metadata)
    values (${ownerId}, ${tripId}, 'single', 'active', ${{ source: 'stripe_purchase' }})
  `;
  const revSingle = await store.prepare({
    trip, requestId: 'req-single', turn: 2, actorId: ownerId, text: 'What plan am I on?',
  });
  const stateSingle = JSON.parse(revSingle.state_json);
  assert.equal(validateState(stateSingle), true, ajv.errorsText(validateState.errors));
  assert.equal(stateSingle.account.status, 'owner_active');
  assert.equal(stateSingle.account.plan, 'single');
  assert.equal(stateSingle.account.coupon, false);

  await db`
    insert into checkout_coupons (id, code_hash, code_hint, label)
    values (${couponId}, 'hash-test-coupon', 'TES...PON', 'Test coupon')
  `;
  await db`
    insert into checkout_coupon_redemptions (coupon_id, customer_id, trip_id, plan, status, metadata)
    values (${couponId}, ${ownerId}, ${tripId}, 'unlimited', 'redeemed', ${{ source: 'coupon_checkout' }})
  `;
  await db`
    update entitlements
    set plan = 'unlimited', metadata = ${{ source: 'coupon_checkout', couponCheckout: true }}, updated_at = now()
    where customer_id = ${ownerId} and trip_id = ${tripId}
  `;
  await db`
    insert into vacation_trip_state_held_invites (trip_id, id, record)
    values (${tripId}, 'inv-held-1', ${{ name: 'Sam', access: 'edit', status: 'held', via: 'chat_action', turn: 3 }})
  `;
  await db`
    insert into vacation_web_access_grants (owner_customer_id, trip_id, email, display_name, role, status)
    values
      (${ownerId}, ${tripId}, 'pending@example.com', 'Pat', 'web_editor', 'invited'),
      (${ownerId}, ${tripId}, 'accepted@example.com', 'Alex', 'web_editor', 'accepted')
  `;
  await db`
    insert into vacation_collaborator_invites (owner_customer_id, trip_id, plan_code, scope, requested_for, status)
    values (${ownerId}, ${tripId}, 'telegram_collaborators_single_trip', 'single_trip', 'Jordan', 'paid')
  `;
  await db`
    insert into vacation_collaborators (owner_customer_id, trip_id, display_name, plan_code, scope, status)
    values (${ownerId}, ${tripId}, 'Taylor', 'telegram_collaborators_single_trip', 'single_trip', 'active')
  `;

  const revCoupon = await store.prepare({
    trip, requestId: 'req-coupon', turn: 3, actorId: ownerId, text: 'Who has access and what can they do?',
  });
  const stateCoupon = JSON.parse(revCoupon.state_json);
  assert.equal(validateState(stateCoupon), true, ajv.errorsText(validateState.errors));
  assert.equal(stateCoupon.account.role, 'owner');
  assert.equal(stateCoupon.account.status, 'test_coupon');
  assert.equal(stateCoupon.account.plan, 'unlimited');
  assert.equal(stateCoupon.account.coupon, true);
  assert.ok(stateCoupon.account.coverage.includes(HOUSEHOLD_PLAN_YEAR_LINE));
  assert.deepEqual(stateCoupon.account.invites, { held: 1, pending: 2, accepted: 2 });

  const pinned = pinTripStateContext(revCoupon, { customerTurn: 'What can an invited family member do?' });
  assert.deepEqual(pinned.state.account, stateCoupon.account);
  const bounded = selectBoundedTripState(stateCoupon, {
    customerTurn: 'What can an invited family member do?',
    targetTokens: 200,
    maxTokens: 200,
  });
  assert.equal(validateState(bounded), true, ajv.errorsText(validateState.errors));
  assert.deepEqual(bounded.account, stateCoupon.account);

  const chatCall = buildTripStateChatCall({
    tripStateContext: pinned,
    customerTurn: 'Is my account active and what can my spouse do if invited?',
  });
  const trustedPayload = JSON.parse(chatCall.messages[1].content[0].text);
  assert.deepEqual(trustedPayload.trip_state.account, stateCoupon.account);
  assert.ok(trustedPayload.trip_state.capabilities.access_rights.edit_after_accept.length > 0);
  assert.ok(trustedPayload.trip_state.capabilities.product_facts.length > 0);

  const jevPayload = buildTripStateJevPayload({
    tripStateContext: pinned,
    customerTurn: 'Is my account active?',
    draft: 'In the vacation state I can see, your self entry is active since turn 1.',
  });
  assert.match(jevPayload.questions.overall_quality.instructions, /internal database jargon/i);
  assert.match(jevPayload.questions.disposition.criteria.rewrite, /internal database jargon/i);
} finally {
  await raw.close();
}

console.log('test_trip_state_account_permissions_voice: ok');
