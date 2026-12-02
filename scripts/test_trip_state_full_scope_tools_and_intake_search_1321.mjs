import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { queueVacationAppTurn } from '../routes/vacation-app-chat-queue.mjs';
import { intId } from '../src/vacation/intake-shared-trip.mjs';
import { useNominatimStore } from '../src/vacation/nominatim-store.mjs';
import { createTripStateActionStore } from '../src/vacation/trip-state-action-store.mjs';
import { createTripStateActions } from '../src/vacation/trip-state-actions.mjs';
import { produceTripStateLiveReply } from '../src/vacation/trip-state-live-turn.mjs';
import { pinTripStateContext } from '../src/vacation/trip-state-model-context.mjs';
import { proactiveResearchKey } from '../src/vacation/trip-state-proactive-plan.mjs';
import { createTripStateRevisionStore, listTripStateRevisions } from '../src/vacation/trip-state-revision-store.mjs';
import { loadVacationAppReplyRules } from './vacation-app-reply-rules.mjs';

const readText = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const ajv = new Ajv2020({ strictRequired: false, strictTypes: false });
addFormats(ajv);
const validateState = ajv.compile(JSON.parse(readText('../src/vacation/trip-state.schema.json')));
const BASE_INTENT = { intent: { asksPrice: false, asksAccess: false, pullsAccess: false, seats: [], ask: false } };
const OFFLINE_ENV = {
  OPENROUTER_API_KEY: 'test-key-offline-1321',
  VK_SEARCH_WAKE_URL: 'https://vk-search.test/wake',
  VK_SEARCH_WAKE_TOKEN: 'test-token-1321',
  VK_SEARCH_BOT_PRIMARY: '1',
};

function okDecision(claimsMutation = 0.96) {
  return Response.json({
    answers: {
      overall_quality: { score: 5 },
      disposition: { choice: 'keep' },
      fix_focus: { choice: 'keep' },
      claims_mutation: { noul: claimsMutation },
      change_claim_grounded: { noul: 0.99 },
    },
  });
}

async function withMockFetch(handler, fn, extraEnv = {}) {
  const originalFetch = globalThis.fetch;
  const originalPath = process.env.PATH;
  const merged = { ...OFFLINE_ENV, ...extraEnv };
  const saved = Object.fromEntries(Object.keys(merged).map((key) => [key, process.env[key]]));
  globalThis.fetch = handler;
  process.env.PATH = '/nonexistent';
  for (const [key, value] of Object.entries(merged)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    globalThis.fetch = originalFetch;
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

const geocodeCache = new Map();
useNominatimStore({
  async getCachedGeocode(key) { return geocodeCache.get(key) ?? null; },
  async putCachedGeocode(key, payload) { geocodeCache.set(key, payload); },
  async runNominatimThrottled(work) { return { result: await work(), throttleWaitMs: 0 }; },
});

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

  const ownerId = '85b0757c-a9d7-4bb0-96d4-78c28a4c1321';
  const sessionId = '95b0757c-a9d7-4bb0-96d4-78c28a4c1321';
  const focusTripId = 'b24d0645-8dea-4cbe-97de-fce01f5a1321';
  const focusTrip = {
    id: focusTripId, customer_id: ownerId, title: 'Harbor City Family Trip', destination: 'Harbor City, CA',
    start_date: '2027-06-07', end_date: '2027-06-14', status: 'planning',
    metadata: { trip_state_actions: true, intakeShare: true, replyBackend: 'trip_state' },
  };
  await db`insert into customers (id, email, display_name) values (${ownerId}, 'maya@example.invalid', 'Maya Rivera')`;
  await db`
    insert into trips (id, customer_id, title, destination, start_date, end_date, status, metadata)
    values (${focusTripId}, ${ownerId}, ${focusTrip.title}, ${focusTrip.destination}, ${focusTrip.start_date}, ${focusTrip.end_date}, ${focusTrip.status}, ${focusTrip.metadata})
  `;
  const session = {
    id: sessionId, customer_id: ownerId, trip_id: focusTripId,
    first_name: 'Maya', last_name: 'Rivera', display_name: 'Maya Rivera', metadata: { replyBackend: 'trip_state' },
  };

  const dayIds = ['2027-06-07', '2027-06-08', '2027-06-09', '2027-06-10', '2027-06-11'].map((d) => String(intId(`${focusTripId}:day:${d}`)));
  const [, day2, , , day5] = dayIds;

  const omittedRemoveUuid = '20000000-0000-4000-a000-000000000001';
  const omittedRemoveId = String(intId(omittedRemoveUuid));
  const omittedPlaceUuid = '20000000-0000-4000-a000-000000000002';
  const omittedPlaceId = String(intId(omittedPlaceUuid));
  const secondRemoveUuid = '20000000-0000-4000-a000-000000000003';
  const secondRemoveId = String(intId(secondRemoveUuid));

  await db`
    insert into trip_things (id, trip_id, category, title, metadata, source)
    values
      (${omittedRemoveUuid}, ${focusTripId}, 'activity', 'Harbor Science Observatory', ${{ tripState: { type: 'activity', basis: 'named', via: 'customer_named', turn: 1, proposed_by: 'customer', occurrences: [] } }}, 'customer'),
      (${omittedPlaceUuid}, ${focusTripId}, 'activity', 'Coastal Lantern Conservatory', ${{ tripState: { type: 'activity', basis: 'named', via: 'customer_named', turn: 1, proposed_by: 'customer', occurrences: [] } }}, 'customer'),
      (${secondRemoveUuid}, ${focusTripId}, 'park', 'Redwood Pier Pavilion', ${{ tripState: { type: 'park', basis: 'verified_place', via: 'search', turn: 1, proposed_by: 'system', occurrences: [{ id: 'occ-pav-1', day: day5, role: 'visit', time: { value: '14:00', precision: 'proposed' }, via: 'chat_action', turn: 1, proposed_by: 'system' }] } }}, 'customer')
  `;

  for (let i = 1; i <= 42; i += 1) {
    const uuid = `20000000-0000-4000-a000-${String(i + 10).padStart(12, '0')}`;
    const assignedDay = i <= 20 ? dayIds[(i - 1) % dayIds.length] : null;
    const occurrences = assignedDay
      ? [{ id: `occ-bulk-${i}`, day: assignedDay, role: 'visit', time: { value: '10:00', precision: 'proposed' }, via: 'chat_action', turn: 2, proposed_by: 'system' }]
      : [];
    await db`
      insert into trip_things (id, trip_id, category, title, metadata, source)
      values (${uuid}, ${focusTripId}, 'activity', ${`Harbor Waterfront Activity Spot ${String(i).padStart(2, '0')}`}, ${{ tripState: { type: 'activity', basis: 'verified_place', via: 'search', turn: 2, proposed_by: 'system', occurrences } }}, 'customer')
    `;
  }

  const bulkCandidates = Object.fromEntries(Array.from({ length: 16 }, (_, idx) => {
    const id = `vk-cand-${String(idx + 1).padStart(2, '0')}`;
    return [id, {
      result_id: id, title: `Harbor Candidate Venue ${String(idx + 1).padStart(2, '0')}`,
      type: idx % 2 === 0 ? 'restaurant' : 'park', area: 'Harbor City, CA', source: 'vk_search', turn: 2,
      facts: [`${100 + idx} Harbor Boulevard, Harbor City, CA`, 'Open daily from 09:00 to 20:00 for family visits and coastal dining.'],
    }];
  }));
  const bulkDisclosed = Object.fromEntries(Array.from({ length: 14 }, (_, idx) => [
    `fact-pref-${String(idx + 1).padStart(2, '0')}`,
    { kind: 'preference', value: `Family preference note ${idx + 1}: enjoys shaded coastal walks and flexible snack stops.`, turn: 1 },
  ]));

  const revStore = createTripStateRevisionStore({ env: {}, pool });
  const actionStore = createTripStateActionStore({ env: {}, pool });
  const actions = createTripStateActions({ env: {}, store: actionStore });
  const researchKey = proactiveResearchKey(focusTrip);

  const focusReq1 = randomUUID();
  const focusTurn1Text = 'Please remove the Observatory from our itinerary.';
  await db`insert into vacation_requests (id, customer_id, trip_id, request_text) values (${focusReq1}, ${ownerId}, ${focusTripId}, ${focusTurn1Text})`;
  const focusRev1 = await revStore.prepare({
    trip: focusTrip, requestId: focusReq1, turn: 5, actorId: ownerId, phase: 'planning',
    classification: { ok: true, destination: 'Harbor City, CA', hasDates: true, startDate: '2027-06-07', endDate: '2027-06-14', roster: [] },
    text: focusTurn1Text,
    research: { key: researchKey, state: 'complete', turn: 2, areas: ['Harbor City, CA'], gaps: [] },
    candidates: bulkCandidates, disclosures: bulkDisclosed,
  });

  const pinnedBefore1 = pinTripStateContext(focusRev1, { customerTurn: focusTurn1Text });
  assert.equal(pinnedBefore1.state.scope.mode, 'focus', 'large revision must pin in focus mode');
  assert.ok((pinnedBefore1.state.scope.omitted?.saved || 0) > 0);
  assert.ok((pinnedBefore1.state.scope.omitted?.candidates || 0) > 0);
  assert.ok((pinnedBefore1.state.scope.omitted?.disclosed || 0) > 0);
  assert.equal(pinnedBefore1.state.saved.items[omittedRemoveId], undefined, 'target item should be omitted from focus slice');

  // 1. produceTripStateLiveReply executes against full state without tripping scope.mode !== 'full'.
  const rules = await loadVacationAppReplyRules(OFFLINE_ENV);
  let directChatCalls = 0;
  let directWriterState = null;
  const directResult = await withMockFetch(async (url, init) => {
    const body = JSON.parse(init.body);
    if (new URL(url).pathname.endsWith('/decisions')) return okDecision(0.96);
    directChatCalls += 1;
    if (directChatCalls === 1) {
      return Response.json({
        model: body.model,
        choices: [{ message: { content: '', tool_calls: [{ id: 'focus-rem-1', type: 'function', function: { name: 'remove_item', arguments: JSON.stringify({ item: omittedRemoveId }) } }] } }],
      });
    }
    directWriterState = JSON.parse(body.messages[1].content[0].text).trip_state;
    return Response.json({ model: body.model, choices: [{ message: { content: 'I removed Harbor Science Observatory from your Harbor City itinerary.' } }] });
  }, () => produceTripStateLiveReply({
    trip: focusTrip, tripStateRevision: focusRev1, tripStateActions: actions, tripStateStore: revStore,
    tripStateActionContext: {
      trip: focusTrip, tripId: focusTripId, actorId: ownerId, requestId: focusReq1, operationKey: 'focus-direct-1', turn: 5,
      customerText: focusTurn1Text, priorTurns: [],
      prepareArgs: { trip: focusTrip, requestId: focusReq1, turn: 5, actorId: ownerId, text: focusTurn1Text },
    },
    customerTurn: focusTurn1Text, session, env: OFFLINE_ENV, rules, understanding: BASE_INTENT,
  }));

  assert.equal(directResult.reason, null, JSON.stringify(directResult));
  assert.match(directResult.reply, /Harbor Science Observatory/i);
  assert.equal(validateState(directWriterState), true, ajv.errorsText(validateState.errors));
  assert.equal(directWriterState.last_actions.length, 1);
  assert.equal(directWriterState.last_actions[0].op, 'remove_item');
  assert.deepEqual(directWriterState.last_actions[0].refs, [omittedRemoveId]);
  assert.equal(directResult.tripStateContext.revision, directWriterState.revision);
  assert.equal((await db`select id from trip_things where id = ${omittedRemoveUuid}`).length, 0);

  // 2. queueVacationAppTurn multi-tool chained execution under a focus-bounded revision.
  const hooks = {
    tripStatePool: pool, tripStateStore: revStore, tripStateActions: actions,
    recordCustomerThingNotes: async (queryDb, id) => queryDb`select id, title, category from trip_things where trip_id = ${id}`,
    publishIntakeShare: async () => {}, vacationAppTripSummary: (row) => row,
  };

  const focusTurn2Text = 'Please put the Conservatory on Day 2 at 9:30 AM and remove the Pavilion from our itinerary.';
  const preCheckRev2 = await revStore.prepare({
    trip: focusTrip, requestId: randomUUID(), turn: 6, actorId: ownerId, phase: 'reply_ready',
    classification: { ok: true, destination: 'Harbor City, CA', hasDates: true, startDate: '2027-06-07', endDate: '2027-06-14', roster: [] },
    text: 'Seed prior state for chained focus turn.',
    research: { key: researchKey, state: 'complete', turn: 2, areas: ['Harbor City, CA'], gaps: [] },
    candidates: bulkCandidates, disclosures: bulkDisclosed,
  });
  const pinnedBefore2 = pinTripStateContext(preCheckRev2, { customerTurn: focusTurn2Text });
  assert.equal(pinnedBefore2.state.scope.mode, 'focus');
  assert.equal(pinnedBefore2.state.saved.items[omittedPlaceId], undefined);

  let chainedCalls = 0;
  let chainedWriterState = null;
  const chainedQueued = await withMockFetch(async (url, init) => {
    const body = JSON.parse(init.body);
    if (new URL(url).pathname.endsWith('/decisions')) return okDecision(0.97);
    chainedCalls += 1;
    if (chainedCalls === 1) {
      assert.equal(JSON.parse(body.messages[1].content[0].text).trip_state.scope.mode, 'focus');
      return Response.json({
        model: body.model,
        choices: [{
          message: {
            content: '',
            tool_calls: [
              { id: 'chain-1', type: 'function', function: { name: 'place_on_day', arguments: JSON.stringify({ item: omittedPlaceId, day: day2, role: 'visit', time: { value: '09:30', precision: 'exact' }, time_evidence: '9:30 AM' }) } },
              { id: 'chain-2', type: 'function', function: { name: 'remove_item', arguments: JSON.stringify({ item: secondRemoveId }) } },
            ],
          },
        }],
      });
    }
    chainedWriterState = JSON.parse(body.messages[1].content[0].text).trip_state;
    return Response.json({ model: body.model, choices: [{ message: { content: 'I placed Coastal Lantern Conservatory on Tuesday at 9:30 AM and removed Redwood Pier Pavilion.' } }] });
  }, () => queueVacationAppTurn(db, session, focusTrip, { text: focusTurn2Text }, hooks, {
    requestText: focusTurn2Text,
    classification: { ok: true, intake: false, turnKind: 'planning', roster: [], understanding: BASE_INTENT },
    placeSearchTurn: false, webResearchTurn: false,
  }));

  assert.equal(chainedQueued.ok, true, JSON.stringify(chainedQueued));
  assert.equal(chainedQueued.status, 'replied');
  assert.equal(validateState(chainedWriterState), true, ajv.errorsText(validateState.errors));
  assert.deepEqual(chainedWriterState.last_actions.map((row) => row.op), ['place_on_day', 'remove_item']);
  assert.equal(chainedWriterState.saved.days[day2]?.assigned.some((row) => row.item === omittedPlaceId && row.time?.value === '09:30'), true);
  assert.equal(chainedWriterState.saved.items[secondRemoveId], undefined);
  assert.equal((await db`select id from trip_things where id = ${secondRemoveUuid}`).length, 0);

  // 3. First-intake / place-search turn with useTripState === true skips legacy runVacationAppInTurnSearch
  //    while still running prepareProactiveTripState and producing a valid reply.
  const intakeTripId = 'c34d0645-8dea-4cbe-97de-fce01f5a1321';
  const intakeTrip = {
    id: intakeTripId, customer_id: ownerId, title: 'Harbor City Escape', destination: 'Harbor City, CA',
    start_date: '2027-07-12', end_date: '2027-07-15', status: 'planning',
    metadata: { trip_state_actions: true, intakeShare: true, replyBackend: 'trip_state' },
  };
  await db`
    insert into trips (id, customer_id, title, destination, start_date, end_date, status, metadata)
    values (${intakeTripId}, ${ownerId}, ${intakeTrip.title}, ${intakeTrip.destination}, ${intakeTrip.start_date}, ${intakeTrip.end_date}, ${intakeTrip.status}, ${intakeTrip.metadata})
  `;
  const intakeSession = { ...session, trip_id: intakeTripId };
  const intakeText = 'We are planning a Harbor City vacation from July 12 to July 15, 2027 for our family of four. Find family parks and casual restaurants near the waterfront.';

  const proactivePlaces = {
    hotel: [
      { externalId: 'vk-h-1', title: 'Bayview Inn', category: 'hotel', address: '100 Harbor Way, Harbor City, CA', lat: 36.6002, lng: -121.8947, url: 'https://bayviewinn.example.com', price: 210 },
      { externalId: 'vk-h-2', title: 'Seaside Suites', category: 'hotel', address: '140 Harbor Way, Harbor City, CA', lat: 36.6012, lng: -121.8937, url: 'https://seasidesuites.example.com', price: 185 },
      { externalId: 'vk-h-3', title: 'Harbor Lodge', category: 'hotel', address: '180 Harbor Way, Harbor City, CA', lat: 36.6022, lng: -121.8927, url: 'https://harborlodge.example.com', price: 195 },
    ],
    activity: [
      { externalId: 'vk-a-1', title: 'Tidepool Beach Park', category: 'activity', address: '210 Coast Rd, Harbor City, CA', lat: 36.602, lng: -121.896, url: 'https://tidepoolpark.example.com' },
      { externalId: 'vk-a-2', title: 'Cypress Trail Overlook', category: 'activity', address: '305 Bluff Rd, Harbor City, CA', lat: 36.603, lng: -121.892, url: 'https://cypresstrail.example.com' },
      { externalId: 'vk-a-3', title: 'Marina Science Dock', category: 'activity', address: '350 Pier Rd, Harbor City, CA', lat: 36.604, lng: -121.891, url: 'https://marinadock.example.com' },
    ],
    restaurant: [
      { externalId: 'vk-r-1', title: 'Pier Chowder House', category: 'restaurant', address: '12 Wharf St, Harbor City, CA', lat: 36.6008, lng: -121.8951, url: 'https://pierchowder.example.com', price: 24 },
      { externalId: 'vk-r-2', title: 'Sandpiper Cafe', category: 'restaurant', address: '44 Wharf St, Harbor City, CA', lat: 36.6015, lng: -121.8942, url: 'https://sandpipercafe.example.com', price: 18 },
      { externalId: 'vk-r-3', title: 'Lighthouse Bistro', category: 'restaurant', address: '68 Wharf St, Harbor City, CA', lat: 36.6025, lng: -121.8935, url: 'https://lighthousebistro.example.com', price: 26 },
    ],
  };

  const proactiveSearchCategories = [];
  const intakeQueued = await withMockFetch(async (url, init = {}) => {
    const parsed = new URL(String(url));
    if (parsed.pathname === '/search') {
      return Response.json([{ lat: '36.6002', lon: '-121.8947', display_name: 'Harbor City, California, United States', address: { city: 'Harbor City', state: 'California', country_code: 'us' } }]);
    }
    if (String(url) === 'https://vk-search.test/wake') {
      const body = JSON.parse(init.body);
      proactiveSearchCategories.push(body.place?.category || '');
      return Response.json({ places: proactivePlaces[body.place?.category] || [] });
    }
    if (parsed.pathname.endsWith('/decisions')) return okDecision(0.94);
    if (parsed.pathname.endsWith('/chat/completions')) {
      const body = JSON.parse(init.body);
      return Response.json({
        model: body.model,
        choices: [{ message: { content: 'I am building your itinerary for Harbor City now and laid out a first pass you can adjust anytime. You can invite family by email invite with view access or edit access, and our household plan covers every vacation you plan for a year.' } }],
      });
    }
    throw new Error(`Unexpected external search or endpoint call on Trip State turn: ${url}`);
  }, () => queueVacationAppTurn(db, intakeSession, intakeTrip, { text: intakeText }, {
    ...hooks, tripStateActions: createTripStateActions({ env: OFFLINE_ENV, store: actionStore }),
  }, {
    requestText: intakeText,
    classification: {
      ok: true, intake: true, turnKind: 'place_search', target: 'family parks and casual restaurants',
      category: 'activity', targetKind: 'category', anchor: 'Harbor City, CA', destination: 'Harbor City, CA',
      hasDates: true, startDate: '2027-07-12', endDate: '2027-07-15',
      things: [{ title: 'Bayview Inn', kind: 'hotel' }],
      roster: [{ role: 'owner', name: 'Maya Rivera', age: null }],
      routerModel: 'router-test', understanding: BASE_INTENT,
    },
    placeSearchTurn: true, webResearchTurn: false,
  }), { TAVILI_API_KEY: 'test-key-1321' });

  assert.equal(intakeQueued.ok, true, JSON.stringify(intakeQueued));
  assert.equal(intakeQueued.status, 'replied');
  assert.equal(intakeQueued.placeSearch, null);
  assert.equal(intakeQueued.webSearch, null);
  const [intakeTurnRow] = await db`select payload from transcript_turns where request_id = ${intakeQueued.requestId} and speaker = 'customer' limit 1`;
  assert.equal(intakeTurnRow?.payload?.turnClassifier, undefined, 'legacy runVacationAppInTurnSearch must not stamp turnClassifier on Trip State turns');
  assert.equal(intakeTurnRow?.payload?.placeSearchTurn, undefined, 'legacy applyChatPlaceSearchForVacationTurn must not run on Trip State turns');
  assert.deepEqual([...proactiveSearchCategories].sort(), ['activity', 'hotel', 'restaurant']);
  const intakeRevs = await listTripStateRevisions(intakeTripId, db);
  assert.ok(intakeRevs.length >= 2);
  const readyRevState = JSON.parse(intakeRevs[intakeRevs.length - 1].state_json);
  assert.equal(validateState(readyRevState), true, ajv.errorsText(validateState.errors));
  assert.ok(readyRevState.research?.build);

  // Verify webResearchTurn: true with useTripState === true also skips legacy runVacationAppInTurnSearch.
  const webTurnText = 'Are there evening harbor cruises in July?';
  const webQueued = await withMockFetch(async (url, init = {}) => {
    const parsed = new URL(String(url));
    if (parsed.pathname.endsWith('/decisions')) return okDecision(0.02);
    if (parsed.pathname.endsWith('/chat/completions')) {
      const body = JSON.parse(init.body);
      return Response.json({ model: body.model, choices: [{ message: { content: 'I can look up evening harbor cruises in Harbor City whenever you want to add one.' } }] });
    }
    throw new Error(`Legacy web research must not run when useTripState is true: ${url}`);
  }, () => queueVacationAppTurn(db, intakeSession, intakeTrip, { text: webTurnText }, hooks, {
    requestText: webTurnText,
    classification: { ok: true, intake: false, turnKind: 'web_research', question: 'evening harbor cruises July', things: [], roster: [], routerModel: 'router-test', understanding: BASE_INTENT },
    placeSearchTurn: false, webResearchTurn: true,
  }), { TAVILI_API_KEY: 'test-key-1321' });
  assert.equal(webQueued.ok, true, JSON.stringify(webQueued));
  assert.equal(webQueued.status, 'replied');
  assert.equal(webQueued.webSearch, null);
  const [webTurnRow] = await db`select payload from transcript_turns where request_id = ${webQueued.requestId} and speaker = 'customer' limit 1`;
  assert.equal(webTurnRow?.payload?.turnClassifier, undefined);
} finally {
  await raw.close();
}

console.log('test_trip_state_full_scope_tools_and_intake_search_1321: ok');
