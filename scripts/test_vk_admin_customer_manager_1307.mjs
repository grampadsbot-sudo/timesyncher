#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startVkAdminLocalServer } from './qa/vk-admin-local-server.mjs';
import { loadVkAdminPlaywright } from './qa/vk-admin-playwright.mjs';
import {
  LocalVkAdminStore,
  saveCustomerConversationManagerArtifact,
} from '../src/vacation/vk-admin-review-storage.mjs';
import { tripStateCapabilities } from '../src/vacation/trip-state-action-registry.mjs';
import { createAdminArtifactWriter } from './harness/admin-review-artifacts.mjs';
import {
  customerAskFromEnv,
  personaSeed,
  saveCustomerManagerSnapshot,
  speakCustomer,
} from './harness/customer-live.mjs';
import { loadRoster, waveStories } from './harness/roster.mjs';

const testTripId = randomUUID();
const realTripId = randomUUID();
const harnessUploadTripId = randomUUID();
const testCustomerId = randomUUID();
const realCustomerId = randomUUID();
const turn1Id = randomUUID();
const turn2Id = randomUUID();
const turn3Id = randomUUID();
const realTurnId = randomUUID();
const capabilities = tripStateCapabilities({ env: {} });

function makeRevisionRow({ tripId, turnNumber, revision, destination, title, itemTitle }) {
  const state = {
    version: '1.0',
    trip_id: tripId,
    updated_turn: turnNumber,
    revision,
    phase: 'shipped',
    scope: { mode: 'full', omitted: {} },
    capabilities,
    saved: {
      site_revision: `site-${revision}`,
      read: 'current',
      trip: { title, destination, start: '2027-04-05', end: '2027-04-09', via: 'intake', turn: 1 },
      days: {
        d1: {
          date: '2027-04-05',
          assigned: [{
            id: `a-${revision}`, item: `it-${revision}`, type: 'park', role: 'visit',
            time: { value: '09:30', precision: 'proposed' }, proposed_by: 'system', via: 'chat_action', turn: turnNumber,
          }],
          via: 'intake',
          turn: 1,
        },
      },
      items: { [`it-${revision}`]: { title: itemTitle, type: 'park', basis: 'named', proposed_by: 'system', via: 'customer_named', turn: turnNumber } },
      unassigned: [], lodging: {}, flights: {}, ground: {}, travelers: {}, collaborators: {}, invites: {},
    },
    disclosed: {}, candidates: {},
    research: { key: null, state: 'waiting', turn: 1, areas: [], gaps: [] },
    proposals: {}, open_asks: [], answered: [], said: [], last_actions: [], tool_status: [], next_steps: [],
    updates: [{ section: 'saved', source: 'site_read', turn: turnNumber }],
  };
  const state_json = JSON.stringify(state);
  return {
    trip_id: tripId, revision, request_id: `req-${tripId}-${turnNumber}`, turn: turnNumber, phase: 'shipped',
    schema_version: '1.0', digest: createHash('sha256').update(state_json).digest('hex'), state_json, shipped_reply_id: randomUUID(),
  };
}

const cmTurn1 = {
  version: '1.0', turn: 1, mode: 'planning', mode_reason: 'default_planning',
  active_focus: { id: 'lodging', label: 'Hotel or resort', reason: 'next unsatisfied goal' },
  goals: [
    { id: 'setup', label: 'Trip basics', status: 'satisfied', evidence: 'Destination and dates confirmed' },
    { id: 'lodging', label: 'Hotel or resort', status: 'in_progress', evidence: 'Discussing family resort' },
    { id: 'dining', label: 'Family dining', status: 'not_started', evidence: 'Not discussed yet' },
  ],
  goal_summary: { total: 3, satisfied: 1, in_progress: 1, not_started: 1, blocked: 0 },
  disclosed_facts: ['Orlando, FL', 'April 5-9, 2027'],
  still_private_facts: ['kids ages 6 and 9', 'husband Mateo'],
  unconfirmed_names: [],
  complaint_retry_cap: 2, open_complaints: [], unresolved_gripes: [],
  sentiment: {
    current: 'positive', frustration_score: 1, trend: 'steady',
    log: [{ turn: 1, sentiment: 'positive', frustration_score: 1, reason: 'Starting vacation planning' }],
  },
  jargon_stripped: true,
};

const cmTurn3 = {
  version: '1.0', turn: 3, mode: 'mid_trip_change', mode_reason: 'explicit',
  active_focus: { id: 'dining', label: 'Family dining', reason: 'swapping dinner night' },
  goals: [
    { id: 'setup', label: 'Trip basics', status: 'satisfied', evidence: 'Orlando confirmed' },
    { id: 'lodging', label: 'Hotel or resort', status: 'satisfied', evidence: 'Resort placed on Day 1' },
    { id: 'dining', label: 'Family dining', status: 'blocked', evidence: 'Dinner swap still pending' },
  ],
  goal_summary: { total: 3, satisfied: 2, in_progress: 0, not_started: 0, blocked: 1 },
  disclosed_facts: ['Orlando, FL', 'April 5-9, 2027', 'Pool break each afternoon'],
  still_private_facts: ['kids ages 6 and 9'],
  unconfirmed_names: ['Unknown Guest'],
  complaint_retry_cap: 2,
  open_complaints: [{ topic: 'Dinner reservation timing', attempts: 1, max_retries: 2, action: 'challenge_once' }],
  unresolved_gripes: [{ topic: 'Repeated hotel question', attempts: 2, max_retries: 2 }],
  sentiment: {
    current: 'mildly_frustrated', frustration_score: 4, trend: 'worsening',
    log: [
      { turn: 1, sentiment: 'positive', frustration_score: 1, reason: 'Starting vacation planning' },
      { turn: 3, sentiment: 'mildly_frustrated', frustration_score: 4, reason: '1 open concern; 1 capped gripe' },
    ],
  },
  jargon_stripped: true,
};

const tripRows = [
  {
    trip_id: testTripId, customer_id: testCustomerId, title: 'Orlando Family Plan', destination: 'Orlando, FL',
    customer_email: 'harness+1307+vk-001-lopez@harness.invalid', display_name: 'Sofia Lopez',
    harness_tag: 'harness:1307:lopez', created_at: '2026-11-30T18:00:00Z',
  },
  {
    trip_id: realTripId, customer_id: realCustomerId, title: 'Real Customer Holiday', destination: 'Seattle, WA',
    customer_email: 'real-customer@gmail.com', display_name: 'Real Customer',
    harness_tag: null, created_at: '2026-11-30T17:00:00Z',
  },
  {
    trip_id: harnessUploadTripId, customer_id: testCustomerId, title: 'Harness Upload Check', destination: 'Austin, TX',
    customer_email: 'harness+1307+upload@harness.invalid', display_name: 'Upload Check',
    harness_tag: 'harness:1307:upload', created_at: '2026-11-30T16:00:00Z',
  },
];

const testRevisions = [
  makeRevisionRow({ tripId: testTripId, turnNumber: 1, revision: 1, destination: 'Orlando, FL', title: 'Orlando Turn 1', itemTitle: 'Magic Kingdom' }),
  makeRevisionRow({ tripId: testTripId, turnNumber: 3, revision: 2, destination: 'Orlando, FL', title: 'Orlando Turn 3', itemTitle: 'Epcot Dinner' }),
];
const realRevisions = [
  makeRevisionRow({ tripId: realTripId, turnNumber: 1, revision: 1, destination: 'Seattle, WA', title: 'Seattle Day 1', itemTitle: 'Pike Place' }),
];

const db = async (strings, ...values) => {
  const sql = strings.join('?');
  if (sql.includes('from trips t left join customers c') && sql.includes('where t.id =')) {
    const match = tripRows.find((row) => row.trip_id === values[0]);
    return match ? [match] : [];
  }
  if (sql.includes('from trips t left join customers c')) return tripRows;
  if (sql.includes('from vacation_trip_state_revisions')) {
    if (values[0] === testTripId) return testRevisions;
    if (values[0] === realTripId) return realRevisions;
    return [];
  }
  if (sql.includes('from transcript_turns')) {
    if (values[0] === testTripId) {
      return [
        { id: turn1Id, direction: 'inbound', speaker: 'customer', body: 'Turn 1 line', payload: {}, at: '2026-11-30T18:01:00Z', request_id: `req-${testTripId}-1` },
        { id: turn2Id, direction: 'inbound', speaker: 'customer', body: 'Turn 2 line', payload: {}, at: '2026-11-30T18:02:00Z', request_id: `req-${testTripId}-2` },
        { id: turn3Id, direction: 'inbound', speaker: 'customer', body: 'Turn 3 line', payload: {}, at: '2026-11-30T18:03:00Z', request_id: `req-${testTripId}-3` },
      ];
    }
    if (values[0] === realTripId) {
      return [{ id: realTurnId, direction: 'inbound', speaker: 'customer', body: 'Real turn 1', payload: {}, at: '2026-11-30T17:01:00Z', request_id: `req-${realTripId}-1` }];
    }
    return [];
  }
  return [];
};

const stateDir = await mkdtemp(path.join(os.tmpdir(), 'vk-admin-cm-1307-'));
const store = new LocalVkAdminStore(stateDir);
process.env.VK_ADMIN_LOGIN = randomUUID();
process.env.VK_ADMIN_SESSION_SECRET = randomUUID();
const server = await startVkAdminLocalServer({ adminDatabase: () => db, adminStore: () => store });
const { chromium } = loadVkAdminPlaywright();
const browser = await chromium.launch({ headless: true });

const modelServer = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    const raw = JSON.stringify({
      text: 'Let us stay near the parks and keep afternoons open for pool time.',
      model: 'fixture-stub',
      cost: { amount: 0.001, unit: 'usd' },
      customer_manager: { ...cmTurn1, turn: Number(body.index || 0) + 1 },
    });
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw) });
    res.end(raw);
  });
});
await new Promise((resolve) => modelServer.listen(0, '127.0.0.1', resolve));
const modelUrl = `http://127.0.0.1:${modelServer.address().port}/`;

try {
  const cmUrl = (id) => `${server.base}/api/admin/customers/${id}/artifacts/customer-conversation-manager`;
  assert.equal((await fetch(cmUrl(testTripId))).status, 401);
  assert.equal((await fetch(cmUrl(testTripId), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cmTurn1) })).status, 401);

  const authRes = await fetch(`${server.base}/api/admin/session`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login: process.env.VK_ADMIN_LOGIN }),
  });
  assert.equal(authRes.status, 200);
  const cookie = authRes.headers.getSetCookie()[0].split(';')[0];
  const jsonHeaders = { cookie, 'content-type': 'application/json' };

  await saveCustomerConversationManagerArtifact(store, realTripId, { turn: 1, snapshot: cmTurn1 });
  const realGetRes = await fetch(cmUrl(realTripId), { headers: { cookie } });
  assert.equal(realGetRes.status, 200, 'real customer vacation allows GET for conversation manager snapshots');
  assert.deepEqual((await realGetRes.json()).snapshots.map((row) => row.turn), [1]);
  for (const method of ['POST', 'PUT']) {
    const res = await fetch(cmUrl(realTripId), {
      method,
      headers: jsonHeaders,
      body: JSON.stringify(cmTurn1),
    });
    assert.equal(res.status, 403, `real customer vacation must block ${method}`);
    assert.equal((await res.json()).error, 'captures require a test vacation');
  }
  for (const suffix of ['vacation-summary', 'travel-summary']) {
    const realSummary = await (await fetch(`${server.base}/api/admin/customers/${realTripId}/artifacts/${suffix}`, { headers: { cookie } })).json();
    assert.deepEqual(realSummary.customerManagerSnapshots.map((row) => row.turn), [1], `real ${suffix} exposes stored customerManagerSnapshots`);
  }

  assert.equal((await fetch(cmUrl(randomUUID()), { headers: { cookie } })).status, 404);
  assert.equal((await fetch(cmUrl(testTripId), { method: 'DELETE', headers: { cookie } })).status, 405);
  assert.equal((await fetch(cmUrl(testTripId), { method: 'POST', headers: { cookie, 'content-type': 'text/plain' }, body: '{}' })).status, 415);
  assert.equal((await fetch(cmUrl(testTripId), { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ turn: 0 }) })).status, 400);
  assert.equal((await fetch(cmUrl(testTripId), { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ turn: 1, foo: 'bar' }) })).status, 400);

  assert.deepEqual(await (await fetch(cmUrl(testTripId), { headers: { cookie } })).json(), { ok: true, snapshots: [] });
  assert.equal((await fetch(cmUrl(testTripId), { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ turn: 3, snapshot: cmTurn3 }) })).status, 200);
  assert.equal((await fetch(cmUrl(testTripId), { method: 'PUT', headers: jsonHeaders, body: JSON.stringify(cmTurn1) })).status, 200);
  const savedPayload = await (await fetch(cmUrl(testTripId), { headers: { cookie } })).json();
  assert.deepEqual(savedPayload.snapshots.map((row) => row.turn), [1, 3]);

  for (const suffix of ['vacation-summary', 'travel-summary']) {
    const summaryRes = await (await fetch(`${server.base}/api/admin/customers/${testTripId}/artifacts/${suffix}`, { headers: { cookie } })).json();
    assert.deepEqual(summaryRes.customerManagerSnapshots.map((row) => row.turn), [1, 3]);
  }

  {
    const desktop = await browser.newPage({ viewport: { width: 1280, height: 840 } });
    await desktop.request.post(`${server.base}/api/admin/session`, { data: { login: process.env.VK_ADMIN_LOGIN } });
    await desktop.goto(`${server.base}/vacation-app/admin`);
    await desktop.getByRole('button', { name: 'Open Real Customer', exact: true }).click();
    await desktop.locator('#tripButton').click();
    await desktop.locator('#vacationDropdown.open').getByRole('option', { name: 'Vacation Summary', exact: true }).click();
    await desktop.locator('[data-revision-trip-title]').waitFor();
    assert.equal(await desktop.locator('[data-customer-manager-panel]').count(), 1);
    assert.equal(await desktop.locator('[data-travel-panel-toggle]').count(), 1);

    await desktop.locator('#tripButton').click();
    await desktop.locator('#vacationDropdown.open').getByRole('option', { name: 'All Customers', exact: true }).click();
    await desktop.getByRole('button', { name: 'Open Sofia Lopez', exact: true }).click();
    await desktop.locator('#tripButton').click();
    await desktop.locator('#vacationDropdown.open').getByRole('option', { name: 'Vacation Summary', exact: true }).click();
    await desktop.locator('[data-customer-manager-panel]').waitFor();

    const layout = await desktop.evaluate(() => {
      const appCol = document.querySelector('[data-travel-col="app"]').getBoundingClientRect();
      const cmCol = document.querySelector('[data-travel-col="customer"]').getBoundingClientRect();
      return {
        sideBySide: appCol.right <= cmCol.left && Math.abs(appCol.top - cmCol.top) < 20,
        toggleDisplay: getComputedStyle(document.querySelector('[data-travel-panel-toggle]')).display,
        overflow: document.documentElement.scrollWidth > window.innerWidth,
      };
    });
    assert.equal(layout.sideBySide, true, 'desktop renders side-by-side');
    assert.equal(layout.toggleDisplay, 'none');
    assert.equal(layout.overflow, false);

    assert.equal(await desktop.locator('[data-revision-trip-title]').textContent(), 'Orlando Turn 3');
    assert.equal(await desktop.locator('[data-cm-mode]').textContent(), 'mid_trip_change');
    assert.equal(await desktop.locator('[data-cm-goal-summary]').textContent(), '2/3');
    assert.equal(await desktop.locator('[data-cm-goal="dining"]').getAttribute('data-cm-goal-status'), 'blocked');
    assert.equal(await desktop.locator('[data-cm-retry-cap]').textContent(), 'cap 2');
    assert.equal(await desktop.locator('[data-cm-retry-count]').textContent(), '1/2');
    assert.equal(await desktop.locator('[data-cm-gripe-count]').textContent(), 'capped 2/2');
    assert.equal(await desktop.locator('[data-cm-sentiment-current]').textContent(), 'mildly_frustrated');
    assert.equal(await desktop.locator('[data-cm-sentiment-score]').textContent(), '4 / 10');
    assert.equal(await desktop.locator('[data-cm-sentiment-trend]').textContent(), 'worsening');
    assert.match(await desktop.locator('[data-cm-disclosed]').textContent(), /Pool break each afternoon/);
    assert.match(await desktop.locator('[data-cm-private]').textContent(), /kids ages 6 and 9/);
    assert.match(await desktop.locator('[data-cm-unconfirmed]').textContent(), /Unknown Guest/);

    await desktop.getByRole('button', { name: 'Previous turn' }).click();
    assert.equal(await desktop.locator('[data-travel-no-trip-state]').count(), 1);
    assert.equal(await desktop.locator('[data-customer-manager-empty]').count(), 1);

    await desktop.getByRole('button', { name: 'Previous turn' }).click();
    assert.equal(await desktop.locator('[data-revision-trip-title]').textContent(), 'Orlando Turn 1');
    assert.equal(await desktop.locator('[data-cm-mode]').textContent(), 'planning');
    assert.equal(await desktop.locator('[data-cm-goal-summary]').textContent(), '1/3');
    assert.equal(await desktop.locator('[data-cm-sentiment-current]').textContent(), 'positive');
    assert.equal(await desktop.locator('[data-cm-gripes-empty]').count(), 1);
    await desktop.close();
  }

  {
    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await mobile.request.post(`${server.base}/api/admin/session`, { data: { login: process.env.VK_ADMIN_LOGIN } });
    await mobile.goto(`${server.base}/vacation-app/admin`);
    await mobile.getByRole('button', { name: 'Open Sofia Lopez', exact: true }).click();
    await mobile.locator('#tripButton').click();
    await mobile.locator('#vacationDropdown.open').getByRole('option', { name: 'Vacation Summary', exact: true }).click();
    await mobile.locator('[data-customer-manager-panel]').waitFor();

    const checkMobileGeometry = async () => mobile.locator('.admin-travel').evaluate((view) => {
      const pane = view.closest('.admin-view-panel');
      const geometry = (node) => {
        const bounds = node.getBoundingClientRect();
        if (bounds.width === 0 && bounds.height === 0) return null;
        return bounds.left >= 0 && bounds.right <= innerWidth && node.scrollWidth <= node.clientWidth + 1
          ? null : [node.tagName, bounds.left, bounds.right, node.scrollWidth, node.clientWidth];
      };
      const hasOneLine = (node) => {
        const bounds = node.getBoundingClientRect();
        if (bounds.width === 0 && bounds.height === 0) return true;
        const text = document.createRange();
        text.selectNodeContents(node);
        return text.getClientRects().length === 1;
      };
      const appBox = view.querySelector('[data-travel-col="app"]').getBoundingClientRect();
      const cmBox = view.querySelector('[data-travel-col="customer"]').getBoundingClientRect();
      return {
        stacked: cmBox.top >= appBox.bottom - 1,
        overflow: [pane, view, ...view.querySelectorAll('article, header, h1, h2, dt, dd, p, input, button, details')].map(geometry).filter(Boolean),
        wraps: [...view.querySelectorAll('label, output, dt')].filter((node) => !hasOneLine(node)).map((node) => node.tagName),
      };
    });

    const bothLayout = await checkMobileGeometry();
    assert.equal(bothLayout.stacked, true, 'mobile stacks panels vertically');
    assert.deepEqual(bothLayout.overflow, [], 'mobile 390 px both panels have zero horizontal overflow');
    assert.deepEqual(bothLayout.wraps, [], 'mobile 390 px labels and dt stay on one line');

    await mobile.locator('[data-travel-panel="customer"]').tap();
    assert.equal(await mobile.locator('[data-travel-col="app"]').isVisible(), false);
    assert.equal(await mobile.locator('[data-travel-col="customer"]').isVisible(), true);
    assert.deepEqual((await checkMobileGeometry()).overflow, []);

    await mobile.getByRole('button', { name: 'Previous turn' }).tap();
    await mobile.getByRole('button', { name: 'Previous turn' }).tap();
    assert.equal(await mobile.locator('[data-travel-col="app"]').isVisible(), false);
    assert.equal(await mobile.locator('[data-cm-mode]').textContent(), 'planning');

    await mobile.locator('[data-travel-panel="app"]').tap();
    assert.equal(await mobile.locator('[data-travel-col="app"]').isVisible(), true);
    assert.equal(await mobile.locator('[data-travel-col="customer"]').isVisible(), false);
    assert.equal(await mobile.locator('[data-revision-trip-title]').textContent(), 'Orlando Turn 1');
    assert.deepEqual((await checkMobileGeometry()).overflow, []);
    await mobile.close();
  }

  const staging = 'https://vacation-staging.timesyncher.com';
  const putArtifact = createAdminArtifactWriter({
    origin: staging,
    login: process.env.VK_ADMIN_LOGIN,
    fetchImpl: (url, init) => { return fetch(new URL(url.pathname, server.base), init); },
  });
  const ask = customerAskFromEnv({ HARNESS_CUSTOMER_MODEL_URL: modelUrl }, []);
  const roster = loadRoster(fileURLToPath(new URL('./fixtures/harness/vk-roster.json', import.meta.url)));
  const stories = waveStories(roster, 100);
  const spoken = await speakCustomer({
    persona: personaSeed(stories[0]),
    appReply: 'Welcome! Tell me about your vacation.',
    index: 0,
    transcript: [],
    ask,
    tripId: harnessUploadTripId,
    putArtifact,
  });
  assert.equal(spoken.customerManager?.turn, 1);
  assert.equal(spoken.customer_manager?.mode, 'planning');
  assert.equal(await saveCustomerManagerSnapshot({ putArtifact, tripId: harnessUploadTripId, turn: 2, snapshot: { ...cmTurn3, turn: 2 } }), true);
  const uploadedCm = await (await fetch(cmUrl(harnessUploadTripId), { headers: { cookie } })).json();
  assert.deepEqual(uploadedCm.snapshots.map((row) => row.turn), [1, 2]);
} finally {
  await new Promise((resolve) => modelServer.close(resolve));
  await browser.close();
  await server.close();
  await rm(stateDir, { recursive: true, force: true });
}

console.log('PASS VK admin Customer Conversation Manager artifact guard, side-by-side desktop, and 390 px mobile UI (#1307)');
