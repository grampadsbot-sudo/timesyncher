#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { finishTierRewrite, POST_INTAKE_COLLAB_COPY, produceLiveAppReply } from '../src/vacation/live-app-turn.mjs';
import { HOUSEHOLD_PLAN_YEAR_LINE } from '../src/vacation/household-plan-year-copy.mjs';
import { postIntakeCollabCopyMissing } from '../src/vacation/post-intake-collab-copy.mjs';
import { createTripStateActions } from '../src/vacation/trip-state-actions.mjs';
import { tripStateCapabilities } from '../src/vacation/trip-state-action-registry.mjs';
import { readTripStateSite } from '../src/vacation/trip-state-action-site.mjs';
import {
  TRIP_STATE_POST_INTAKE_INSTRUCTION,
  TRIP_STATE_REWRITE_INSTRUCTION,
  buildTripStateChatCall,
  pinTripStateContext,
} from '../src/vacation/trip-state-model-context.mjs';

const ajv = new Ajv2020({ strictRequired: false, strictTypes: false });
addFormats(ajv);
const validate = ajv.compile(JSON.parse(readFileSync(new URL('../src/vacation/trip-state.schema.json', import.meta.url), 'utf8')));

const BASE_INTENT = { intent: { asksPrice: false, asksAccess: false, pullsAccess: false, seats: [], ask: false } };
const OFFLINE_ENV = { OPENROUTER_API_KEY: 'test-key-offline' };

const tripId = 'cbb020d4-a8e4-4bc5-9150-d7712230adfa';
const actorId = '31606504-cd3e-460d-8fbf-ff35e23a8205';
const trip = {
  id: tripId,
  customer_id: actorId,
  title: 'Harbor City Family Vacation',
  destination: 'Harbor City',
  start_date: '2027-04-05',
  end_date: '2027-04-09',
  status: 'onboarding',
  metadata: { trip_state_actions: true, intakeShare: true },
};
const intakeCustomerText = 'We are planning a Harbor City vacation from April 5 to April 9, 2027 with my husband and our two kids ages 6 and 9.';
const followUpText = 'Can we keep Tuesday morning relaxed?';

const postIntakeModelReply = [
  'I am building your itinerary for Harbor City from April 5 to April 9, 2027.',
  'View access lets family and friends see the vacation days without signing in, and edit access lets them add notes after you approve an email invite.',
  HOUSEHOLD_PLAN_YEAR_LINE,
  'Where are you planning to stay?',
].join(' ');
const bareModelReply = 'I have your Harbor City dates from April 5 to April 9, 2027. Where are you planning to stay?';

async function withMockFetch(handler, fn) {
  const original = globalThis.fetch;
  const originalPath = process.env.PATH;
  globalThis.fetch = handler;
  process.env.PATH = '/nonexistent';
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
  }
}

function systemTextOf(body) {
  return (body?.messages?.[0]?.content || []).map((part) => part?.text || '').join('\n');
}

function makePlanningState(site) {
  const saved = readTripStateSite(site, null, 1);
  const state = {
    version: '1.0',
    trip_id: tripId,
    updated_turn: 1,
    revision: 1,
    phase: 'planning',
    capabilities: tripStateCapabilities({ env: {}, trip, backing: 'intake', grant: 'owner', locked: false, read: 'current' }),
    saved: {
      ...saved,
      items: Object.fromEntries(Object.entries(saved.items).map(([id, item]) => [id, { ...item, proposed_by: 'customer' }])),
      travelers: {},
    },
    disclosed: { dest: { kind: 'destination', value: 'Harbor City', turn: 1 } },
    candidates: {},
    research: { key: null, state: 'waiting', turn: 1, areas: [], gaps: [] },
    proposals: {},
    open_asks: [],
    answered: [],
    said: [],
    last_actions: [],
    tool_status: [],
    next_steps: [{ kind: 'wait', task: 'Wait for the customer.', refs: [] }],
    scope: { mode: 'full', omitted: {} },
    updates: [{ section: 'saved', source: 'site_read', turn: 1 }],
  };
  assert.equal(validate(state), true, ajv.errorsText(validate.errors));
  return state;
}

const baseSite = {
  trip,
  things: [{ id: '10000000-0000-4000-a000-000000000009', category: 'park', title: 'Willow Creek Park', source: 'customer', metadata: {} }],
  invites: {},
};
const baseState = makePlanningState(baseSite);
const pinned = pinTripStateContext(baseState, { customerTurn: intakeCustomerText });

assert.match(TRIP_STATE_POST_INTAKE_INSTRUCTION, /building your itinerary/i);
assert.match(TRIP_STATE_POST_INTAKE_INSTRUCTION, /\bview access\b/i);
assert.match(TRIP_STATE_POST_INTAKE_INSTRUCTION, /\bedit access\b/i);
assert.match(TRIP_STATE_POST_INTAKE_INSTRUCTION, /email invite/i);
assert.equal(TRIP_STATE_POST_INTAKE_INSTRUCTION.includes(HOUSEHOLD_PLAN_YEAR_LINE), true);

for (const mode of ['plan', 'write', 'rewrite']) {
  const withoutIntake = buildTripStateChatCall({ tripStateContext: pinned, customerTurn: followUpText, mode });
  const explicitFalse = buildTripStateChatCall({ tripStateContext: pinned, customerTurn: followUpText, mode, postIntake: false });
  assert.deepEqual(explicitFalse, withoutIntake);
  assert.equal(systemTextOf(withoutIntake).includes(TRIP_STATE_POST_INTAKE_INSTRUCTION), false);

  const withIntake = buildTripStateChatCall({ tripStateContext: pinned, customerTurn: intakeCustomerText, mode, postIntake: true });
  const withText = systemTextOf(withIntake);
  assert.equal(withText.includes(TRIP_STATE_POST_INTAKE_INSTRUCTION), true);
  if (mode === 'rewrite') assert.equal(withText.includes(TRIP_STATE_REWRITE_INSTRUCTION), true);
}

{
  const chatPayloads = [];
  const produced = await withMockFetch(async (url, init) => {
    const body = JSON.parse(init.body);
    if (new URL(url).pathname.endsWith('/decisions')) {
      return Response.json({
        answers: {
          overall_quality: { score: 5 },
          disposition: { choice: 'keep' },
          fix_focus: { choice: 'keep' },
          claims_mutation: { noul: 0.02 },
          change_claim_grounded: { noul: 0.99 },
        },
      });
    }
    chatPayloads.push(body);
    const hasPostIntakeInstruction = systemTextOf(body).includes(TRIP_STATE_POST_INTAKE_INSTRUCTION);
    return Response.json({
      model: body.model,
      choices: [{ message: { content: hasPostIntakeInstruction ? postIntakeModelReply : bareModelReply } }],
    });
  }, () => produceLiveAppReply({
    customerTurn: intakeCustomerText,
    session: { trip_id: tripId, customer_id: actorId, display_name: 'Maya' },
    priorTurns: [],
    intake: true,
    trip,
    tripStateRevision: baseState,
    env: OFFLINE_ENV,
    understanding: BASE_INTENT,
  }));

  assert.equal(chatPayloads.length, 1);
  assert.equal(systemTextOf(chatPayloads[0]).includes(TRIP_STATE_POST_INTAKE_INSTRUCTION), true);
  assert.match(produced.reply, /build(?:ing)? (?:the|your) itinerary/i);
  assert.equal(postIntakeCollabCopyMissing(produced.reply), false);
}

{
  const produced = await withMockFetch(async (url, init) => {
    const body = JSON.parse(init.body);
    if (new URL(url).pathname.endsWith('/decisions')) {
      return Response.json({
        answers: {
          overall_quality: { score: 4 },
          disposition: { choice: 'keep' },
          fix_focus: { choice: 'keep' },
          claims_mutation: { noul: 0.01 },
          change_claim_grounded: { noul: 0.99 },
        },
      });
    }
    return Response.json({ model: body.model, choices: [{ message: { content: bareModelReply } }] });
  }, () => produceLiveAppReply({
    customerTurn: intakeCustomerText,
    session: { trip_id: tripId, customer_id: actorId, display_name: 'Maya' },
    priorTurns: [],
    intake: true,
    trip,
    tripStateRevision: baseState,
    env: OFFLINE_ENV,
    understanding: BASE_INTENT,
  }));

  assert.equal(produced.reply, bareModelReply);
  assert.equal(produced.reply.includes(POST_INTAKE_COLLAB_COPY), false);
}

{
  let site = structuredClone(baseSite);
  const records = new Map();
  const keyOf = (ctx) => `${ctx.requestId}:${ctx.operationKey}`;
  const actions = createTripStateActions({
    env: {},
    store: {
      available: true,
      async read(ctx) {
        return ctx.actorId === actorId ? structuredClone({ ...site, record: records.get(keyOf(ctx)) }) : null;
      },
      async transact(ctx, plan) {
        const current = await this.read(ctx);
        if (!current) return null;
        const { next, record } = plan(current);
        if (next) {
          site = { ...site, things: next.things, invites: next.invites };
          records.set(keyOf(ctx), structuredClone(record));
        }
        return record;
      },
    },
  });
  const [itemId] = Object.keys(baseState.saved.items);
  const [dayOne] = Object.keys(baseState.saved.days);
  const toolPayloads = [];
  const produced = await withMockFetch(async (url, init) => {
    const body = JSON.parse(init.body);
    if (new URL(url).pathname.endsWith('/decisions')) {
      return Response.json({
        answers: {
          overall_quality: { score: 5 },
          disposition: { choice: 'keep' },
          fix_focus: { choice: 'keep' },
          claims_mutation: { noul: 0.95 },
          change_claim_grounded: { noul: 0.99 },
        },
      });
    }
    toolPayloads.push(body);
    if (toolPayloads.length === 1) {
      return Response.json({
        model: body.model,
        choices: [{
          message: {
            content: '',
            tool_calls: [{
              id: 'call-1',
              type: 'function',
              function: {
                name: 'place_on_day',
                arguments: JSON.stringify({ item: itemId, day: dayOne, role: 'visit', time: { value: '09:30', precision: 'proposed' } }),
              },
            }],
          },
        }],
      });
    }
    const hasPostIntakeInstruction = systemTextOf(body).includes(TRIP_STATE_POST_INTAKE_INSTRUCTION);
    return Response.json({
      model: body.model,
      choices: [{ message: { content: hasPostIntakeInstruction ? postIntakeModelReply : bareModelReply } }],
    });
  }, () => produceLiveAppReply({
    customerTurn: intakeCustomerText,
    session: { trip_id: tripId, customer_id: actorId, display_name: 'Maya' },
    priorTurns: [{ role: 'customer', text: intakeCustomerText, intake: true }],
    intake: true,
    trip,
    tripStateRevision: baseState,
    tripStateActions: actions,
    tripStateActionContext: {
      trip,
      tripId,
      actorId,
      requestId: 'req-intake-tool',
      operationKey: 'plan',
      turn: 1,
      customerText: intakeCustomerText,
      authority: { source: 'system_plan', id: 'first-pass' },
    },
    env: OFFLINE_ENV,
    understanding: BASE_INTENT,
  }));

  assert.equal(toolPayloads.length, 2);
  assert.equal(systemTextOf(toolPayloads[0]).includes(TRIP_STATE_POST_INTAKE_INSTRUCTION), true);
  assert.equal(systemTextOf(toolPayloads[1]).includes(TRIP_STATE_POST_INTAKE_INSTRUCTION), true);
  assert.match(produced.reply, /build(?:ing)? (?:the|your) itinerary/i);
  assert.equal(postIntakeCollabCopyMissing(produced.reply), false);
}

{
  const rewritePayloads = [];
  const weakDraft = 'I saved Harbor City onto your calendar.';
  const produced = await withMockFetch(async (url, init) => {
    const body = JSON.parse(init.body);
    if (new URL(url).pathname.endsWith('/decisions')) {
      const isRewrite = body.state.draft !== weakDraft;
      return Response.json({
        answers: {
          overall_quality: { score: isRewrite ? 5 : 1 },
          disposition: { choice: isRewrite ? 'keep' : 'rewrite' },
          fix_focus: { choice: isRewrite ? 'keep' : 'misses_ask' },
          claims_mutation: { noul: isRewrite ? 0.02 : 0.95 },
          change_claim_grounded: { noul: isRewrite ? 0.99 : 0.02 },
        },
      });
    }
    rewritePayloads.push(body);
    if (rewritePayloads.length === 1) {
      return Response.json({ model: body.model, choices: [{ message: { content: weakDraft } }] });
    }
    const sys = systemTextOf(body);
    const hasBoth = sys.includes(TRIP_STATE_REWRITE_INSTRUCTION) && sys.includes(TRIP_STATE_POST_INTAKE_INSTRUCTION);
    return Response.json({
      model: body.model,
      choices: [{
        message: {
          content: hasBoth
            ? `${postIntakeModelReply}\nWHAT_I_CHANGED: Removed the unverified claim and included the post-intake itinerary and collaborator details.`
            : `${bareModelReply}\nWHAT_I_CHANGED: Removed the unverified claim.`,
        },
      }],
    });
  }, () => produceLiveAppReply({
    customerTurn: intakeCustomerText,
    session: { trip_id: tripId, customer_id: actorId, display_name: 'Maya' },
    priorTurns: [],
    intake: true,
    trip,
    tripStateRevision: baseState,
    env: OFFLINE_ENV,
    understanding: BASE_INTENT,
  }));

  assert.equal(rewritePayloads.length, 2);
  assert.equal(systemTextOf(rewritePayloads[0]).includes(TRIP_STATE_POST_INTAKE_INSTRUCTION), true);
  assert.equal(systemTextOf(rewritePayloads[1]).includes(TRIP_STATE_REWRITE_INSTRUCTION), true);
  assert.equal(systemTextOf(rewritePayloads[1]).includes(TRIP_STATE_POST_INTAKE_INSTRUCTION), true);
  assert.equal(produced.quality.rewritten, true);
  assert.match(produced.reply, /build(?:ing)? (?:the|your) itinerary/i);
  assert.equal(postIntakeCollabCopyMissing(produced.reply), false);
}

{
  const deferredPayloads = [];
  const finished = await withMockFetch(async (url, init) => {
    const body = JSON.parse(init.body);
    if (new URL(url).pathname.endsWith('/decisions')) {
      return Response.json({
        answers: {
          overall_quality: { score: 5 },
          disposition: { choice: 'keep' },
          fix_focus: { choice: 'keep' },
          claims_mutation: { noul: 0.02 },
          change_claim_grounded: { noul: 0.99 },
        },
      });
    }
    deferredPayloads.push(body);
    return Response.json({
      model: body.model,
      choices: [{
        message: {
          content: `${postIntakeModelReply}\nWHAT_I_CHANGED: Added the post-intake itinerary and collaborator overview.`,
        },
      }],
    });
  }, () => finishTierRewrite({
    pending: {
      customerTurn: intakeCustomerText,
      draft: 'I cannot save that.',
      draftModel: 'anthropic/claude-haiku-5.5',
      draftScore: 1,
      quality: { judged: true, score: 1, scoreRaw: 0, disposition: 'rewrite', jevFocus: 'misses_ask', wantsRewrite: true },
      jev: { jevRan: true, modelTier: 3 },
      tripStateContext: pinned,
      postIntake: true,
      failureReason: 'jev fix_focus misses_ask; score 1',
    },
    env: OFFLINE_ENV,
  }));

  assert.equal(deferredPayloads.length, 1);
  assert.equal(systemTextOf(deferredPayloads[0]).includes(TRIP_STATE_POST_INTAKE_INSTRUCTION), true);
  assert.match(finished.reply, /build(?:ing)? (?:the|your) itinerary/i);
  assert.equal(postIntakeCollabCopyMissing(finished.reply), false);
}

{
  const nonIntakePayloads = [];
  await withMockFetch(async (url, init) => {
    const body = JSON.parse(init.body);
    if (new URL(url).pathname.endsWith('/decisions')) {
      return Response.json({
        answers: {
          overall_quality: { score: 5 },
          disposition: { choice: 'keep' },
          fix_focus: { choice: 'keep' },
          claims_mutation: { noul: 0.01 },
          change_claim_grounded: { noul: 0.99 },
        },
      });
    }
    nonIntakePayloads.push(body);
    return Response.json({ model: body.model, choices: [{ message: { content: 'Sure, we can keep Tuesday morning relaxed.' } }] });
  }, async () => {
    await produceLiveAppReply({
      customerTurn: followUpText,
      session: { trip_id: tripId, customer_id: actorId, display_name: 'Maya' },
      priorTurns: [],
      intake: false,
      trip,
      tripStateRevision: baseState,
      env: OFFLINE_ENV,
      understanding: BASE_INTENT,
    });
    await produceLiveAppReply({
      customerTurn: followUpText,
      session: { trip_id: tripId, customer_id: actorId, display_name: 'Maya' },
      priorTurns: [
        { role: 'customer', text: intakeCustomerText, intake: true },
        { role: 'app', text: postIntakeModelReply },
      ],
      intake: true,
      trip,
      tripStateRevision: baseState,
      env: OFFLINE_ENV,
      understanding: BASE_INTENT,
    });
  });

  const baselinePlan = buildTripStateChatCall({
    tripStateContext: pinTripStateContext(baseState, { customerTurn: followUpText }),
    customerTurn: followUpText,
    mode: 'plan',
  });
  assert.equal(nonIntakePayloads.length, 2);
  for (const req of nonIntakePayloads) {
    assert.equal(systemTextOf(req).includes(TRIP_STATE_POST_INTAKE_INSTRUCTION), false);
    assert.deepEqual(req.messages, baselinePlan.messages);
  }
}

console.log('test_trip_state_post_intake_upsell: ok');
