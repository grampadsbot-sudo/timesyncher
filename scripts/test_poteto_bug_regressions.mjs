import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

test('initial and deferred chat replies store vacation copy and preserve the source link', async (t) => {
  const { commitShippedRewrite, persistVacationAppOutboundReply } = await import('../src/vacation/reply-ship.mjs');
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec(`
    create table transcript_turns (
      id integer generated always as identity primary key,
      customer_id text, trip_id text, request_id text, speaker text, channel text,
      body text, payload jsonb, direction text, sent_at timestamptz, response_latency_ms integer
    );
    create table trips (
      id text, title text, destination text, start_date date, end_date date, status text, metadata jsonb
    );
    create table onboarding_sessions (id text primary key, metadata jsonb, updated_at timestamptz);
  `);
  const db = async (strings, ...values) => (await pg.query(
    strings.reduce((sql, part, index) => index ? `${sql}$${index}${part}` : part, ''), values,
  )).rows;
  const tripId = 'fixture-vacation';
  const customerId = 'fixture-customer';
  const requestText = 'Could you help us plan a summer break?';
  const source = new URL('/trip/guide', 'https://example.test').href;
  const modelReply = `Your Trip and our other trips can start here: ${source}`;
  const expected = `Your Vacation and our other vacations can start here: ${source}`;
  const draft = { reply: modelReply, model: { quality: { judged: true, score: 4 } } };
  const hooks = {
    recordCustomerThingNotes: async () => [],
    publishIntakeShare: () => assert.fail('A chat-only turn must not publish a vacation website'),
  };

  const direct = await persistVacationAppOutboundReply({
    db, tripId, requestId: 'direct-reply', transcriptOwnerId: customerId,
    produced: { ...draft }, customerTurnIndex: 1, exchangeLatency: 1, sessionE2eMs: 1,
    classification: { ok: true, roster: [] }, jobFields: {}, requestText,
    intakeThings: [], ...hooks,
  });
  const rewritten = await commitShippedRewrite(db, { id: 'fixture-session', customer_id: customerId }, {
    tripId, requestId: 'deferred-rewrite', customerTurnIndex: 2, customerTurn: requestText,
  }, { ...draft }, hooks);

  const transcript = await db`
    select body, payload->'liveTranscript'->>'text' as "transcriptText"
    from transcript_turns where direction = 'outbound' order by id
  `;
  assert.deepEqual(transcript, Array.from({ length: 2 }, () => ({ body: expected, transcriptText: expected })));
  assert.deepEqual([direct, rewritten].map(({ status, reply }) => ({ status, reply })), [
    { status: 'replied', reply: expected }, { status: 'replied', reply: expected },
  ]);
});

test('a weekend vacation answers the dates and length goal', async () => {
  const { evaluateVkAppConversationManager } = await import('../src/vacation/vk-conversation-manager.mjs');
  const dateGoal = 'dates_and_length';
  const evaluate = (customerTurn) => evaluateVkAppConversationManager({
    trip: { id: 'fixture-vacation', destination: 'Oslo', metadata: {} }, customerTurn, env: {},
  });
  const withoutLength = evaluate('We would like to visit the harbor.');
  assert.ok(withoutLength.snapshot.goals.some(({ id, status }) => id === dateGoal && status !== 'done'));
  const withLength = evaluate('We would like to visit the harbor on a weekend vacation.');
  assert.equal(withLength.snapshot.goals.find(({ id }) => id === dateGoal)?.status, 'done');
});

test('review cards omit stars when the quoted scale conflicts with the saved rating scale', async () => {
  const { writeDossierReviews } = await import('../src/vacation/thing-dossier-fields.mjs');
  const url = 'https://example.test/market-reviews';
  const snippets = [
    'The bakery sells rye rolls from the corner stall.',
    'The covered aisle has tables for lunch.',
    'The north entrance opens beside the bus stop.',
    'The orchard stall sells pears by the bag.',
  ];
  const card = (scale) => {
    const quote = `Rating 4.2 of ${scale} from 31 reviews.`;
    const text = [quote, ...snippets].join(' ');
    return writeDossierReviews({ category: 'store' }, {
      pages: [{ url, text, sha256: createHash('sha256').update(text).digest('hex'), fetchedAt: '2026-01-01T00:00:00Z' }],
      ratingEvidence: { average: 4.2, count: 31, scaleMax: 5, url, quote },
      reviewsLabel: 'Representative reviews written from 31 reviews',
      reviews: snippets.map((snippet) => ({
        text: snippet, representative: true, claims: [{ text: snippet, supported: true, pages: ['p1'] }],
      })),
    });
  };
  assert.equal(card(5).review1Rating, '4');
  const conflict = card(10);
  assert.equal(conflict.review1, null);
  assert.equal(conflict.review1Rating, null);
  assert.ok(conflict.missingFields.includes('reviews'));
});
