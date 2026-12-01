import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { validatePlannedThings } from '../src/vacation/chat-planned-thing-validation.mjs';
import { customerNamedActivity } from '../src/vacation/trip-intake-classify.mjs';
import { isNegatedItemMention, isValidTripStateItemLabel } from '../src/vacation/trip-state-action-input.mjs';
import { sanitizeCustomerTripTitle } from '../src/vacation/trip-state-action-site.mjs';
import { createTripStateActionStore } from '../src/vacation/trip-state-action-store.mjs';
import { createTripStateActions } from '../src/vacation/trip-state-actions.mjs';
import { prepareProactiveTripState, verifiedHeaderDelta } from '../src/vacation/trip-state-proactive.mjs';
import { buildProactivePlan, proactiveCriteria } from '../src/vacation/trip-state-proactive-plan.mjs';
import { createTripStateRevisionStore } from '../src/vacation/trip-state-revision-store.mjs';
import { projectTravelSummaryFromRevision } from '../src/vacation/vk-travel-summary.mjs';

const readText = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const ajv = new Ajv2020({ strictRequired: false, strictTypes: false });
addFormats(ajv);
const validateState = ajv.compile(JSON.parse(readText('../src/vacation/trip-state.schema.json')));

assert.equal(sanitizeCustomerTripTitle('Orlando theme parks, FL harness'), 'Orlando theme parks, FL');
assert.equal(sanitizeCustomerTripTitle('Orlando theme parks, FL (harness)'), 'Orlando theme parks, FL');
assert.equal(sanitizeCustomerTripTitle('[harness] Orlando Family Trip'), 'Orlando Family Trip');
assert.equal(sanitizeCustomerTripTitle('Orlando - harness'), 'Orlando');
assert.equal(sanitizeCustomerTripTitle('harness'), null);
assert.equal(sanitizeCustomerTripTitle('Harbor City Family Trip'), 'Harbor City Family Trip');

{
  const badYear = verifiedHeaderDelta(
    { ok: true, destination: 'Orlando', hasDates: true, startDate: '2025-04-05', endDate: '2025-04-09' },
    'We are going to Orlando April 5 to April 9, 2027.',
  );
  assert.equal(badYear.startDate, null);
  assert.equal(badYear.endDate, null);

  const casualDay = verifiedHeaderDelta(
    { ok: true, destination: 'Orlando', hasDates: true, startDate: '2027-04-05', endDate: '2027-04-05' },
    'What do we have on April 5 in Orlando?',
  );
  assert.equal(casualDay.confirmDateChange, false);
  assert.equal(casualDay.confirmSingleDay, false);

  const explicitMove = verifiedHeaderDelta(
    { ok: true, destination: 'Orlando', hasDates: true, startDate: '2028-04-12', endDate: '2028-04-16' },
    'Actually, let us move the trip to April 12 to April 16, 2028.',
  );
  assert.equal(explicitMove.startDate, '2028-04-12');
  assert.equal(explicitMove.endDate, '2028-04-16');
  assert.equal(explicitMove.confirmDateChange, true);
  assert.deepEqual(explicitMove.statedYears, ['2028']);
}

for (const bad of [
  'to the plan',
  'notes',
  'or change anything',
  "don't add rental car or ground transport",
  "any rental car or ground transport while that's open",
  'Purple seventy bicycle',
  'Purple Seventy Bicycle',
  'asdfghjkl',
  'the plan',
  'harness',
]) {
  assert.equal(isValidTripStateItemLabel(bad), false, `expected reject: ${bad}`);
}

for (const good of [
  'Magic Kingdom',
  'EPCOT',
  'Harbor Lighthouse Museum',
  'On the Waterfront Café',
  'Lake Buena Vista hotel (TBD)',
  'quiet morning walk',
  'Botanical Gardens',
]) {
  assert.equal(isValidTripStateItemLabel(good), true, `expected accept: ${good}`);
}

{
  const negatedLine = "Please don't add rental car or ground transport while that's open.";
  const carStart = negatedLine.indexOf('rental car');
  const groundStart = negatedLine.indexOf('ground transport');
  assert.equal(isNegatedItemMention(negatedLine, carStart, carStart + 'rental car'.length), true);
  assert.equal(isNegatedItemMention(negatedLine, groundStart, groundStart + 'ground transport'.length), true);

  const contrastLine = "We don't want a rental car, but please add Magic Kingdom.";
  const mkStart = contrastLine.indexOf('Magic Kingdom');
  assert.equal(isNegatedItemMention(contrastLine, mkStart, mkStart + 'Magic Kingdom'.length), false);

  assert.equal(customerNamedActivity("Please don't add rental car or ground transport while that's open."), null);
  assert.equal(customerNamedActivity('Can we add to the plan?'), null);
  assert.equal(customerNamedActivity('Please add notes.'), null);
  assert.equal(customerNamedActivity("Don't add or change anything."), null);
  assert.equal(customerNamedActivity('Add Purple seventy bicycle.'), null);
  assert.equal(customerNamedActivity('Add Magic Kingdom.')?.title, 'Magic Kingdom');

  const filtered = validatePlannedThings([
    { title: 'to the plan', category: 'activity' },
    { title: 'notes', category: 'activity' },
    { title: 'or change anything', category: 'activity' },
    { title: "don't add rental car or ground transport", category: 'car' },
    { title: 'Purple seventy bicycle', category: 'activity' },
    { title: 'Magic Kingdom', category: 'activity' },
  ], { customerOnly: true });
  assert.deepEqual(filtered.map((item) => item.title), ['Magic Kingdom']);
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
  const statement = parts.reduce((out, part, index) => (index ? `${out}$${index}${part}` : part), '');
  return (await raw.query(statement, params)).rows;
};

try {
  for (const migration of ['001_vacation_mvp', '003_trip_things_source', '010_vacation_trip_state_actions', '011_vacation_trip_state_revisions']) {
    await raw.exec(readText(`../db/migrations/${migration}.sql`));
  }

  const ownerId = '85b0757c-a9d7-4bb0-96d4-78c28a4c86d5';
  const tripId = 'b24d0645-8dea-4cbe-97de-fce01f5a4814';
  await db`insert into customers (id, email, display_name) values (${ownerId}, 'sofia@example.invalid', 'Sofia Lopez')`;
  await db`
    insert into trips (id, customer_id, title, destination, start_date, end_date, status, metadata)
    values (
      ${tripId}, ${ownerId}, 'Orlando theme parks, FL harness', 'Orlando theme parks, FL',
      '2027-04-05', '2027-04-09', 'planning',
      ${{ trip_state_actions: true, intakeShare: true }}
    )
  `;

  const tripRow = {
    id: tripId,
    customer_id: ownerId,
    title: 'Orlando theme parks, FL harness',
    destination: 'Orlando theme parks, FL',
    start_date: '2027-04-05',
    end_date: '2027-04-09',
    status: 'planning',
    metadata: { trip_state_actions: true, intakeShare: true },
  };

  const stubSearch = async ({ key, turn, destination }) => ({
    research: { key, state: 'complete', turn, areas: [destination], gaps: [] },
    candidates: {
      'cand-hotel': {
        type: 'hotel', title: 'Lake Buena Vista Resort', area: destination,
        source: 'vk_search', result_id: 'vk-lbv-1', turn, facts: [],
      },
      'cand-park': {
        type: 'park', title: 'Animal Kingdom', area: destination,
        source: 'vk_search', result_id: 'vk-ak-1', turn, facts: [],
      },
    },
  });

  const turn1Text = "Hi, I'm Sofia planning Orlando theme parks, FL April 5 to April 9, 2027 with my husband Mateo and our kids ages 6 and 9. We want Magic Kingdom. Please don't add rental car or ground transport while that's open. Purple seventy bicycle.";
  const turn1Things = [
    { name: 'Magic Kingdom', kind: 'park', when: 'April 6' },
    { name: 'rental car', kind: 'car', when: '' },
    { name: 'ground transport', kind: 'car', when: '' },
    { name: 'to the plan', kind: 'activity', when: '' },
    { name: 'notes', kind: 'activity', when: '' },
    { name: 'or change anything', kind: 'activity', when: '' },
    { name: 'Purple seventy bicycle', kind: 'activity', when: '' },
  ];
  const rev1 = await prepareProactiveTripState({
    trip: tripRow,
    requestId: 'req-1304-t1',
    turn: 1,
    actorId: ownerId,
    classification: {
      ok: true,
      destination: 'Orlando theme parks, FL',
      hasDates: true,
      startDate: '2027-04-05',
      endDate: '2027-04-09',
      things: turn1Things,
      roster: [
        { name: 'Sofia', role: 'owner', age: null },
        { name: 'Mateo', role: 'collaborator', age: null },
      ],
    },
    text: turn1Text,
    history: [],
    wantedThings: turn1Things,
    env: {},
    pool,
    searchImpl: stubSearch,
  });
  const state1 = JSON.parse(rev1.state_json);
  assert.equal(validateState(state1), true, ajv.errorsText(validateState.errors));
  assert.equal(state1.saved.trip.title, 'Orlando theme parks, FL');
  assert.equal(state1.saved.trip.start, '2027-04-05');
  assert.equal(state1.saved.trip.end, '2027-04-09');
  const [dbTrip1] = await db`select title, start_date::text, end_date::text from trips where id = ${tripId}`;
  assert.equal(dbTrip1.title, 'Orlando theme parks, FL');
  assert.equal(dbTrip1.start_date, '2027-04-05');
  assert.equal(dbTrip1.end_date, '2027-04-09');

  const savedTitles1 = Object.values(state1.saved.items).map((item) => item.title);
  assert.ok(savedTitles1.includes('Magic Kingdom'));
  for (const forbidden of ['rental car', 'ground transport', 'to the plan', 'notes', 'or change anything', 'Purple seventy bicycle']) {
    assert.equal(savedTitles1.includes(forbidden), false, `garbage item persisted: ${forbidden}`);
  }
  assert.deepEqual(state1.saved.unassigned, []);

  const travelers1 = Object.values(state1.saved.travelers);
  assert.equal(travelers1.find((t) => t.name === 'Sofia')?.relation, 'self');
  assert.equal(travelers1.find((t) => t.name === 'Mateo')?.relation, 'husband');
  assert.deepEqual(travelers1.filter((t) => t.relation === 'child').map((t) => t.age).sort(), ['6', '9']);

  const rev2 = await prepareProactiveTripState({
    trip: tripRow,
    requestId: 'req-1304-t2',
    turn: 2,
    actorId: ownerId,
    classification: {
      ok: true,
      destination: 'Orlando theme parks, FL',
      hasDates: true,
      startDate: '2025-04-05',
      endDate: '2025-04-09',
      things: [],
      roster: [
        { name: 'Sofia Lopez', role: 'owner', age: null },
        { name: 'Mateo', role: 'collaborator', age: null },
      ],
    },
    text: 'Sofia Lopez here, checking April 5 to April 9 with Mateo.',
    history: [{ turn: 1, text: turn1Text, things: turn1Things }],
    wantedThings: [],
    env: {},
    pool,
    searchImpl: stubSearch,
  });
  const state2 = JSON.parse(rev2.state_json);
  assert.equal(validateState(state2), true, ajv.errorsText(validateState.errors));
  assert.equal(state2.saved.trip.start, '2027-04-05');
  assert.equal(state2.saved.trip.end, '2027-04-09');
  assert.equal(state2.disclosed.dates?.value, '2027-04-05 – 2027-04-09');
  assert.equal(Object.keys(state2.saved.days).length, 5);

  const travelers2 = Object.values(state2.saved.travelers);
  assert.equal(travelers2.filter((t) => t.name && t.name.startsWith('Sofia')).length, 1);
  assert.equal(travelers2.find((t) => t.relation === 'self')?.name, 'Sofia Lopez');
  assert.equal(travelers2.find((t) => t.name === 'Mateo')?.relation, 'husband');
  assert.deepEqual(travelers2.filter((t) => t.relation === 'child').map((t) => t.age).sort(), ['6', '9']);

  const rev3 = await prepareProactiveTripState({
    trip: tripRow,
    requestId: 'req-1304-t3',
    turn: 3,
    actorId: ownerId,
    classification: {
      ok: true,
      destination: 'Orlando theme parks, FL',
      hasDates: true,
      startDate: '2025-04-05',
      endDate: '2025-04-05',
      things: [],
      inviteeName: 'Mateo',
      roster: [
        { name: 'Leo', role: 'child', age: 6 },
        { name: 'Mateo Lopez', role: 'collaborator', age: null },
      ],
    },
    text: 'On April 5 our 6-year-old Leo wants pool time. Also please hold off on sending the edit invite for Mateo Lopez for now.',
    history: [{ turn: 1, text: turn1Text, things: turn1Things }],
    wantedThings: [],
    env: {},
    pool,
    searchImpl: stubSearch,
  });
  const state3 = JSON.parse(rev3.state_json);
  assert.equal(validateState(state3), true, ajv.errorsText(validateState.errors));
  assert.equal(state3.saved.trip.start, '2027-04-05');
  assert.equal(state3.saved.trip.end, '2027-04-09');
  assert.equal(Object.keys(state3.saved.days).length, 5);

  const travelers3 = Object.values(state3.saved.travelers);
  assert.equal(travelers3.length, 4);
  assert.equal(travelers3.find((t) => t.relation === 'self')?.name, 'Sofia Lopez');
  assert.equal(travelers3.find((t) => t.relation === 'husband')?.name, 'Mateo');
  assert.equal(travelers3.find((t) => t.age === '6')?.name, 'Leo');
  assert.equal(travelers3.find((t) => t.age === '9')?.name, null);

  const heldInvites3 = Object.values(state3.saved.invites);
  assert.equal(heldInvites3.length, 1);
  assert.equal(heldInvites3[0].name, 'Mateo Lopez');
  assert.equal(heldInvites3[0].access, 'edit');
  assert.equal(heldInvites3[0].status, 'held');
  assert.equal(state3.capabilities.email, 'held');
  assert.equal(state3.capabilities.actions.invite_collaborator.reason, 'on_hold');
  assert.equal(state3.account.invites.held, 1);

  const rev4 = await prepareProactiveTripState({
    trip: tripRow,
    requestId: 'req-1304-t4',
    turn: 4,
    actorId: ownerId,
    classification: {
      ok: true,
      destination: 'Orlando theme parks, FL',
      hasDates: false,
      startDate: '',
      endDate: '',
      things: [],
      roster: [{ name: 'Mateo Lopez', role: 'collaborator', age: null }],
    },
    text: 'Mateo Lopez asked what time Magic Kingdom opens.',
    history: [{ turn: 1, text: turn1Text, things: turn1Things }],
    wantedThings: [],
    env: {},
    pool,
    searchImpl: stubSearch,
  });
  const state4 = JSON.parse(rev4.state_json);
  assert.equal(validateState(state4), true, ajv.errorsText(validateState.errors));
  assert.equal(Object.values(state4.saved.invites).length, 1);
  assert.equal(Object.values(state4.saved.invites)[0].status, 'held');
  assert.equal(Object.values(state4.saved.invites)[0].name, 'Mateo Lopez');
  assert.equal(Object.values(state4.saved.travelers).find((t) => t.relation === 'husband')?.name, 'Mateo Lopez');
  assert.equal(Object.values(state4.saved.travelers).length, 4);

  const summary4 = projectTravelSummaryFromRevision(rev4);
  assert.equal(summary4.trip.title, 'Orlando theme parks, FL');
  assert.equal(summary4.trip.start, '2027-04-05');
  assert.equal(summary4.trip.end, '2027-04-09');
  assert.equal(summary4.invites.length, 1);
  assert.equal(summary4.invites[0].name, 'Mateo Lopez');
  assert.equal(summary4.invites[0].status, 'held');

  const actionStore = createTripStateActionStore({ env: {}, pool });
  const actions = createTripStateActions({ env: {}, store: actionStore });
  const negatedActionText = "Please don't add rental car or ground transport while that's open. Purple seventy bicycle. Add to the plan.";
  const deniedArgs = [
    { type: 'ground_ride', label: 'rental car', evidence: 'car', details: { mode: 'rental', between: ['rental car', 'ground transport'] } },
    { type: 'activity', label: 'Purple seventy bicycle', evidence: 'nonsense' },
    { type: 'activity', label: 'to the plan', evidence: 'scrap' },
  ];
  for (const args of deniedArgs) {
    const start = negatedActionText.indexOf(args.label);
    const res = await actions.execute({
      context: {
        trip: tripRow,
        tripId,
        actorId: ownerId,
        requestId: `req-deny-${args.evidence}`,
        operationKey: `deny-${args.evidence}`,
        turn: 5,
        state: state4,
        siteRevision: state4.saved.site_revision,
        customerText: negatedActionText,
        authority: {
          source: 'customer',
          id: 'current',
          commands: [{ op: 'add_named_item', args }],
          spans: { [args.evidence]: { kind: 'place', start, end: start + args.label.length } },
        },
      },
      op: 'add_named_item',
      args,
    });
    assert.equal(res.status.result, 'denied', `expected denied for ${args.label}`);
  }

  const holdUpgradeText = 'Hold the edit invite for Mateo.';
  const holdRes = await actions.execute({
    context: {
      trip: tripRow,
      tripId,
      actorId: ownerId,
      requestId: 'req-hold-dedupe',
      operationKey: 'hold-dedupe',
      turn: 5,
      state: state4,
      siteRevision: state4.saved.site_revision,
      customerText: holdUpgradeText,
      authority: {
        source: 'customer',
        id: 'current',
        commands: [{ op: 'hold_invite', args: { name: 'Mateo', access: 'edit' } }],
        spans: { grant: { kind: 'access_grant', name: 'Mateo', access: 'edit', start: 0, end: holdUpgradeText.length } },
      },
    },
    op: 'hold_invite',
    args: { name: 'Mateo', access: 'edit' },
  });
  assert.equal(holdRes.status.result, 'no_change');
  assert.equal(Object.keys(holdRes.state.saved.invites).length, 1);

  const planCheck = buildProactivePlan({
    state: state4,
    saved: state4.saved,
    history: [{
      turn: 1,
      text: "Don't add rental car. Purple seventy bicycle. Notes. To the plan. Or change anything.",
      things: [
        { name: 'rental car', kind: 'car', when: '' },
        { name: 'Purple seventy bicycle', kind: 'activity', when: '' },
        { name: 'Notes', kind: 'activity', when: '' },
        { name: 'To the plan', kind: 'activity', when: '' },
        { name: 'Or change anything', kind: 'activity', when: '' },
      ],
    }],
    criteria: proactiveCriteria(state4, []),
    key: 'plan-check-1304',
  });
  assert.equal(planCheck.operations.some((op) => /rental car|bicycle|notes|to the plan|change anything/i.test(op.args?.label || '')), false);

  const revStore = createTripStateRevisionStore({ env: {}, pool });
  const unchangedHeader = await revStore.syncHeader({
    tripId,
    actorId: ownerId,
    startDate: '2025-04-05',
    endDate: '2025-04-05',
  });
  assert.equal(unchangedHeader.start_date, '2027-04-05');
  assert.equal(unchangedHeader.end_date, '2027-04-09');

  const confirmedMove = await revStore.syncHeader({
    tripId,
    actorId: ownerId,
    startDate: '2028-04-12',
    endDate: '2028-04-16',
    confirmDateChange: true,
    statedYears: ['2028'],
  });
  assert.equal(confirmedMove.start_date, '2028-04-12');
  assert.equal(confirmedMove.end_date, '2028-04-16');

  const blockedOneDay = await revStore.syncHeader({
    tripId,
    actorId: ownerId,
    startDate: '2028-04-12',
    endDate: '2028-04-12',
    confirmDateChange: true,
    statedYears: ['2028'],
  });
  assert.equal(blockedOneDay.start_date, '2028-04-12');
  assert.equal(blockedOneDay.end_date, '2028-04-16');

  const confirmedOneDay = await revStore.syncHeader({
    tripId,
    actorId: ownerId,
    startDate: '2028-04-12',
    endDate: '2028-04-12',
    confirmDateChange: true,
    confirmSingleDay: true,
    statedYears: ['2028'],
  });
  assert.equal(confirmedOneDay.start_date, '2028-04-12');
  assert.equal(confirmedOneDay.end_date, '2028-04-12');

  await db`
    insert into vacation_web_access_grants (owner_customer_id, trip_id, email, display_name, role, status)
    values (${ownerId}, ${tripId}, 'pat@example.invalid', 'Pat', 'web_editor', 'invited')
  `;
  const rev5 = await revStore.prepare({
    trip: confirmedOneDay,
    requestId: 'req-1304-t5',
    turn: 6,
    actorId: ownerId,
    text: 'Checking pending invites.',
  });
  const state5 = JSON.parse(rev5.state_json);
  assert.equal(validateState(state5), true, ajv.errorsText(validateState.errors));
  assert.ok(Object.values(state5.saved.invites).some((inv) => inv.name === 'Mateo Lopez' && inv.status === 'held'));
  assert.ok(Object.values(state5.saved.invites).some((inv) => inv.name === 'Pat' && inv.status === 'sent'));
  assert.deepEqual(state5.account.invites, { held: 1, pending: 1, accepted: 0 });
} finally {
  await raw.close();
}

console.log('test_trip_state_dates_items_travelers_invites_1304: ok');
