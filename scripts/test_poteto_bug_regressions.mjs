import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

async function openTranscriptFixture(t) {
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
  return async (strings, ...values) => (await pg.query(
    strings.reduce((sql, part, index) => index ? `${sql}$${index}${part}` : part, ''), values,
  )).rows;
}

const chatOnlyHooks = {
  recordCustomerThingNotes: async () => [],
  publishIntakeShare: () => assert.fail('A chat-only turn must not publish a vacation website'),
};

test('initial and deferred chat replies store vacation copy and preserve the source link', async (t) => {
  const { commitShippedRewrite, persistVacationAppOutboundReply } = await import('../src/vacation/reply-ship.mjs');
  const db = await openTranscriptFixture(t);
  const tripId = 'fixture-vacation';
  const customerId = 'fixture-customer';
  const requestText = 'Could you help us plan a summer break?';
  const source = new URL('/trip/guide', 'https://example.test').href;
  const modelReply = `Your Trip and our other trips can start here: ${source}`;
  const expected = `Your Vacation and our other vacations can start here: ${source}`;
  const draft = { reply: modelReply, model: { quality: { judged: true, score: 4 } } };
  const direct = await persistVacationAppOutboundReply({
    db, tripId, requestId: 'direct-reply', transcriptOwnerId: customerId,
    produced: { ...draft }, customerTurnIndex: 1, exchangeLatency: 1, sessionE2eMs: 1,
    classification: { ok: true, roster: [] }, jobFields: {}, requestText,
    intakeThings: [], ...chatOnlyHooks,
  });
  const rewritten = await commitShippedRewrite(db, { id: 'fixture-session', customer_id: customerId }, {
    tripId, requestId: 'deferred-rewrite', customerTurnIndex: 2, customerTurn: requestText,
  }, { ...draft }, chatOnlyHooks);

  const transcript = await db`
    select body, payload->'liveTranscript'->>'text' as "transcriptText"
    from transcript_turns where direction = 'outbound' order by id
  `;
  assert.deepEqual(transcript, Array.from({ length: 2 }, () => ({ body: expected, transcriptText: expected })));
  assert.deepEqual([direct, rewritten].map(({ status, reply }) => ({ status, reply })), [
    { status: 'replied', reply: expected }, { status: 'replied', reply: expected },
  ]);
});

test('first intake ships the model reply without a scripted collaborator pitch', async (t) => {
  const { persistVacationAppOutboundReply } = await import('../src/vacation/reply-ship.mjs');
  const db = await openTranscriptFixture(t);
  const reply = 'A weekend in Oslo sounds lovely. Where would you like to stay?';
  const result = await persistVacationAppOutboundReply({
    db, transcriptOwnerId: 'fixture-customer', tripId: 'fixture-vacation', requestId: 'fixture-intake',
    firstIntake: true, customerTurnIndex: 1, exchangeLatency: 1, sessionE2eMs: 1,
    requestText: 'I am thinking about a weekend in Oslo.',
    classification: { ok: true, intake: true, roster: [] }, jobFields: {}, intakeThings: [],
    produced: { reply, model: { quality: { judged: true, score: 4 } } }, ...chatOnlyHooks,
  });
  assert.deepEqual(await db`select body from transcript_turns where direction = 'outbound'`, [{ body: reply }]);
  assert.equal(result.reply, reply);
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

async function openSharedFixture(t, place) {
  const { loadVkAdminPlaywright } = await import('./qa/vk-admin-playwright.mjs');
  const { chromium } = loadVkAdminPlaywright();
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const origin = new URL('http://vacation.test');
  const vacationPath = '/shared/fixture-vacation/';
  const sharedApiPath = `/api${vacationPath}`;
  const assetPaths = new Map([
    [vacationPath, ['../shared-app.html', 'text/html']],
    ['/assets/index-BKun7ofk.js', ['../public/assets/index-BKun7ofk.js', 'text/javascript']],
    ['/assets/index-CbEHlMj6.css', ['../public/assets/index-CbEHlMj6.css', 'text/css']],
  ]);
  const assets = new Map(await Promise.all([...assetPaths].map(async ([pathname, [file, contentType]]) => [
    pathname, { body: await readFile(new URL(file, import.meta.url)), contentType },
  ])));
  const payload = {
    trip: { id: 1, title: 'Harbor Holiday', start_date: '2027-05-01', end_date: '2027-05-01', currency: 'USD' },
    days: [{ id: 101, trip_id: 1, day_number: 1, date: '2027-05-01', title: '', notes: '' }],
    assignments: { 101: [{ id: 301, day_id: 101, order_index: 0, place, notes: '' }] },
    categories: [place.category], places: [place], permissions: { share_map: true },
    budget: [], media: [], reservations: [], accommodations: [], packing: [], collab: [], dayNotes: {},
    thingOverrides: { [`place:${place.id}`]: { timeline: true, summary: place.description }, __keepsakePrintSettings: { maps: { 1: true } } },
  };
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin.origin) return route.abort();
    const pathname = url.pathname === `${vacationPath}journey` ? vacationPath : url.pathname;
    if (assets.has(pathname)) return route.fulfill(assets.get(pathname));
    if (pathname === sharedApiPath || `${pathname}/` === sharedApiPath) return route.fulfill({ json: payload });
    if (pathname.startsWith('/api/')) return route.fulfill({ json: { ok: true } });
    return route.fulfill({ status: 404, body: '' });
  });
  return { page: await context.newPage(), vacation: new URL(vacationPath, origin) };
}

test('both keepsake layouts omit the map page for a day without mapped stops', async (t) => {
  const category = { id: 3, name: 'Attraction' };
  const place = { id: 201, trip_id: 1, name: 'Harbor Museum', category_id: category.id, category, lat: null, lng: null };
  const { page, vacation } = await openSharedFixture(t, place);
  const emptyMapPages = {};
  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
    await page.setViewportSize(viewport);
    for (const [style, report] of [[1, 'keepsake'], [2, 'keepsake-style-2']]) {
      const url = new URL('journey', vacation);
      url.search = new URLSearchParams({ style, printMode: 'report', pdfReport: report });
      await page.goto(url.href);
      const printout = page.locator('body[data-ae-print="1"]');
      await printout.getByText(place.name, { exact: true }).first().waitFor({ timeout: 10000 });
      const count = await printout.locator('[data-day-map-page]').count();
      if (count) emptyMapPages[`Style ${style} at ${viewport.width}px`] = count;
      assert.doesNotMatch(await printout.innerText(), /Map appears when the day has mapped itinerary stops/i);
    }
  }
  assert.deepEqual(emptyMapPages, {}, 'days without mapped stops must not print empty map pages');
});

test('long event descriptions wrap inside the shared list at 390 pixels', async (t) => {
  const category = { id: 3, name: 'Event' };
  const description = 'Follow the harbor lanterns from the ferry through the market and into the courtyard before sunset.';
  const place = { id: 201, trip_id: 1, name: 'Harbor Lantern Concert', category_id: category.id, category, description };
  const { page, vacation } = await openSharedFixture(t, place);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(vacation.href);
  await page.getByRole('button', { name: 'The Rest', exact: true }).click({ timeout: 10000 });
  const summary = page.getByText(description, { exact: true });
  await summary.waitFor({ timeout: 10000 });
  const geometry = await summary.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const lines = [...range.getClientRects()];
    const box = element.closest('li').getBoundingClientRect();
    return {
      lineCount: new Set(lines.map(({ top }) => top)).size,
      fits: lines.every(({ left, right }) => left >= box.left - 1 && right <= Math.min(box.right, innerWidth) + 1),
    };
  });
  assert.ok(geometry.lineCount > 1, 'the description should occupy multiple visible lines');
  assert.equal(geometry.fits, true, 'description text should stay inside the row and viewport');
});
