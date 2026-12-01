#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import fs from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

import { renderOnboardingWelcome } from '../src/vacation/onboarding-welcome.mjs';
import { initTripSearchProgress } from '../src/vacation/search-progress.mjs';
import { provisionThrowaway } from './harness/live-provision.mjs';
import { loadVkAdminPlaywright } from './qa/vk-admin-playwright.mjs';
import { testPlanEnv } from './fixtures/reply-plan-test-fixtures.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const storeDir = await mkdtemp(path.join(os.tmpdir(), 'vk-1301-gate-'));
const savedEnv = {};
const fixtureEnv = {
  ...testPlanEnv,
  TIMESYNCHER_ONBOARDING_STORE: storeDir,
  TIMESYNCHER_EULA_STORE: '',
  TIMESYNCHER_SITE_BASE_URL: 'https://vacation-staging.timesyncher.com',
  TIMESYNCHER_TRAVEL_BASE_URL: 'https://vacation-staging.timesyncher.com',
  TIMESYNCHER_WEB_ACCESS_TOKEN_SALT: 'test-1301-salt',
  TIMESYNCHER_COLLABORATOR_SINGLE_PRICE_CENTS: '2500',
  TIMESYNCHER_COLLABORATOR_NAME: 'Collaborator seat',
  TIMESYNCHER_EULA_VERSION: '2026-06-terms-advisory-only',
};
for (const key of Object.keys(fixtureEnv).concat(['BLOB_READ_WRITE_TOKEN', 'VERCEL_BLOB_STORE_ID'])) {
  savedEnv[key] = process.env[key];
}
Object.assign(process.env, fixtureEnv);
delete process.env.BLOB_READ_WRITE_TOKEN;
delete process.env.VERCEL_BLOB_STORE_ID;

const { default: routeHandler } = await import('../api/[...route].mjs');
const { ensureOnboardingOpener, useVacationAppDatabase } = await import('../routes/vacation-itinerary.mjs');

const raw = new PGlite({ extensions: { pgcrypto } });
const db = async (parts, ...params) => (await raw.query(parts.reduce((sql, part, index) => (index ? `${sql}$${index}${part}` : part), ''), params)).rows;

function mockRes() {
  return {
    statusCode: 0,
    body: '',
    headers: {},
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    end(payload) { this.body = String(payload ?? ''); },
  };
}

async function callApi(method, url, json = null) {
  const res = mockRes();
  const req = {
    method,
    url,
    headers: { 'user-agent': 'test-1301' },
    socket: { remoteAddress: '127.0.0.1' },
    async *[Symbol.asyncIterator]() {
      if (json) yield Buffer.from(JSON.stringify(json));
    },
  };
  await routeHandler(req, res);
  return { statusCode: res.statusCode, json: JSON.parse(res.body || '{}') };
}

async function startBrowserHarness() {
  const slug = 'intake-1301gate0001';
  const publicFiles = new Map([
    ['/vacation-app-shell.css', path.join(ROOT, 'public/vacation-app-shell.css')],
    ['/brand/vk-wordmark.css', path.join(ROOT, 'public/brand/vk-wordmark.css')],
    ['/vacation-app-request.js', path.join(ROOT, 'public/vacation-app-request.js')],
    ['/vacation-app-ai-import.js', path.join(ROOT, 'public/vacation-app-ai-import.js')],
    ['/chat-composer/chat-composer.js', path.join(ROOT, 'public/chat-composer/chat-composer.js')],
    ['/chat-composer/chat-composer.css', path.join(ROOT, 'public/chat-composer/chat-composer.css')],
    ['/ts-pic-popup-viewer.js', path.join(ROOT, 'public/ts-pic-popup-viewer.js')],
  ]);
  const state = {
    itemCount: 0,
    searchProgress: null,
    turns: [{
      id: 'turn-welcome',
      speaker: 'app',
      direction: 'outbound',
      authorLabel: 'Vacay Keepsake',
      body: renderOnboardingWelcome({ audience: 'owner_no_site', firstName: 'Casey' }),
      payload: { welcomeAudience: 'owner' },
    }],
    postCount: 0,
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = decodeURIComponent(url.pathname);
    const origin = `http://127.0.0.1:${server.address().port}`;
    const send = (status, body, type) => {
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
      res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'content-length': buf.length });
      res.end(buf);
    };
    if (publicFiles.has(pathname)) {
      const type = pathname.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8';
      return send(200, await readFile(publicFiles.get(pathname)), type);
    }
    if (pathname.startsWith('/src/')) {
      return send(200, await readFile(path.join(ROOT, pathname)), 'text/javascript; charset=utf-8');
    }
    if (pathname.endsWith('.svg') || pathname.endsWith('.png') || pathname.endsWith('.ico')) {
      return send(200, '', pathname.endsWith('.svg') ? 'image/svg+xml' : 'image/png');
    }
    if (pathname === '/vacation-app.html') {
      return send(200, await readFile(path.join(ROOT, 'vacation-app.html'), 'utf8'), 'text/html; charset=utf-8');
    }
    if (pathname === `/shared/${slug}/`) {
      return send(200, '<!doctype html><html><body><h1 data-ts-timeline-title="1">Orlando harness</h1></body></html>', 'text/html; charset=utf-8');
    }
    if (pathname === '/api/vacation-itinerary' && req.method === 'GET') {
      const publicUrl = `${origin}/shared/${slug}/`;
      const trip = {
        id: 'trip-1301',
        title: 'Orlando harness',
        destination: 'Orlando',
        startDate: '2027-04-05',
        endDate: '2027-04-09',
        status: 'planning',
        publicUrl,
        shareToken: slug,
        intakeShare: true,
        itineraryItemCount: state.itemCount,
        itemCount: state.itemCount,
        hasItineraryItems: state.itemCount > 0,
        hasItems: state.itemCount > 0,
      };
      if (url.searchParams.get('progressOnly') === '1') {
        return send(200, JSON.stringify({
          ok: true,
          publicUrl,
          trip: {
            id: trip.id,
            publicUrl,
            itineraryItemCount: trip.itineraryItemCount,
            itemCount: trip.itemCount,
            hasItineraryItems: trip.hasItineraryItems,
            hasItems: trip.hasItems,
          },
          searchProgress: state.searchProgress,
        }), 'application/json; charset=utf-8');
      }
      const itinerary = Array.from({ length: state.itemCount }, (_, i) => ({ id: `thing-${i + 1}`, title: `Place ${i + 1}`, category: 'activity' }));
      return send(200, JSON.stringify({
        ok: true,
        session: { token: 'sess-1301', status: 'active', customerName: 'Casey', email: 'casey@example.invalid', currentTripId: trip.id, seat: null },
        eula: { accepted: true, status: 'accepted' },
        trip,
        tripSiteUrl: state.itemCount > 0 ? publicUrl : '',
        publicUrl,
        vacations: [trip],
        turns: state.turns,
        itinerary,
        searchProgress: state.searchProgress,
      }), 'application/json; charset=utf-8');
    }
    if (pathname === '/api/vacation-itinerary' && req.method === 'POST') {
      let bodyText = '';
      for await (const chunk of req) bodyText += chunk;
      const body = JSON.parse(bodyText || '{}');
      state.postCount += 1;
      state.turns.push({ id: `turn-u-${state.postCount}`, speaker: 'customer', direction: 'inbound', authorLabel: 'Casey', body: body.text || '' });
      const buildNow = state.postCount >= 2;
      if (buildNow) state.itemCount = 2;
      const reply = buildNow ? 'Your Orlando itinerary is ready.' : 'Got it, tell me what activities you enjoy.';
      state.turns.push({ id: `turn-a-${state.postCount}`, speaker: 'app', direction: 'outbound', authorLabel: 'Vacay Keepsake', body: reply });
      const publicUrl = `${origin}/shared/${slug}/`;
      const vacation = {
        id: 'trip-1301',
        title: 'Orlando harness',
        destination: 'Orlando',
        startDate: '2027-04-05',
        endDate: '2027-04-09',
        status: 'planning',
        publicUrl,
        shareToken: slug,
        intakeShare: true,
        itineraryItemCount: state.itemCount,
        itemCount: state.itemCount,
        hasItineraryItems: state.itemCount > 0,
        hasItems: state.itemCount > 0,
      };
      const itinerary = Array.from({ length: state.itemCount }, (_, i) => ({ id: `thing-${i + 1}`, title: `Place ${i + 1}`, category: 'activity' }));
      return send(201, JSON.stringify({
        ok: true,
        status: 'replied',
        reply,
        itinerary,
        vacation,
        trip: vacation,
        searchProgress: state.searchProgress,
      }), 'application/json; charset=utf-8');
    }
    return send(404, JSON.stringify({ ok: false, error: 'not found' }), 'application/json; charset=utf-8');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    state,
    close: () => new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}

try {
  for (const name of [
    '001_vacation_mvp',
    '003_trip_things_source',
    '005_vacation_onboarding_welcomes',
    '006_vacation_onboarding_welcomes_session_for_unique',
    '008_eula_store_objects',
    '010_vacation_trip_state_actions',
    '011_vacation_trip_state_revisions',
  ]) {
    await raw.exec(fs.readFileSync(new URL(`../db/migrations/${name}.sql`, import.meta.url), 'utf8'));
  }
  useVacationAppDatabase(db);

  const story = {
    story_id: 'vk-1301',
    reply_backend: 'trip_state',
    destination: 'Orlando',
    dates: { start: '2027-04-05', end: '2027-04-09' },
    customer: { name: 'Casey Synthetic', email_alias: 'casey-1301' },
  };
  const provisioned = await provisionThrowaway(db, story, {
    tag: 'harness:test-1301:vk-1301',
    runId: 'test-1301',
    outDir: storeDir,
    env: fixtureEnv,
  });

  const beforeAccept = await callApi('GET', `/api/vacation-itinerary?app=1&session=${encodeURIComponent(provisioned.token)}`);
  assert.equal(beforeAccept.statusCode, 200, JSON.stringify(beforeAccept.json));
  assert.equal(beforeAccept.json.eula.accepted, false);

  const acceptRes = await callApi('POST', `/api/eula?action=accept&sessionId=${encodeURIComponent(beforeAccept.json.eula.sessionId)}`, {
    acceptedByName: 'Casey Synthetic',
    checkboxConfirmed: true,
  });
  assert.equal(acceptRes.statusCode, 201);

  const zeroLoad = await callApi('GET', `/api/vacation-itinerary?app=1&session=${encodeURIComponent(provisioned.token)}`);
  assert.equal(zeroLoad.statusCode, 200);
  assert.equal(zeroLoad.json.trip.destination, 'Orlando');
  assert.equal(Boolean(zeroLoad.json.trip.publicUrl), true);
  assert.equal(zeroLoad.json.trip.itineraryItemCount, 0);
  assert.equal(zeroLoad.json.trip.itemCount, 0);
  assert.equal(zeroLoad.json.trip.hasItineraryItems, false);
  assert.equal(zeroLoad.json.trip.hasItems, false);
  assert.equal(zeroLoad.json.tripSiteUrl, '');
  assert.equal(zeroLoad.json.searchProgress, null, 'idle zero-item trip must not open search progress pane');
  assert.equal(zeroLoad.json.turns.length, 1);
  assert.equal(zeroLoad.json.turns[0].body, renderOnboardingWelcome({ audience: 'owner_no_site', firstName: 'Casey' }));
  assert.doesNotMatch(zeroLoad.json.turns[0].body, /your vacation already has its own website/i);

  const zeroProgress = await callApi('GET', `/api/vacation-itinerary?app=1&session=${encodeURIComponent(provisioned.token)}&progressOnly=1`);
  assert.equal(zeroProgress.statusCode, 200);
  assert.equal(zeroProgress.json.trip.itineraryItemCount, 0);
  assert.equal(zeroProgress.json.trip.hasItineraryItems, false);
  assert.equal(zeroProgress.json.searchProgress, null);

  await initTripSearchProgress(db, provisioned.tripId, 'job-1301-search');
  const activeSearch = await callApi('GET', `/api/vacation-itinerary?app=1&session=${encodeURIComponent(provisioned.token)}`);
  assert.equal(activeSearch.statusCode, 200);
  assert.equal(activeSearch.json.trip.itineraryItemCount, 0);
  assert.equal(activeSearch.json.tripSiteUrl, '');
  assert.equal(activeSearch.json.searchProgress?.stage, 'searching', 'active search on zero-item trip must stay searching until items exist');
  assert.equal(activeSearch.json.searchProgress?.websiteReady, false);

  await db`
    insert into trip_things (trip_id, category, title, description, source, metadata)
    values
      (${provisioned.tripId}, 'hotel', 'Palmetto Court Inn', 'Boutique stay', 'vk_search', '{}'::jsonb),
      (${provisioned.tripId}, 'restaurant', 'Mango Courtyard', 'Cuban dining', 'vk_search', '{}'::jsonb)
  `;
  const builtLoad = await callApi('GET', `/api/vacation-itinerary?app=1&session=${encodeURIComponent(provisioned.token)}`);
  assert.equal(builtLoad.statusCode, 200);
  assert.equal(builtLoad.json.trip.itineraryItemCount, 2);
  assert.equal(builtLoad.json.trip.itemCount, 2);
  assert.equal(builtLoad.json.trip.hasItineraryItems, true);
  assert.equal(builtLoad.json.trip.hasItems, true);
  assert.equal(builtLoad.json.tripSiteUrl, provisioned.publicUrl);
  assert.equal(builtLoad.json.searchProgress?.stage, 'ready');
  assert.equal(builtLoad.json.searchProgress?.websiteReady, true);

  const builtWelcome = await provisionThrowaway(db, {
    ...story,
    story_id: 'vk-1301-built',
    customer: { name: 'Devon Synthetic', email_alias: 'devon-1301' },
  }, {
    tag: 'harness:test-1301:vk-1301-built',
    runId: 'test-1301-built',
    outDir: storeDir,
    env: fixtureEnv,
  });
  await db`
    insert into trip_things (trip_id, category, title, description, source, metadata)
    values (${builtWelcome.tripId}, 'activity', 'Cypress Gardens', 'Morning walk', 'vk_search', '{}'::jsonb)
  `;
  const [builtSession] = await db`
    select onboarding_sessions.*, customers.first_name, customers.display_name
    from onboarding_sessions
    join customers on customers.id = onboarding_sessions.customer_id
    where onboarding_sessions.token = ${builtWelcome.token}
  `;
  await ensureOnboardingOpener(db, builtSession, {
    id: builtWelcome.tripId,
    title: 'Orlando harness',
    destination: 'Orlando',
    startDate: '2027-04-05',
    endDate: '2027-04-09',
    publicUrl: builtWelcome.publicUrl,
    shareToken: builtWelcome.shareToken,
    itineraryItemCount: 1,
    hasItineraryItems: true,
  });
  const builtTurns = await db`select body from transcript_turns where trip_id = ${builtWelcome.tripId}`;
  assert.equal(builtTurns.length, 1);
  assert.equal(builtTurns[0].body, renderOnboardingWelcome({ audience: 'owner', firstName: 'Devon', tripSiteUrl: builtWelcome.publicUrl }));

  const harness = await startBrowserHarness();
  const browser = await loadVkAdminPlaywright().chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await page.goto(`${harness.origin}/vacation-app.html?session=sess-1301`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#workspace.chat-only');
    const zeroDom = await page.evaluate(() => ({
      chatOnly: document.getElementById('workspace')?.classList.contains('chat-only'),
      sitePaneCount: document.querySelectorAll('.site-pane').length,
      iframeCount: document.querySelectorAll('.site-pane iframe').length,
      splitterCount: document.querySelectorAll('#splitter, #splitterRow').length,
      fullscreenCount: document.querySelectorAll('#fullScreenButton').length,
    }));
    assert.deepEqual(zeroDom, {
      chatOnly: true,
      sitePaneCount: 0,
      iframeCount: 0,
      splitterCount: 0,
      fullscreenCount: 0,
    });

    await page.fill('#messageText', 'We are heading to Orlando in April.');
    await page.click('#sendButton');
    await page.waitForFunction(() => document.querySelectorAll('#messages .bubble').length >= 3);
    const afterTurn1 = await page.evaluate(() => ({
      chatOnly: document.getElementById('workspace')?.classList.contains('chat-only'),
      iframeCount: document.querySelectorAll('.site-pane iframe').length,
    }));
    assert.deepEqual(afterTurn1, { chatOnly: true, iframeCount: 0 });

    harness.state.searchProgress = {
      jobId: 'job-progress-1301',
      seq: 1,
      stage: 'building',
      counts: { Hotels: 1 },
      typeOrder: ['Hotels'],
      websiteReady: false,
      buildingLabel: 'Building itinerary…',
    };
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#searchProgressPane');
    const progressDom = await page.evaluate(() => ({
      chatOnly: document.getElementById('workspace')?.classList.contains('chat-only'),
      progressPaneCount: document.querySelectorAll('#searchProgressPane').length,
      iframeCount: document.querySelectorAll('.site-pane iframe').length,
      splitterCount: document.querySelectorAll('#splitter').length,
    }));
    assert.deepEqual(progressDom, {
      chatOnly: false,
      progressPaneCount: 1,
      iframeCount: 0,
      splitterCount: 1,
    });

    harness.state.searchProgress = null;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#workspace.chat-only');
    await page.fill('#messageText', 'Please add a boutique hotel and Cuban food.');
    await page.click('#sendButton');
    await page.waitForSelector('.site-pane iframe');
    const builtDom = await page.evaluate(() => ({
      chatOnly: document.getElementById('workspace')?.classList.contains('chat-only'),
      iframeCount: document.querySelectorAll('.site-pane iframe').length,
      splitterCount: document.querySelectorAll('#splitter').length,
      fullscreenCount: document.querySelectorAll('#fullScreenButton').length,
    }));
    assert.deepEqual(builtDom, {
      chatOnly: false,
      iframeCount: 1,
      splitterCount: 1,
      fullscreenCount: 1,
    });
    await page.close();
  } finally {
    await browser.close();
    await harness.close();
  }
} finally {
  useVacationAppDatabase(null);
  await raw.close();
  await rm(storeDir, { recursive: true, force: true });
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

console.log('test_early_onboarding_text_only_gate_1301: ok');
