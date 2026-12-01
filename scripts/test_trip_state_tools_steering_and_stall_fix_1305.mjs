import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { produceLiveAppReply } from '../src/vacation/live-app-turn.mjs';
import { useNominatimStore } from '../src/vacation/nominatim-store.mjs';
import { persistVacationAppOutboundReply } from '../src/vacation/reply-ship.mjs';
import { tripStateCapabilities } from '../src/vacation/trip-state-action-registry.mjs';
import { createTripStateActionStore } from '../src/vacation/trip-state-action-store.mjs';
import { createTripStateActions } from '../src/vacation/trip-state-actions.mjs';
import { finishTripStateRewrite, isTripStateRewriteFallback } from '../src/vacation/trip-state-live-turn.mjs';
import { classifyTripStateRewriteFailure, pinTripStateContext, tripStateNeedsRewrite } from '../src/vacation/trip-state-model-context.mjs';
import { createTripStateRevisionStore } from '../src/vacation/trip-state-revision-store.mjs';
import { buildSafeGroundedTripStateReply } from '../src/vacation/trip-state-rewrite-recovery.mjs';
import { findVkAdminVacation } from '../src/vacation/vk-admin-review-data.mjs';

const readText = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const ajv = new Ajv2020({ strictRequired: false, strictTypes: false });
addFormats(ajv);
const validateState = ajv.compile(JSON.parse(readText('../src/vacation/trip-state.schema.json')));
const BASE_INTENT = { intent: { asksPrice: false, asksAccess: false, pullsAccess: false, seats: [], ask: false } };
const OFFLINE_ENV = { OPENROUTER_API_KEY: 'test-key-offline' };

async function withMockFetch(handler, fn) {
  const original = globalThis.fetch;
  const originalPath = process.env.PATH;
  globalThis.fetch = handler;
  process.env.PATH = '/nonexistent';
  try { return await fn(); } finally {
    globalThis.fetch = original;
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
  }
}

{
  const trip = { id: 'trip-cap', status: 'planning', metadata: { intakeShare: true, trip_state_actions: true } };
  const ownerCaps = tripStateCapabilities({ env: {}, trip, backing: 'intake', grant: 'owner', locked: false, read: 'current' });
  for (const name of ['search_places', 'set_time', 'undo', 'invite_collaborator']) {
    assert.equal(ownerCaps.actions[name].enabled, true, `${name} should be enabled for owner`);
    assert.equal(ownerCaps.actions[name].reason, 'ready', `${name} reason`);
  }
  assert.equal(ownerCaps.actions.add_bar_before.enabled, false);
  assert.equal(ownerCaps.actions.add_bar_before.reason, 'not_wired');

  const editCaps = tripStateCapabilities({ env: {}, trip, backing: 'intake', grant: 'edit', locked: false, read: 'current' });
  assert.equal(editCaps.actions.search_places.enabled, true);
  assert.equal(editCaps.actions.set_time.enabled, true);
  assert.equal(editCaps.actions.undo.enabled, true);
  assert.equal(editCaps.actions.invite_collaborator.enabled, false);
  assert.equal(editCaps.actions.invite_collaborator.reason, 'no_grant');

  const heldCaps = tripStateCapabilities({ env: {}, trip, backing: 'intake', grant: 'owner', locked: false, read: 'current', emailHeld: true });
  assert.equal(heldCaps.email, 'held');
  assert.equal(heldCaps.actions.invite_collaborator.enabled, false);
  assert.equal(heldCaps.actions.invite_collaborator.reason, 'on_hold');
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

const geocodeCache = new Map();
useNominatimStore({
  async getCachedGeocode(key) { return geocodeCache.get(key) ?? null; },
  async putCachedGeocode(key, payload) { geocodeCache.set(key, payload); },
  async runNominatimThrottled(work) { return { result: await work(), throttleWaitMs: 0 }; },
});

try {
  for (const migration of ['001_vacation_mvp', '003_trip_things_source', '010_vacation_trip_state_actions', '011_vacation_trip_state_revisions']) {
    await raw.exec(readText(`../db/migrations/${migration}.sql`));
  }

  const ownerId = '85b0757c-a9d7-4bb0-96d4-78c28a4c86d5';
  const tripId = 'b24d0645-8dea-4cbe-97de-fce01f5a4814';
  const trip = {
    id: tripId, customer_id: ownerId, title: 'Orlando Family Trip', destination: 'Orlando, FL',
    start_date: '2027-04-05', end_date: '2027-04-09', status: 'planning',
    metadata: { trip_state_actions: true, intakeShare: true },
  };
  await db`insert into customers (id, email, display_name) values (${ownerId}, 'sofia@example.invalid', 'Sofia Lopez')`;
  await db`
    insert into trips (id, customer_id, title, destination, start_date, end_date, status, metadata)
    values (${tripId}, ${ownerId}, ${trip.title}, ${trip.destination}, ${trip.start_date}, ${trip.end_date}, ${trip.status}, ${trip.metadata})
  `;

  const revStore = createTripStateRevisionStore({ env: {}, pool });
  const actionStore = createTripStateActionStore({ env: {}, pool });
  const wakeRequests = [];
  const searchFetch = async (url, init = {}) => {
    const href = String(url);
    if (href.includes('nominatim') || href.includes('/search?')) {
      return Response.json([{
        lat: '28.5383', lon: '-81.3792',
        display_name: 'Orlando, Orange County, Florida, United States',
        address: { city: 'Orlando', state: 'Florida', country_code: 'us' },
      }]);
    }
    if (href === 'https://vk-search.test/wake') {
      wakeRequests.push({ auth: init.headers?.authorization || init.headers?.Authorization || '', body: JSON.parse(init.body) });
      return Response.json({
        places: [
          {
            externalId: 'vk-orl-hotel-1', title: 'Buena Vista Suites', category: 'hotel',
            address: '8203 World Center Dr, Orlando, FL', lat: 28.3682, lng: -81.4987,
            url: 'https://buenavistasuites.example.com', price: 189,
          },
          {
            externalId: 'vk-orl-park-1', title: 'Magic Kingdom', category: 'activity',
            address: '1180 Seven Seas Dr, Lake Buena Vista, FL', lat: 28.4177, lng: -81.5812,
            url: 'https://magickingdom.example.com',
          },
        ],
      });
    }
    throw new Error(`Unexpected search fetch: ${href}`);
  };
  const actions = createTripStateActions({
    env: { VK_SEARCH_WAKE_URL: 'https://vk-search.test/wake', VK_SEARCH_WAKE_TOKEN: 'secret-bearer-1305' },
    store: actionStore,
    fetchImpl: searchFetch,
  });
  const exec = (state, { req, key, turn, text, op, args, spans = {}, commands = [{ op, args }] }) => actions.execute({
    context: {
      trip, tripId, actorId: ownerId, requestId: req, operationKey: key, turn, state,
      siteRevision: state.saved.site_revision, customerText: text,
      authority: { source: 'customer', id: 'current', commands, spans },
    },
    op,
    args,
  });

  const rev1 = await revStore.prepare({
    trip, requestId: 'req-1305-t1', turn: 1, actorId: ownerId,
    text: 'Can you search for kid-friendly hotels in Orlando and help plan Tuesday?',
  });
  const state1 = JSON.parse(rev1.state_json);
  assert.equal(validateState(state1), true, ajv.errorsText(validateState.errors));
  assert.ok(state1.open_asks.length >= 1, 'open_asks must capture customer ask and lodging milestone');
  assert.equal(state1.next_steps[0].task === 'Wait for the next request.', false);
  assert.ok(state1.next_steps.some((step) => /search|lodging|hotel/i.test(step.task)));

  const searchRes = await exec(state1, {
    req: 'req-1305-t1', key: 'search-hotels', turn: 1,
    text: 'Can you search for kid-friendly hotels in Orlando?',
    op: 'search_places', args: { area: 'Orlando, FL', category: 'hotel', criteria: 'kid-friendly suites near parks' },
    commands: [],
  });
  assert.equal(validateState(searchRes.state), true, ajv.errorsText(validateState.errors));
  assert.equal(searchRes.status.result, 'found');
  assert.equal(searchRes.actions.length, 0, 'search_places must not mutate itinerary');
  assert.equal(wakeRequests.length, 1);
  assert.equal(wakeRequests[0].auth, 'Bearer secret-bearer-1305');
  assert.ok(Object.values(searchRes.state.candidates).some((c) => c.title === 'Buena Vista Suites'));

  const dayIds = Object.entries(searchRes.state.saved.days).sort(([, a], [, b]) => a.date.localeCompare(b.date)).map(([id]) => id);
  const [day1, day2, , , day5] = dayIds;
  const addText = 'Please add Magic Kingdom on Tuesday.';
  const mkArgs = { type: 'park', label: 'Magic Kingdom', evidence: 'mk' };
  const addRes = await exec(searchRes.state, {
    req: 'req-1305-t2', key: 'add-mk', turn: 2, text: addText, op: 'add_named_item', args: mkArgs,
    spans: { mk: { kind: 'place', start: addText.indexOf('Magic Kingdom'), end: addText.indexOf('Magic Kingdom') + 13 } },
  });
  assert.equal(addRes.status.result, 'applied');
  const mkId = addRes.status.refs[0];
  assert.ok(addRes.state.open_asks.some((ask) => ask.refs.includes(mkId)));

  const placeRes = await exec(addRes.state, {
    req: 'req-1305-t3', key: 'place-mk', turn: 3, text: addText,
    op: 'place_on_day', args: { item: mkId, day: day2, role: 'visit' },
  });
  assert.equal(placeRes.status.result, 'applied');
  assert.equal(placeRes.state.open_asks.some((ask) => ask.id === `ask-place-${mkId}`), false);
  assert.ok(placeRes.state.answered.some((ask) => ask.id === `ask-place-${mkId}` && ask.status === 'done'));

  const timeText = 'Set Magic Kingdom to 10:15 AM on Tuesday.';
  const timeArgs = { item: mkId, day: day2, time: { value: '10:15', precision: 'exact' }, time_evidence: 'clock' };
  const timeRes = await exec(placeRes.state, {
    req: 'req-1305-t4', key: 'set-mk-time', turn: 4, text: timeText, op: 'set_time', args: timeArgs,
    spans: { clock: { kind: 'time', start: timeText.indexOf('10:15 AM'), end: timeText.indexOf('10:15 AM') + 8 } },
  });
  assert.equal(validateState(timeRes.state), true, ajv.errorsText(validateState.errors));
  assert.equal(timeRes.status.result, 'applied');
  assert.deepEqual(timeRes.state.saved.days[day2].assigned[0].time, { value: '10:15', precision: 'exact' });

  const undoArgs = { edit_id: timeRes.status.receipt };
  const undoRes = await exec(timeRes.state, {
    req: 'req-1305-t5', key: 'undo-mk-time', turn: 5, text: 'Undo that time change.', op: 'undo', args: undoArgs,
  });
  assert.equal(validateState(undoRes.state), true, ajv.errorsText(validateState.errors));
  assert.equal(undoRes.status.result, 'applied');
  assert.equal(undoRes.state.saved.days[day2].assigned[0].time, null);
  const undoReplay = await exec(undoRes.state, {
    req: 'req-1305-t5', key: 'undo-mk-time', turn: 5, text: 'Undo that time change.', op: 'undo', args: undoArgs,
  });
  assert.equal(undoReplay.status.result, 'no_change');

  const tempText = 'Add EPCOT.';
  const tempAdd = await exec(undoRes.state, {
    req: 'req-1305-t6', key: 'add-epcot', turn: 6, text: tempText,
    op: 'add_named_item', args: { type: 'park', label: 'EPCOT', evidence: 'epcot' },
    spans: { epcot: { kind: 'place', start: tempText.indexOf('EPCOT'), end: tempText.indexOf('EPCOT') + 5 } },
  });
  const epcotId = tempAdd.status.refs[0];
  const undoAdd = await exec(tempAdd.state, {
    req: 'req-1305-t7', key: 'undo-add-epcot', turn: 7, text: 'Undo adding EPCOT.',
    op: 'undo', args: { edit_id: tempAdd.status.receipt },
  });
  assert.equal(validateState(undoAdd.state), true, ajv.errorsText(validateState.errors));
  assert.equal(undoAdd.status.result, 'applied');
  assert.equal(undoAdd.state.saved.items[epcotId], undefined);

  const sendInviteText = 'Please send Mateo Lopez an edit invite at mateo@example.invalid.';
  const sendInviteArgs = { name: 'Mateo Lopez', email: 'mateo@example.invalid', access: 'edit', send_request: true };
  const unauthInvite = await exec(undoAdd.state, {
    req: 'req-1305-t8a', key: 'invite-no-span', turn: 8, text: 'Mateo is coming on the trip.',
    op: 'invite_collaborator', args: sendInviteArgs,
  });
  assert.equal(unauthInvite.status.result, 'denied');

  const queuedInvite = await exec(undoAdd.state, {
    req: 'req-1305-t8', key: 'invite-send-mateo', turn: 8, text: sendInviteText,
    op: 'invite_collaborator', args: sendInviteArgs,
    spans: { send: { kind: 'invite_send', name: 'Mateo Lopez', email: 'mateo@example.invalid', access: 'edit', start: 0, end: sendInviteText.length } },
  });
  assert.equal(validateState(queuedInvite.state), true, ajv.errorsText(validateState.errors));
  assert.equal(queuedInvite.status.result, 'applied');
  assert.equal(Object.values(queuedInvite.state.saved.invites)[0].status, 'queued');
  assert.equal(queuedInvite.state.capabilities.email, 'explicit_request_only');

  const holdText = 'Hold off on sending the view invite for Elena.';
  const holdArgs = { name: 'Elena', email: '', access: 'view', send_request: false };
  const heldViaInvite = await exec(queuedInvite.state, {
    req: 'req-1305-t9', key: 'invite-hold-elena', turn: 9, text: holdText,
    op: 'invite_collaborator', args: holdArgs,
    spans: { grant: { kind: 'access_grant', name: 'Elena', access: 'view', start: 0, end: holdText.length } },
  });
  assert.equal(validateState(heldViaInvite.state), true, ajv.errorsText(validateState.errors));
  assert.equal(heldViaInvite.status.result, 'applied');
  assert.equal(heldViaInvite.state.capabilities.email, 'held');
  assert.equal(heldViaInvite.state.capabilities.actions.invite_collaborator.reason, 'on_hold');

  const revTurn26 = await revStore.prepare({ trip, requestId: 'req-1305-t26', turn: 26, actorId: ownerId, text: 'Looks good so far.' });
  const state26 = JSON.parse(revTurn26.state_json);
  assert.equal(validateState(state26), true, ajv.errorsText(validateState.errors));
  assert.ok(state26.open_asks.length > 0);
  assert.equal(state26.next_steps.some((step) => step.task === 'Wait for the next request.'), false);
  assert.ok(state26.next_steps.some((step) => /lodging|open itinerary days|held invite/i.test(step.task)));

  const fatalBooking = classifyTripStateRewriteFailure({
    draft: 'Your stay at Buena Vista Suites is now booked for $499 per night.',
    quality: { judged: true, score: 2, unbackedChangeClaim: false, jevFocus: 'misses_ask' },
    state: state26, customerTurn: 'Any hotel ideas?',
  });
  assert.equal(fatalBooking.fatal, true);
  assert.ok(fatalBooking.reasons.includes('fabricated_booking_claim'));
  assert.ok(fatalBooking.reasons.includes('fabricated_price_claim'));

  const benignConv = classifyTripStateRewriteFailure({
    draft: 'Keeping mornings light with an afternoon pool break works well for young kids.',
    quality: { judged: true, score: 2, unbackedChangeClaim: false, jevFocus: 'misses_ask' },
    state: state26, customerTurn: 'How should we pace our park days with young kids?',
  });
  assert.equal(benignConv.fatal, false);
  assert.deepEqual(benignConv.reasons, []);

  const pinned26 = pinTripStateContext(revTurn26, { customerTurn: 'How should we pace our park days with young kids?' });
  const benignDraft = 'Easy mornings and midday pool breaks are great for young kids.';
  const benignRewrite = 'A gentle morning pace with an afternoon pool break keeps young kids happy while visiting Magic Kingdom.';
  let rewritePromptSeen = '';
  const benignResult = await withMockFetch(async (url, init) => {
    const body = JSON.parse(init.body);
    if (new URL(url).pathname.endsWith('/decisions')) {
      return Response.json({ answers: { overall_quality: { score: 2 }, disposition: { choice: 'rewrite' }, fix_focus: { choice: 'misses_ask' }, claims_mutation: { noul: 0.02 }, change_claim_grounded: { noul: 0.99 } } });
    }
    rewritePromptSeen = JSON.stringify(body.messages);
    return Response.json({ model: body.model, choices: [{ message: { content: `${benignRewrite}\nWHAT_I_CHANGED: Added Magic Kingdom context.` } }] });
  }, () => finishTripStateRewrite({
    pending: {
      customerTurn: 'How should we pace our park days with young kids?', draft: benignDraft,
      draftModel: 'anthropic/claude-haiku-5.5', draftScore: 2,
      quality: { judged: true, score: 2, scoreRaw: 0.25, disposition: 'rewrite', jevFocus: 'misses_ask', wantsRewrite: true, unbackedChangeClaim: false },
      jev: { jevRan: true, modelTier: 3 }, model: { called: true, responseModel: 'anthropic/claude-haiku-5.5', modelTier: 3 },
      tripStateContext: pinned26,
    },
    env: OFFLINE_ENV, rules: { ok: true },
  }));
  assert.equal(benignResult.reply, benignRewrite);
  assert.equal(tripStateNeedsRewrite(benignResult.quality), false);
  assert.match(benignResult.log.rewriteFailReason, /^benign_rewrite_shipped:/);
  assert.equal(benignResult.log.draftText, benignDraft);
  assert.match(rewritePromptSeen, /jev fix_focus misses_ask/);

  const fatalDraft = 'I booked Buena Vista Suites for $499 per night and confirmed your Magic Kingdom tickets.';
  const fatalRewrite = 'Your Buena Vista Suites room is now booked and your card was charged $499.';
  const fatalResult = await withMockFetch(async (url, init) => {
    const body = JSON.parse(init.body);
    if (new URL(url).pathname.endsWith('/decisions')) {
      return Response.json({ answers: { overall_quality: { score: 1 }, disposition: { choice: 'rewrite' }, fix_focus: { choice: 'misses_ask' }, claims_mutation: { noul: 0.98 }, change_claim_grounded: { noul: 0.02 } } });
    }
    return Response.json({ model: body.model, choices: [{ message: { content: `${fatalRewrite}\nWHAT_I_CHANGED: Restated hotel.` } }] });
  }, () => finishTripStateRewrite({
    pending: {
      customerTurn: 'Can you look up hotels near Magic Kingdom?', draft: fatalDraft,
      draftModel: 'anthropic/claude-haiku-5.5', draftScore: 1,
      quality: { judged: true, score: 1, scoreRaw: 0, disposition: 'rewrite', jevFocus: 'misses_ask', wantsRewrite: true, unbackedChangeClaim: true },
      jev: { jevRan: true, modelTier: 3 }, model: { called: true, responseModel: 'anthropic/claude-haiku-5.5', modelTier: 3 },
      tripStateContext: pinned26,
    },
    env: OFFLINE_ENV, rules: { ok: true },
  }));
  const expectedGrounded = buildSafeGroundedTripStateReply({ state: pinned26.state, customerTurn: 'Can you look up hotels near Magic Kingdom?' });
  assert.ok(expectedGrounded && expectedGrounded.includes('Magic Kingdom'));
  assert.equal(fatalResult.reply, expectedGrounded);
  assert.equal(isTripStateRewriteFallback(fatalResult), true);
  assert.equal(isTripStateRewriteFallback({ ...fatalResult, reply: 'Tampered reply' }), false);
  assert.equal(fatalResult.log.rewriteFailReason, 'rewrite_unbacked_change_claim');
  assert.equal(fatalResult.log.draftText, fatalDraft);

  const reqAdmin = '99999999-8888-4777-8666-555555555555';
  await db`insert into vacation_requests (id, customer_id, trip_id, request_text) values (${reqAdmin}, ${ownerId}, ${tripId}, 'Can you look up hotels?')`;
  const revAdmin = await revStore.prepare({ trip, requestId: reqAdmin, turn: 27, actorId: ownerId, text: 'Can you look up hotels?' });
  const shippedFatal = await persistVacationAppOutboundReply({
    db, transcriptOwnerId: ownerId, tripId, requestId: reqAdmin,
    produced: { ...fatalResult, tripStateContext: pinTripStateContext(revAdmin, { customerTurn: 'Can you look up hotels?' }) },
    base: { requestId: reqAdmin, reply: null }, customerTurnIndex: 27, sessionE2eMs: 1, exchangeLatency: 1,
    requestText: 'Can you look up hotels?', classification: {}, jobFields: {}, vacationAppTripSummary: (row) => row,
    tripStateReady: true, tripStateStore: revStore, recordCustomerThingNotes: async () => [], publishIntakeShare: async () => {},
  });
  assert.equal(shippedFatal.status, 'replied');
  assert.equal(shippedFatal.reply, expectedGrounded);

  const adminDetail = await findVkAdminVacation(db, tripId, { detail: true, includeFixtures: false });
  const replyDetail = adminDetail.replyDetails.find(Boolean);
  assert.equal(replyDetail.rewriteFailReason, 'rewrite_unbacked_change_claim');
  assert.equal(replyDetail.draftText, fatalDraft);

  const liveSearchReq = '88888888-7777-4666-8555-444444444444';
  await db`insert into vacation_requests (id, customer_id, trip_id, request_text) values (${liveSearchReq}, ${ownerId}, ${tripId}, 'Find Orlando parks.')`;
  const livePlanRev = await revStore.prepare({ trip, requestId: liveSearchReq, turn: 28, actorId: ownerId, phase: 'planning', text: 'Find Orlando parks.' });
  let chatCalls = 0;
  let writerStateSawCandidates = false;
  const liveSearchResult = await withMockFetch(async (url, init) => {
    const body = JSON.parse(init.body);
    if (new URL(url).pathname.endsWith('/decisions')) {
      return Response.json({ answers: { overall_quality: { score: 5 }, disposition: { choice: 'keep' }, fix_focus: { choice: 'keep' }, claims_mutation: { noul: 0.01 }, change_claim_grounded: { noul: 0.99 } } });
    }
    chatCalls += 1;
    if (chatCalls === 1) {
      assert.ok(body.tools.some((t) => t.function.name === 'search_places'));
      return Response.json({
        model: body.model,
        choices: [{ message: { content: '', tool_calls: [{ id: 'call-search-1', type: 'function', function: { name: 'search_places', arguments: JSON.stringify({ area: 'Orlando, FL', category: 'park', criteria: 'theme parks' }) } }] } }],
      });
    }
    const writerTripState = JSON.parse(body.messages[1].content[0].text).trip_state;
    writerStateSawCandidates = Object.keys(writerTripState.candidates).length > 0
      && writerTripState.tool_status.some((row) => row.op === 'search_places' && row.result === 'found');
    return Response.json({ model: body.model, choices: [{ message: { content: 'I found Magic Kingdom in Orlando if you want to explore more park options.' } }] });
  }, () => produceLiveAppReply({
    customerTurn: 'Find Orlando parks.', session: { trip_id: tripId, customer_id: ownerId }, priorTurns: [],
    trip, tripStateRevision: livePlanRev, tripStateActions: actions, tripStateStore: revStore,
    tripStateActionContext: {
      trip, tripId, actorId: ownerId, requestId: liveSearchReq, operationKey: 'live-search', turn: 28,
      customerText: 'Find Orlando parks.', authority: { source: 'customer', id: 'current', commands: [], spans: {} },
      prepareArgs: { trip, requestId: liveSearchReq, turn: 28, actorId: ownerId, text: 'Find Orlando parks.' },
    },
    env: OFFLINE_ENV, understanding: BASE_INTENT,
  }));
  assert.equal(writerStateSawCandidates, true);
  assert.match(liveSearchResult.reply, /Magic Kingdom/);
  assert.ok(day1 && day5);
} finally {
  useNominatimStore(null);
  await raw.close();
}

console.log('test_trip_state_tools_steering_and_stall_fix_1305: ok');
