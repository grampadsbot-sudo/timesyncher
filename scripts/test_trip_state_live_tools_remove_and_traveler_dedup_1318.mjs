import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { queueVacationAppTurn } from '../routes/vacation-app-chat-queue.mjs';
import { intId } from '../src/vacation/intake-shared-trip.mjs';
import { produceLiveAppReply } from '../src/vacation/live-app-turn.mjs';
import { parseCustomerClockStart } from '../src/vacation/trip-state-action-input.mjs';
import { createTripStateActionStore } from '../src/vacation/trip-state-action-store.mjs';
import { createTripStateActions } from '../src/vacation/trip-state-actions.mjs';
import { proactiveResearchKey } from '../src/vacation/trip-state-proactive-plan.mjs';
import { projectTripState } from '../src/vacation/trip-state-projector.mjs';
import { createTripStateRevisionStore } from '../src/vacation/trip-state-revision-store.mjs';
import { isGenericTravelerDescriptor } from '../src/vacation/trip-state-traveler-filter.mjs';

const readText = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const ajv = new Ajv2020({ strictRequired: false, strictTypes: false });
addFormats(ajv);
const validateState = ajv.compile(JSON.parse(readText('../src/vacation/trip-state.schema.json')));
const BASE_INTENT = { intent: { asksPrice: false, asksAccess: false, pullsAccess: false, seats: [], ask: false } };
const OFFLINE_ENV = { OPENROUTER_API_KEY: 'test-key-offline-1318' };

assert.equal(parseCustomerClockStart('9:30 to 12:00'), '09:30');
assert.equal(parseCustomerClockStart('9:30 AM to 12:00 PM'), '09:30');
assert.equal(parseCustomerClockStart('9:30–12:00'), '09:30');
assert.equal(parseCustomerClockStart('2 to 4 PM'), '14:00');
assert.equal(parseCustomerClockStart('10 to 12 PM'), '10:00');
assert.equal(parseCustomerClockStart('9:30 to noon'), '09:30');
assert.equal(parseCustomerClockStart('morning'), null);

for (const generic of [
  'older kid', 'younger kid', 'older child', 'younger child', 'oldest', 'youngest',
  'little one', 'kids', 'the kids', 'our kids', 'two kids', 'children',
  'parents', 'two parents', 'adults', 'family', 'whole family', 'everyone', '9-year-old',
]) {
  assert.equal(isGenericTravelerDescriptor(generic), true, `expected generic: ${generic}`);
}
for (const realName of ['Sofia', 'Sofia Lopez', 'Mateo', 'Leo', 'Maya', 'Grace Young']) {
  assert.equal(isGenericTravelerDescriptor(realName), false, `expected real name: ${realName}`);
}

async function withMockFetch(handler, fn) {
  const originalFetch = globalThis.fetch;
  const originalPath = process.env.PATH;
  const originalKey = process.env.OPENROUTER_API_KEY;
  globalThis.fetch = handler;
  process.env.PATH = '/nonexistent';
  process.env.OPENROUTER_API_KEY = OFFLINE_ENV.OPENROUTER_API_KEY;
  try {
    return await fn();
  } finally {
    globalThis.fetch = originalFetch;
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    if (originalKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = originalKey;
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
  const statement = parts.reduce((out, part, index) => (index ? `${out}$${index}${part}` : part), '');
  return (await raw.query(statement, params)).rows;
};

try {
  for (const migration of ['001_vacation_mvp', '003_trip_things_source', '010_vacation_trip_state_actions', '011_vacation_trip_state_revisions']) {
    await raw.exec(readText(`../db/migrations/${migration}.sql`));
  }

  const ownerId = '85b0757c-a9d7-4bb0-96d4-78c28a4c86d5';
  const sessionId = '95b0757c-a9d7-4bb0-96d4-78c28a4c86d9';
  const tripId = 'b24d0645-8dea-4cbe-97de-fce01f5a4814';
  const trip = {
    id: tripId, customer_id: ownerId, title: 'Orlando Family Trip', destination: 'Orlando, FL',
    start_date: '2027-04-05', end_date: '2027-04-09', status: 'planning',
    metadata: { trip_state_actions: true, intakeShare: true, replyBackend: 'trip_state' },
  };
  await db`insert into customers (id, email, display_name) values (${ownerId}, 'sofia@example.invalid', 'Sofia Lopez')`;
  await db`
    insert into trips (id, customer_id, title, destination, start_date, end_date, status, metadata)
    values (${tripId}, ${ownerId}, ${trip.title}, ${trip.destination}, ${trip.start_date}, ${trip.end_date}, ${trip.status}, ${trip.metadata})
  `;
  const session = {
    id: sessionId, customer_id: ownerId, trip_id: tripId,
    first_name: 'Sofia', last_name: 'Lopez', display_name: 'Sofia Lopez', metadata: { replyBackend: 'trip_state' },
  };

  const day1 = String(intId(`${tripId}:day:2027-04-05`));
  const day2 = String(intId(`${tripId}:day:2027-04-06`));
  const iconUuid = '10000000-0000-4000-a000-000000000101';
  const crayolaUuid = '10000000-0000-4000-a000-000000000102';
  const seaworldUuid = '10000000-0000-4000-a000-000000000103';
  const lakeEolaUuid = '10000000-0000-4000-a000-000000000104';
  const hotelUuid = '10000000-0000-4000-a000-000000000105';
  const iconId = String(intId(iconUuid));
  const crayolaId = String(intId(crayolaUuid));
  const seaworldId = String(intId(seaworldUuid));
  const lakeEolaId = String(intId(lakeEolaUuid));
  const hotelId = String(intId(hotelUuid));

  const seedThings = [
    { id: iconUuid, category: 'activity', title: 'ICON Park', metadata: { tripState: { type: 'activity', basis: 'named', via: 'customer_named', turn: 1, proposed_by: 'customer', occurrences: [] } } },
    { id: crayolaUuid, category: 'activity', title: 'Crayola Experience Orlando', metadata: { tripState: { type: 'activity', basis: 'named', via: 'customer_named', turn: 1, proposed_by: 'customer', occurrences: [] } } },
    { id: seaworldUuid, category: 'park', title: 'SeaWorld Orlando', metadata: { tripState: { type: 'park', basis: 'verified_place', via: 'search', turn: 2, proposed_by: 'system', occurrences: [{ id: 'occ-sw-1', day: day1, role: 'visit', time: { value: '10:00', precision: 'proposed' }, via: 'chat_action', turn: 2, proposed_by: 'system' }] } } },
    { id: lakeEolaUuid, category: 'park', title: 'Lake Eola Park', metadata: { tripState: { type: 'park', basis: 'verified_place', via: 'search', turn: 2, proposed_by: 'system', occurrences: [{ id: 'occ-le-1', day: day2, role: 'visit', time: { value: '10:00', precision: 'proposed' }, via: 'chat_action', turn: 2, proposed_by: 'system' }] } } },
    { id: hotelUuid, category: 'hotel', title: 'Orlando hotel (TBD)', metadata: { customerStatedLodging: true, tripState: { type: 'hotel', basis: 'placeholder', via: 'chat_action', turn: 2, proposed_by: 'system', occurrences: [] } } },
  ];
  for (const row of seedThings) {
    await db`insert into trip_things (id, trip_id, category, title, metadata, source) values (${row.id}, ${tripId}, ${row.category}, ${row.title}, ${row.metadata}, 'customer')`;
  }

  const revStore = createTripStateRevisionStore({ env: {}, pool });
  const actionStore = createTripStateActionStore({ env: {}, pool });
  const actions = createTripStateActions({ env: {}, store: actionStore });

  let sharePublishedCount = 0;
  const hooks = {
    tripStatePool: pool,
    tripStateStore: revStore,
    tripStateActions: actions,
    recordCustomerThingNotes: async (queryDb, id) => queryDb`select id, title, category from trip_things where trip_id = ${id}`,
    publishIntakeShare: async () => { sharePublishedCount += 1; },
    vacationAppTripSummary: (row) => row,
  };

  const researchKey = proactiveResearchKey(trip);
  await revStore.prepare({
    trip, requestId: randomUUID(), turn: 2, actorId: ownerId, phase: 'reply_ready',
    classification: { ok: true, destination: 'Orlando, FL', hasDates: true, startDate: '2027-04-05', endDate: '2027-04-09', roster: [] },
    text: 'Initial Orlando build complete.',
    research: { key: researchKey, state: 'complete', turn: 2, areas: ['Orlando, FL'], gaps: [] },
  });

  const turn1Text = 'Please place ICON Park on Day 1 from 9:30 to 12:00 and Crayola Experience Orlando on Day 2 from 9:30 AM to 12:00 PM.';
  let turn1ChatCalls = 0;
  let writerStateTurn1 = null;
  const placedTurn = await withMockFetch(async (url, init) => {
    const body = JSON.parse(init.body);
    if (new URL(url).pathname.endsWith('/decisions')) {
      return Response.json({ answers: { overall_quality: { score: 5 }, disposition: { choice: 'keep' }, fix_focus: { choice: 'keep' }, claims_mutation: { noul: 0.96 }, change_claim_grounded: { noul: 0.99 } } });
    }
    turn1ChatCalls += 1;
    if (turn1ChatCalls === 1) {
      assert.ok(body.tools.some((t) => t.function.name === 'place_on_day'));
      assert.ok(body.tools.some((t) => t.function.name === 'remove_item'));
      return Response.json({
        model: body.model,
        choices: [{
          message: {
            content: '',
            tool_calls: [
              { id: 'c1', type: 'function', function: { name: 'place_on_day', arguments: JSON.stringify({ item: iconId, day: day1, role: 'visit', time: { value: '09:30', precision: 'exact' }, time_evidence: '9:30 to 12:00' }) } },
              { id: 'c2', type: 'function', function: { name: 'place_on_day', arguments: JSON.stringify({ item: crayolaId, day: day2, role: 'visit', time: { value: '09:30', precision: 'exact' }, time_evidence: '9:30 AM to 12:00 PM' }) } },
            ],
          },
        }],
      });
    }
    writerStateTurn1 = JSON.parse(body.messages[1].content[0].text).trip_state;
    return Response.json({ model: body.model, choices: [{ message: { content: 'I placed ICON Park on Monday at 9:30 AM and Crayola Experience Orlando on Tuesday at 9:30 AM.' } }] });
  }, () => queueVacationAppTurn(db, session, trip, { text: turn1Text }, hooks, {
    requestText: turn1Text,
    classification: { ok: true, intake: false, turnKind: 'planning', roster: [], understanding: BASE_INTENT },
    placeSearchTurn: false,
    webResearchTurn: false,
  }));

  assert.equal(placedTurn.ok, true, JSON.stringify(placedTurn));
  assert.equal(placedTurn.status, 'replied');
  assert.match(placedTurn.reply, /ICON Park.*9:30 AM.*Crayola Experience Orlando/i);
  assert.equal(sharePublishedCount, 1);
  assert.equal(validateState(writerStateTurn1), true, ajv.errorsText(validateState.errors));
  assert.equal(writerStateTurn1.last_actions.length, 2);
  assert.deepEqual(writerStateTurn1.last_actions.map((row) => row.op), ['place_on_day', 'place_on_day']);
  const iconEntry = writerStateTurn1.saved.days[day1].assigned.find((row) => row.item === iconId);
  const crayolaEntry = writerStateTurn1.saved.days[day2].assigned.find((row) => row.item === crayolaId);
  assert.deepEqual(iconEntry?.time, { value: '09:30', precision: 'exact' });
  assert.equal(iconEntry?.proposed_by, 'customer');
  assert.deepEqual(crayolaEntry?.time, { value: '09:30', precision: 'exact' });
  assert.equal(crayolaEntry?.proposed_by, 'customer');

  const turn2Text = 'Please remove SeaWorld Orlando and Lake Eola Park from our itinerary.';
  let turn2ChatCalls = 0;
  let writerStateTurn2 = null;
  const removedTurn = await withMockFetch(async (url, init) => {
    const body = JSON.parse(init.body);
    if (new URL(url).pathname.endsWith('/decisions')) {
      return Response.json({ answers: { overall_quality: { score: 5 }, disposition: { choice: 'keep' }, fix_focus: { choice: 'keep' }, claims_mutation: { noul: 0.96 }, change_claim_grounded: { noul: 0.99 } } });
    }
    turn2ChatCalls += 1;
    if (turn2ChatCalls === 1) {
      return Response.json({
        model: body.model,
        choices: [{
          message: {
            content: '',
            tool_calls: [
              { id: 'r1', type: 'function', function: { name: 'remove_item', arguments: JSON.stringify({ item: seaworldId }) } },
              { id: 'r2', type: 'function', function: { name: 'remove_item', arguments: JSON.stringify({ item: lakeEolaId }) } },
            ],
          },
        }],
      });
    }
    writerStateTurn2 = JSON.parse(body.messages[1].content[0].text).trip_state;
    return Response.json({ model: body.model, choices: [{ message: { content: 'I removed SeaWorld Orlando and Lake Eola Park from your itinerary.' } }] });
  }, () => queueVacationAppTurn(db, session, trip, { text: turn2Text }, hooks, {
    requestText: turn2Text,
    classification: { ok: true, intake: false, turnKind: 'planning', roster: [], understanding: BASE_INTENT },
    placeSearchTurn: false,
    webResearchTurn: false,
  }));

  assert.equal(removedTurn.ok, true, JSON.stringify(removedTurn));
  assert.equal(removedTurn.status, 'replied');
  assert.equal(validateState(writerStateTurn2), true, ajv.errorsText(validateState.errors));
  assert.equal(writerStateTurn2.last_actions.length, 2);
  assert.deepEqual(writerStateTurn2.last_actions.map((row) => row.op), ['remove_item', 'remove_item']);
  assert.equal(writerStateTurn2.saved.items[seaworldId], undefined);
  assert.equal(writerStateTurn2.saved.items[lakeEolaId], undefined);
  const remainingRows = await db`select title from trip_things where trip_id = ${tripId} order by title`;
  assert.deepEqual(remainingRows.map((row) => row.title), ['Crayola Experience Orlando', 'ICON Park', 'Orlando hotel (TBD)']);

  const seaworldReceipt = writerStateTurn2.last_actions.find((row) => row.refs.includes(seaworldId))?.receipt;
  assert.ok(seaworldReceipt, 'expected verified remove_item receipt for SeaWorld Orlando');
  const undoRes = await actions.execute({
    context: {
      trip, tripId, actorId: ownerId, requestId: randomUUID(), operationKey: 'undo-remove-sw',
      turn: writerStateTurn2.updated_turn + 1, state: writerStateTurn2,
      siteRevision: writerStateTurn2.saved.site_revision,
      customerText: 'Actually undo removing SeaWorld Orlando.',
      authority: { source: 'customer', id: 'current', commands: [{ op: 'undo', args: { edit_id: seaworldReceipt } }], spans: {} },
    },
    op: 'undo',
    args: { edit_id: seaworldReceipt },
  });
  assert.equal(validateState(undoRes.state), true, ajv.errorsText(validateState.errors));
  assert.equal(undoRes.status.result, 'applied');
  assert.equal(undoRes.state.saved.items[seaworldId]?.title, 'SeaWorld Orlando');
  assert.ok(undoRes.state.saved.days[day1].assigned.some((row) => row.item === seaworldId));

  const unassignRes = await actions.execute({
    context: {
      trip, tripId, actorId: ownerId, requestId: randomUUID(), operationKey: 'unassign-sw-d1',
      turn: undoRes.state.updated_turn + 1, state: undoRes.state,
      siteRevision: undoRes.state.saved.site_revision,
      customerText: 'Take SeaWorld Orlando off Day 1.',
      authority: { source: 'customer', id: 'current', commands: [{ op: 'remove_item', args: { item: seaworldId, day: day1 } }], spans: {} },
    },
    op: 'remove_item',
    args: { item: seaworldId, day: day1 },
  });
  assert.equal(validateState(unassignRes.state), true, ajv.errorsText(validateState.errors));
  assert.equal(unassignRes.status.result, 'applied');
  assert.equal(unassignRes.state.saved.items[seaworldId]?.title, 'SeaWorld Orlando');
  assert.equal(unassignRes.state.saved.days[day1].assigned.some((row) => row.item === seaworldId), false);
  assert.ok(unassignRes.state.saved.unassigned.includes(seaworldId));

  const sysRemoveRes = await actions.execute({
    context: {
      trip, tripId, actorId: ownerId, requestId: randomUUID(), operationKey: 'sys-remove-denied',
      turn: unassignRes.state.updated_turn + 1, state: unassignRes.state,
      siteRevision: unassignRes.state.saved.site_revision,
      customerText: 'Remove Orlando hotel (TBD).',
      authority: { source: 'system_plan', id: 'first-pass' },
    },
    op: 'remove_item',
    args: { item: hotelId },
  });
  assert.equal(sysRemoveRes.status.result, 'denied');

  const morningReqId = randomUUID();
  const morningText = 'Move ICON Park to the morning on Day 1.';
  await db`insert into vacation_requests (id, customer_id, trip_id, request_text) values (${morningReqId}, ${ownerId}, ${tripId}, ${morningText})`;
  const morningRev = await revStore.prepare({ trip, requestId: morningReqId, turn: 9, actorId: ownerId, phase: 'planning', text: morningText });
  let morningCalls = 0;
  let morningWriterState = null;
  await withMockFetch(async (url, init) => {
    const body = JSON.parse(init.body);
    if (new URL(url).pathname.endsWith('/decisions')) {
      return Response.json({ answers: { overall_quality: { score: 5 }, disposition: { choice: 'keep' }, fix_focus: { choice: 'keep' }, claims_mutation: { noul: 0.96 }, change_claim_grounded: { noul: 0.99 } } });
    }
    morningCalls += 1;
    if (morningCalls === 1) {
      return Response.json({
        model: body.model,
        choices: [{
          message: {
            content: '',
            tool_calls: [
              { id: 'm-bad', type: 'function', function: { name: 'place_on_day', arguments: JSON.stringify({ item: iconId, day: day1, role: 'visit', time: { value: '08:30', precision: 'exact' }, time_evidence: 'morning' }) } },
              { id: 'm-ok', type: 'function', function: { name: 'place_on_day', arguments: JSON.stringify({ item: iconId, day: day1, role: 'visit', time: { value: 'morning', precision: 'window' } }) } },
            ],
          },
        }],
      });
    }
    morningWriterState = JSON.parse(body.messages[1].content[0].text).trip_state;
    return Response.json({ model: body.model, choices: [{ message: { content: 'I updated ICON Park on Monday to the morning.' } }] });
  }, () => produceLiveAppReply({
    customerTurn: morningText, session, priorTurns: [], trip, tripStateRevision: morningRev,
    tripStateActions: actions, tripStateStore: revStore,
    tripStateActionContext: {
      trip, tripId, actorId: ownerId, requestId: morningReqId, operationKey: 'morning-window', turn: 9,
      customerText: morningText, priorTurns: [],
      prepareArgs: { trip, requestId: morningReqId, turn: 9, actorId: ownerId, text: morningText },
    },
    env: OFFLINE_ENV, understanding: BASE_INTENT,
  }));
  assert.equal(morningWriterState.tool_status.filter((row) => row.result === 'denied').length, 1);
  assert.equal(morningWriterState.last_actions.length, 1);
  assert.deepEqual(
    morningWriterState.saved.days[day1].assigned.find((row) => row.item === iconId)?.time,
    { value: 'morning', precision: 'window' },
  );

  const guardReqId = randomUUID();
  const guardText = 'How is the weather in Orlando in April?';
  await db`insert into vacation_requests (id, customer_id, trip_id, request_text) values (${guardReqId}, ${ownerId}, ${tripId}, ${guardText})`;
  const guardRev = await revStore.prepare({ trip, requestId: guardReqId, turn: 10, actorId: ownerId, phase: 'planning', text: guardText });
  let guardCalls = 0;
  let guardWriterState = null;
  await withMockFetch(async (url, init) => {
    const body = JSON.parse(init.body);
    if (new URL(url).pathname.endsWith('/decisions')) {
      return Response.json({ answers: { overall_quality: { score: 5 }, disposition: { choice: 'keep' }, fix_focus: { choice: 'keep' }, claims_mutation: { noul: 0.01 }, change_claim_grounded: { noul: 0.99 } } });
    }
    guardCalls += 1;
    if (guardCalls === 1) {
      return Response.json({
        model: body.model,
        choices: [{
          message: {
            content: '',
            tool_calls: [
              { id: 'g1', type: 'function', function: { name: 'add_named_item', arguments: JSON.stringify({ type: 'park', label: 'Volcano Bay', evidence: 'Volcano Bay' }) } },
              { id: 'g2', type: 'function', function: { name: 'remove_item', arguments: JSON.stringify({ item: iconId }) } },
              { id: 'g3', type: 'function', function: { name: 'invite_collaborator', arguments: JSON.stringify({ name: 'Mateo', email: 'mateo@example.invalid', access: 'edit', send_request: true }) } },
            ],
          },
        }],
      });
    }
    guardWriterState = JSON.parse(body.messages[1].content[0].text).trip_state;
    return Response.json({ model: body.model, choices: [{ message: { content: 'April in Orlando is usually warm and pleasant for parks.' } }] });
  }, () => produceLiveAppReply({
    customerTurn: guardText, session, priorTurns: [], trip, tripStateRevision: guardRev,
    tripStateActions: actions, tripStateStore: revStore,
    tripStateActionContext: {
      trip, tripId, actorId: ownerId, requestId: guardReqId, operationKey: 'guard-check', turn: 10,
      customerText: guardText, priorTurns: [],
      prepareArgs: { trip, requestId: guardReqId, turn: 10, actorId: ownerId, text: guardText },
    },
    env: OFFLINE_ENV, understanding: BASE_INTENT,
  }));
  assert.deepEqual(guardWriterState.last_actions, []);
  assert.equal(guardWriterState.tool_status.every((row) => row.result === 'denied'), true);
  assert.ok(guardWriterState.saved.items[iconId], 'ICON Park must not be removed without request');
  assert.equal(Object.values(guardWriterState.saved.items).some((row) => row.title === 'Volcano Bay'), false);
  assert.deepEqual(guardWriterState.saved.invites, {});

  const appReplyReqId = randomUUID();
  const appReplyText = 'Please remove Orlando hotel (TBD).';
  await db`insert into vacation_requests (id, customer_id, trip_id, request_text) values (${appReplyReqId}, ${ownerId}, ${tripId}, ${appReplyText})`;
  const appReplyRev = await revStore.prepare({ trip, requestId: appReplyReqId, turn: 11, actorId: ownerId, phase: 'planning', text: appReplyText });
  let appReplyCalls = 0;
  let appReplyWriterState = null;
  await withMockFetch(async (url, init) => {
    const body = JSON.parse(init.body);
    if (new URL(url).pathname.endsWith('/decisions')) {
      return Response.json({ answers: { overall_quality: { score: 5 }, disposition: { choice: 'keep' }, fix_focus: { choice: 'keep' }, claims_mutation: { noul: 0.01 }, change_claim_grounded: { noul: 0.99 } } });
    }
    appReplyCalls += 1;
    if (appReplyCalls === 1) {
      return Response.json({
        model: body.model,
        choices: [{ message: { content: '', tool_calls: [{ id: 'ar1', type: 'function', function: { name: 'remove_item', arguments: JSON.stringify({ item: hotelId }) } }] } }],
      });
    }
    appReplyWriterState = JSON.parse(body.messages[1].content[0].text).trip_state;
    return Response.json({ model: body.model, choices: [{ message: { content: 'Orlando hotel (TBD) is still on your itinerary.' } }] });
  }, () => produceLiveAppReply({
    customerTurn: appReplyText, session, priorTurns: [], trip, tripStateRevision: appReplyRev,
    tripStateActions: actions, tripStateStore: revStore,
    tripStateActionContext: {
      trip, tripId, actorId: ownerId, requestId: appReplyReqId, operationKey: 'app-reply-denied', turn: 11,
      customerText: appReplyText,
      authority: { source: 'app_reply', id: 'current', commands: [{ op: 'remove_item', args: { item: hotelId } }], spans: {} },
      prepareArgs: { trip, requestId: appReplyReqId, turn: 11, actorId: ownerId, text: appReplyText },
    },
    env: OFFLINE_ENV, understanding: BASE_INTENT,
  }));
  assert.deepEqual(appReplyWriterState.last_actions, []);
  assert.equal(appReplyWriterState.tool_status[0]?.result, 'denied');
  assert.ok(appReplyWriterState.saved.items[hotelId], 'app_reply authority must never remove an item');

  const batchRemoveReqId = randomUUID();
  const batchRemoveText = 'Please drop the placeholder hotel from our plan.';
  await db`insert into vacation_requests (id, customer_id, trip_id, request_text) values (${batchRemoveReqId}, ${ownerId}, ${tripId}, ${batchRemoveText})`;
  const batchRemoveRev = await revStore.prepare({ trip, requestId: batchRemoveReqId, turn: 12, actorId: ownerId, phase: 'planning', text: batchRemoveText });
  let batchCalls = 0;
  let batchWriterState = null;
  await withMockFetch(async (url, init) => {
    const body = JSON.parse(init.body);
    if (new URL(url).pathname.endsWith('/decisions')) {
      return Response.json({ answers: { overall_quality: { score: 5 }, disposition: { choice: 'keep' }, fix_focus: { choice: 'keep' }, claims_mutation: { noul: 0.96 }, change_claim_grounded: { noul: 0.99 } } });
    }
    batchCalls += 1;
    if (batchCalls === 1) {
      return Response.json({
        model: body.model,
        choices: [{
          message: {
            content: '',
            tool_calls: [{
              id: 'br1',
              type: 'function',
              function: {
                name: 'save_plan',
                arguments: JSON.stringify({ authority: 'current', operations: [{ op: 'remove_item', args: { item: hotelId } }] }),
              },
            }],
          },
        }],
      });
    }
    batchWriterState = JSON.parse(body.messages[1].content[0].text).trip_state;
    return Response.json({ model: body.model, choices: [{ message: { content: 'I removed Orlando hotel (TBD) from your plan.' } }] });
  }, () => produceLiveAppReply({
    customerTurn: batchRemoveText, session, priorTurns: [], trip, tripStateRevision: batchRemoveRev,
    tripStateActions: actions, tripStateStore: revStore,
    tripStateActionContext: {
      trip, tripId, actorId: ownerId, requestId: batchRemoveReqId, operationKey: 'batch-remove-hotel', turn: 12,
      customerText: batchRemoveText, priorTurns: [],
      prepareArgs: { trip, requestId: batchRemoveReqId, turn: 12, actorId: ownerId, text: batchRemoveText },
    },
    env: OFFLINE_ENV, understanding: BASE_INTENT,
  }));
  assert.equal(validateState(batchWriterState), true, ajv.errorsText(validateState.errors));
  assert.equal(batchWriterState.last_actions.length, 1);
  assert.equal(batchWriterState.saved.items[hotelId], undefined);

  const siteNow = await actionStore.read({ tripId, actorId: ownerId, requestId: 'proj-1', operationKey: 'proj-1' });
  const proj1 = projectTripState({
    trip, site: siteNow, requestId: 'proj-1', turn: 1, revision: 1, grant: 'owner', env: {},
    text: 'I am Sofia planning Orlando with my husband Mateo and our kids ages 6 and 9.',
    classification: {
      ok: true,
      roster: [
        { role: 'owner', name: 'Sofia', age: null },
        { role: 'collaborator', name: 'Mateo', age: null },
      ],
    },
  });
  assert.equal(Object.keys(proj1.saved.travelers).length, 4);

  const proj2 = projectTripState({
    trip, site: siteNow, requestId: 'proj-2', turn: 2, revision: 2, previous: proj1, grant: 'owner', env: {},
    text: 'With the older kid getting a bigger ride day on day two and the younger kid plus the kids, two parents, whole family, and everyone taking a pool break.',
    classification: {
      ok: true,
      roster: [
        { role: 'child', name: 'older kid', age: null },
        { role: 'child', name: 'younger kid', age: null },
        { role: 'child', name: 'the kids', age: null },
        { role: 'collaborator', name: 'two parents', age: null },
        { role: 'collaborator', name: 'whole family', age: null },
        { role: 'collaborator', name: 'everyone', age: null },
      ],
    },
  });
  assert.equal(validateState(proj2), true, ajv.errorsText(validateState.errors));
  const travelersAfter = Object.values(proj2.saved.travelers);
  assert.equal(travelersAfter.length, 4, `unexpected duplicate traveler: ${JSON.stringify(travelersAfter)}`);
  assert.equal(travelersAfter.some((row) => /older kid|younger kid|kids|parents|family|everyone/i.test(row.name || '')), false);
  assert.deepEqual(travelersAfter.filter((row) => row.relation === 'child').map((row) => row.age).sort(), ['6', '9']);
  assert.equal(Object.values(proj2.disclosed).some((fact) => /older kid/i.test(fact.value || '')), false);
} finally {
  await raw.close();
}

console.log('test_trip_state_live_tools_remove_and_traveler_dedup_1318: ok');
