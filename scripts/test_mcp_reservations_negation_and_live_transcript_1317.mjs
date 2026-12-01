import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  LIVE_MCP_CHAT_PRODUCER,
  LIVE_OPENER_PRODUCER,
  LIVE_REPLY_PRODUCER,
  liveTranscriptFromRows,
  liveTurnRecord,
} from '../src/vacation/live-app-turn.mjs';
import { handleAiImportChatTurn, postStagedPreviewToChat } from '../src/vacation/mcp-chat-import.mjs';
import { handlePendingPreviewChatTurn } from '../src/vacation/mcp-chat-preview-edit.mjs';
import { tryHandleReservationsChatTurn } from '../src/vacation/mcp-reservations-chat.mjs';
import { isReservationAsk, reservationChatTurnNeedsLookup } from '../src/vacation/mcp-reservations-handshake.mjs';
import { postReservationChatTurn } from '../src/vacation/mcp-reservations-service.mjs';
import { cannedWelcomeLiveTurn } from '../src/vacation/onboarding-welcome.mjs';
import { createReservationsTestDb } from './lib/reservations-test-harness.mjs';
import { assertLiveTranscript, extractPdfText, renderLiveTranscriptPdf } from './live-transcript-dialog-pdf.mjs';
import { DIALOG_TEST_FINGERPRINT } from './vacation-app-reply-rules.mjs';

const APPROVED_MODEL = 'anthropic/claude-haiku-5.5';
const BUILD_SHA = '0123456789abcdef0123456789abcdef01234567';

const negatedInputs = [
  "Please keep planning only and don't book anything.",
  'Please keep planning only and don\u2019t book anything.',
  'Sounds great for the itinerary. Please keep planning only and do not book anything.',
  "Vacay Keepsake doesn't book reservations directly.",
  'We are not booking anything right now.',
  'Planning only for now, no booking yet.',
  'No bookings needed, just day ideas.',
  "Let's keep planning without booking anything.",
  "We won't book until the whole family confirms dates.",
  'We never book restaurants this early.',
  'Skip booking for now and keep sketching the days.',
  'Hold off on booking anything until flights are locked.',
  "Please don't reserve anything yet.",
  'Do not reserve a table yet.',
  'No reservations yet, just options.',
  "Please don't make any reservations.",
  "Don't book a table or make a reservation.",
  'Not ready to book or reserve anything yet.',
  "Keep planning only — we'll book later.",
  "Don't book Carbone.",
  'No hotel booking needed right now.',
  "We don't need a reservation there.",
];

for (const phrase of negatedInputs) {
  assert.equal(isReservationAsk(phrase), false, `negated phrase must not match isReservationAsk: ${phrase}`);
}
assert.equal(reservationChatTurnNeedsLookup("Please keep planning only and don't book anything."), false);

const positiveInputs = [
  'book Carbone for 8 on Wednesday',
  'book a table at Osteria Mozza for 4 at 7pm',
  'set up my AI for reservations',
  'make a reservation for Friday',
  'reserve a table at Balthazar for 2',
  'I need a reservation for dinner',
  "Don't book a hotel yet, but please book a table at Carbone for 4 at 7pm.",
  "Don't book Carbone, book Via Carota for 4 on Friday.",
  'No hotel booking needed, just reserve a table at Balthazar.',
];

for (const phrase of positiveInputs) {
  assert.equal(isReservationAsk(phrase), true, `affirmative phrase must match isReservationAsk: ${phrase}`);
}

const db = createReservationsTestDb();
const ownerId = crypto.randomUUID();
const trip = db.seedVacation({
  ownerCustomerId: ownerId,
  title: 'Coastal Family Week',
  destination: 'Carmel, CA',
  startDate: '2026-07-08',
  endDate: '2026-07-11',
});
const session = {
  token: 'sess-1317',
  customer_id: ownerId,
  trip_id: trip.id,
  email: 'owner-1317@example.test',
  first_name: 'Sam',
  last_name: 'Rivera',
  display_name: 'Sam Rivera',
};
const tripRef = {
  id: trip.id,
  title: trip.title,
  destination: trip.destination,
  startDate: trip.start_date,
  endDate: trip.end_date,
};
const env = { ...process.env, TIMESYNCHER_BUILD_SHA: BUILD_SHA };

const ignoredNegated = await tryHandleReservationsChatTurn(db, {
  session,
  trip: tripRef,
  requestText: "Please keep planning only and don't book anything.",
  env,
});
assert.equal(ignoredNegated, null);
assert.equal(db.tables.transcript_turns.length, 0);

const openerLive = {
  ...cannedWelcomeLiveTurn({
    text: 'Welcome, Sam. Tell me about your vacation.',
    at: '2026-11-25T00:00:00.000Z',
  }),
  buildSha: BUILD_SHA,
};
const normalCustomerLive = liveTurnRecord({
  turnIndex: 2,
  role: 'customer',
  modality: 'text',
  text: 'We want a relaxed coastal week with a nice dinner on day one.',
  at: '2026-11-25T00:00:10.000Z',
  latencyMs: 12,
  sessionE2eMs: 10000,
  jev: { jevRan: true, modelTier: 2, routeType: 'general', via: 'openrouter-decisions' },
  speakerName: 'Sam Rivera',
  buildSha: BUILD_SHA,
});
const normalAppLive = liveTurnRecord({
  turnIndex: 3,
  role: 'app',
  modality: 'text',
  text: 'Day one stays relaxed by the coast with an open evening for dinner.',
  at: '2026-11-25T00:00:13.000Z',
  latencyMs: 2800,
  sessionE2eMs: 13000,
  jev: {
    jevRan: true,
    modelTier: 2,
    routeType: 'general',
    via: 'openrouter-decisions',
    responseModel: APPROVED_MODEL,
    jevLatencyMs: 350,
    jevBeforeModel: true,
  },
  replyProducer: LIVE_REPLY_PRODUCER,
  model: {
    called: true,
    via: 'openrouter-chat',
    modelTier: 2,
    genLatencyMs: 2450,
    maxTokens: 900,
    responseModel: APPROVED_MODEL,
    quality: {
      judged: true,
      score: 4,
      disposition: 'keep',
      rewritten: false,
      model: 'typesafe/jev-1.13',
      judgeMs: 350,
    },
    log: { jevScoreDraft: 4, jevNoteReason: 'jev_no_free_text' },
  },
  buildSha: BUILD_SHA,
});

db.tables.transcript_turns.push(
  {
    id: crypto.randomUUID(),
    customer_id: ownerId,
    trip_id: trip.id,
    speaker: 'app',
    channel: 'vacation-app',
    body: openerLive.text,
    payload: { source: 'vacation_app', liveTranscript: openerLive },
    direction: 'outbound',
    received_at: null,
    sent_at: openerLive.at,
    created_at: openerLive.at,
  },
  {
    id: crypto.randomUUID(),
    customer_id: ownerId,
    trip_id: trip.id,
    speaker: 'customer',
    channel: 'vacation-app',
    body: normalCustomerLive.text,
    payload: { source: 'vacation_app', liveTranscript: normalCustomerLive },
    direction: 'inbound',
    received_at: normalCustomerLive.at,
    sent_at: null,
    created_at: normalCustomerLive.at,
  },
  {
    id: crypto.randomUUID(),
    customer_id: ownerId,
    trip_id: trip.id,
    speaker: 'app',
    channel: 'vacation-app',
    body: normalAppLive.text,
    payload: { source: 'vacation_app', liveTranscript: normalAppLive },
    direction: 'outbound',
    received_at: null,
    sent_at: normalAppLive.at,
    created_at: normalAppLive.at,
  },
);

const resTurn = await tryHandleReservationsChatTurn(db, {
  session,
  trip: tripRef,
  requestText: 'book Carbone for 4 on Wednesday',
  body: { text: 'book Carbone for 4 on Wednesday', voiceMode: false },
  env,
});
assert.equal(resTurn.ok, true);

const importTurn = await handleAiImportChatTurn(db, {
  session,
  trip: tripRef,
  requestText: 'I want to import vacation details from my AI',
  body: { text: 'I want to import vacation details from my AI', voiceMode: true },
  env,
});
assert.equal(importTurn.ok, true);

await postReservationChatTurn(db, {
  tripId: trip.id,
  ownerCustomerId: ownerId,
  body: 'Booked by your AI: Carbone (confirmation #C-42).',
  reservationCard: { kind: 'ai_reservation_status', status: 'booked' },
});
const stagedAsyncCard = await postStagedPreviewToChat(db, {
  tokenRecord: { tripId: trip.id, ownerCustomerId: ownerId, role: 'owner', metadata: { personCustomerId: ownerId } },
  changeSetId: crypto.randomUUID(),
  kind: 'draft_import',
  preview: { preview_hash: 'hash-async', counts: { days: 1 }, days: [] },
  replyBody: 'Your AI staged a preview for your review.',
});
assert.ok(stagedAsyncCard);

const asyncRows = db.tables.transcript_turns.slice(-2);
assert.equal(asyncRows.every((row) => row.payload.liveTranscript === undefined), true);

db.tables.vacation_mcp_change_sets.push({
  id: crypto.randomUUID(),
  scope_trip_id: trip.id,
  target_trip_id: trip.id,
  token_id: null,
  kind: 'draft_import',
  apply_mode: 'populate_scoped',
  status: 'pending_approval',
  summary: 'Draft coastal plan',
  payload: {
    vacation: { title: trip.title, destination: trip.destination, start_date: '2026-07-08', end_date: '2026-07-11' },
    days: [{ day_number: 1, date: '2026-07-08', title: 'Arrival' }],
    restaurants: [{ ref: 'r1', title: 'Harbor Bistro', day_date: '2026-07-08', start_time: '19:00' }],
  },
  preview: {
    preview_hash: 'hash-v1',
    preview_version: 1,
    days: [{ day_number: 1, date: '2026-07-08', title: 'Arrival', items: [{ ref: 'r1', category: 'restaurant', title: 'Harbor Bistro' }] }],
  },
  created_at: '2026-11-25T00:01:00.000Z',
  updated_at: '2026-11-25T00:01:00.000Z',
});
const editTurn = await handlePendingPreviewChatTurn(db, {
  session,
  trip: tripRef,
  requestText: 'move Harbor Bistro to 8:00 PM',
  body: { text: 'move Harbor Bistro to 8:00 PM', voiceMode: false },
  env,
});
assert.equal(editTurn.ok, true);

const liveRows = db.tables.transcript_turns.filter((row) => row.payload?.liveTranscript != null);
const doc = liveTranscriptFromRows({ session, rows: liveRows });
doc.deployBanner = `live ${BUILD_SHA} https://vacation-staging.timesyncher.com`;

assert.deepEqual(
  doc.turns.map((turn) => turn.turnIndex),
  [1, 2, 3, 4, 5, 6, 7, 8, 9],
);
assert.equal(doc.turns[0].replyProducer, LIVE_OPENER_PRODUCER);
assert.equal(doc.turns[3].modality, 'text');
assert.equal(doc.turns[4].modality, 'text');
assert.equal(doc.turns[4].replyProducer, LIVE_MCP_CHAT_PRODUCER);
assert.equal(doc.turns[4].jev.jevRan, false);
assert.equal(doc.turns[4].jev.reason, 'mcp_reservations_chat');
assert.equal(doc.turns[5].modality, 'voice');
assert.equal(doc.turns[6].modality, 'voice');
assert.equal(doc.turns[6].replyProducer, LIVE_MCP_CHAT_PRODUCER);
assert.equal(doc.turns[6].jev.reason, 'mcp_ai_import_chat');
assert.equal(doc.turns[7].modality, 'text');
assert.equal(doc.turns[8].modality, 'text');
assert.equal(doc.turns[8].replyProducer, LIVE_MCP_CHAT_PRODUCER);
assert.equal(doc.turns[8].jev.reason, 'mcp_preview_edit_chat');

const checked = assertLiveTranscript(doc);
assert.equal(checked.turns.length, 9);

const pdf = renderLiveTranscriptPdf(doc, { trip: trip.title });
assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
const pdfText = extractPdfText(pdf);
assert.match(pdfText, /book Carbone for 4 on Wednesday/);
assert.match(pdfText, /doesn't book reservations directly/);
assert.match(pdfText, /Ready to import into "Coastal Family Week" from your AI\./);
assert.match(pdfText, /Updated your pending preview:/);

assert.throws(
  () => assertLiveTranscript({
    ...doc,
    turns: doc.turns.map((turn, idx) => (idx === 4 ? { ...turn, invented: true } : turn)),
  }),
  /marked invented/,
);
assert.throws(
  () => assertLiveTranscript({
    ...doc,
    turns: doc.turns.map((turn, idx) => (idx === 4 ? { ...turn, jev: { jevRan: false, reason: 'not_mcp' } } : turn)),
  }),
  /must record jevRan false and an mcp_\* reason/,
);
assert.throws(
  () => assertLiveTranscript({
    ...doc,
    turns: doc.turns.map((turn, idx) => (idx === 4 ? { ...turn, text: DIALOG_TEST_FINGERPRINT, storedText: DIALOG_TEST_FINGERPRINT } : turn)),
  }),
  /invented or stamped/,
);
assert.throws(
  () => assertLiveTranscript({
    ...doc,
    turns: doc.turns.map((turn, idx) => (idx === 4 ? { ...turn, replyProducer: null } : turn)),
  }),
  /did not come from vacation-app-reply-rules/,
);

console.log('test_mcp_reservations_negation_and_live_transcript_1317: ok');
