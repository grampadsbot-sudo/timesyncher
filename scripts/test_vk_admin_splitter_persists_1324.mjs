#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startVkAdminLocalServer } from './qa/vk-admin-local-server.mjs';
import { loadVkAdminPlaywright } from './qa/vk-admin-playwright.mjs';
import { LocalVkAdminStore, saveCustomerConversationManagerArtifact } from '../src/vacation/vk-admin-review-storage.mjs';
import { tripStateCapabilities } from '../src/vacation/trip-state-action-registry.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const EVIDENCE_DIR = path.join(ROOT, 'evidence/vk-admin-1324-splitter');
const STORAGE_KEY = 'tsWorkspaceSplitPct';
const VIEWPORT_390 = { width: 390, height: 844 };

const mayaTripId = randomUUID();
const devonTripId = randomUUID();
const mayaCustomerId = randomUUID();
const devonCustomerId = randomUUID();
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
      trip: { title, destination, start: '2027-05-10', end: '2027-05-14', via: 'intake', turn: 1 },
      days: {
        d1: {
          date: '2027-05-10',
          assigned: [{
            id: `a-${revision}`,
            item: `it-${revision}`,
            type: 'park',
            role: 'visit',
            time: { value: `0${Math.min(9, 7 + turnNumber)}:30`, precision: 'exact' },
            proposed_by: 'customer',
            via: 'chat_action',
            turn: turnNumber,
          }],
          via: 'intake',
          turn: 1,
        },
      },
      items: {
        [`it-${revision}`]: {
          title: itemTitle,
          type: 'park',
          basis: 'named',
          proposed_by: 'customer',
          via: 'customer_named',
          turn: turnNumber,
        },
      },
      unassigned: [],
      lodging: {},
      flights: {},
      ground: {},
      travelers: {},
      collaborators: {},
      invites: {},
    },
    disclosed: {},
    candidates: {},
    research: { key: null, state: 'waiting', turn: 1, areas: [], gaps: [] },
    proposals: {},
    open_asks: [],
    answered: [],
    said: [],
    last_actions: [],
    tool_status: [],
    next_steps: [{ kind: 'wait', task: `Review turn ${turnNumber}`, refs: [] }],
    updates: [{ section: 'saved', source: 'site_read', turn: turnNumber }],
  };
  const state_json = JSON.stringify(state);
  return {
    trip_id: tripId,
    revision,
    request_id: `req-${tripId}-${turnNumber}`,
    turn: turnNumber,
    phase: 'shipped',
    schema_version: '1.0',
    digest: createHash('sha256').update(state_json).digest('hex'),
    state_json,
    shipped_reply_id: randomUUID(),
  };
}

const mayaTurns = [1, 2, 3, 4].map((num) => ({
  id: randomUUID(),
  request_id: `req-${mayaTripId}-${num}`,
  direction: 'inbound',
  speaker: 'customer',
  body: `Customer message for turn ${num}`,
  payload: {},
  at: `2026-12-01T1${num}:00:00Z`,
}));

const mayaRevisions = [1, 2, 3, 4].map((num) => makeRevisionRow({
  tripId: mayaTripId,
  turnNumber: num,
  revision: num,
  destination: 'Kyoto, Japan',
  title: 'Kyoto Spring Escape',
  itemTitle: `Landmark Stop ${num}`,
}));

const devonTurns = [{
  id: randomUUID(),
  request_id: `req-${devonTripId}-1`,
  direction: 'inbound',
  speaker: 'customer',
  body: 'Devon initial trip request',
  payload: {},
  at: '2026-12-01T09:00:00Z',
}];

const devonRevisions = [makeRevisionRow({
  tripId: devonTripId,
  turnNumber: 1,
  revision: 1,
  destination: 'Lisbon, Portugal',
  title: 'Lisbon Coast Trip',
  itemTitle: 'Tram 28 Ride',
})];

const tripRows = [
  {
    trip_id: mayaTripId,
    customer_id: mayaCustomerId,
    title: 'Kyoto Spring Escape',
    destination: 'Kyoto, Japan',
    customer_email: 'maya-splitter@gmail.com',
    display_name: 'Maya Chen',
    created_at: '2026-12-01T15:00:00Z',
  },
  {
    trip_id: devonTripId,
    customer_id: devonCustomerId,
    title: 'Lisbon Coast Trip',
    destination: 'Lisbon, Portugal',
    customer_email: 'devon-splitter@gmail.com',
    display_name: 'Devon Brooks',
    created_at: '2026-12-01T10:00:00Z',
  },
];

const query = async (strings, ...values) => {
  const sql = strings.join('?');
  if (sql.includes('from trips t left join customers c')) {
    const id = values[0];
    return id ? tripRows.filter((row) => row.trip_id === id) : tripRows;
  }
  if (sql.includes('from trips where customer_id')) {
    return tripRows.filter((row) => row.customer_id === values[0]);
  }
  if (sql.includes('from vacation_trip_state_revisions')) {
    const tripId = values[0];
    const rows = tripId === mayaTripId ? mayaRevisions : tripId === devonTripId ? devonRevisions : [];
    if (sql.includes('request_id =')) return rows.filter((row) => row.request_id === values[1]);
    if (sql.includes('turn =')) return rows.filter((row) => row.turn === values[1]);
    return rows;
  }
  if (sql.includes('from transcript_turns')) {
    const tripId = values[0];
    return tripId === mayaTripId ? mayaTurns : tripId === devonTripId ? devonTurns : [];
  }
  return [];
};

async function readSplitterState(page) {
  return page.evaluate((key) => {
    const workspace = document.getElementById('workspace');
    const splitterRow = document.getElementById('splitterRow');
    const sitePane = document.getElementById('sitePane');
    const wsRect = workspace?.getBoundingClientRect();
    const rowRect = splitterRow?.getBoundingClientRect();
    const siteRect = sitePane?.getBoundingClientRect();
    let stored = null;
    let storageKeys = [];
    try {
      stored = window.localStorage.getItem(key);
      storageKeys = Object.keys(window.localStorage);
    } catch (error) {
      void error;
    }
    return {
      siteVar: workspace?.style.getPropertyValue('--site-height').trim() || '',
      chatVar: workspace?.style.getPropertyValue('--chat-height').trim() || '',
      stored,
      storageKeys,
      wsTop: wsRect ? wsRect.top : null,
      wsHeight: wsRect ? wsRect.height : null,
      rowTop: rowRect ? rowRect.top : null,
      siteHeight: siteRect ? siteRect.height : null,
    };
  }, STORAGE_KEY);
}

async function dragSplitterToFraction(page, fraction) {
  const box = await page.locator('#splitter').boundingBox();
  const ws = await page.locator('#workspace').boundingBox();
  assert.ok(box && ws, 'splitter and workspace must be visible');
  const x = box.x + box.width / 2;
  const startY = box.y + box.height / 2;
  const targetY = ws.y + ws.height * fraction;
  await page.mouse.move(x, startY);
  await page.mouse.down();
  await page.mouse.move(x, targetY, { steps: 10 });
  await page.mouse.up();
}

function assertMatchesSplit(actual, expected, label) {
  assert.equal(actual.siteVar, expected.siteVar, `${label}: --site-height drifted`);
  assert.equal(actual.chatVar, expected.chatVar, `${label}: --chat-height drifted`);
  assert.ok(
    Math.abs(actual.rowTop - expected.rowTop) <= 1.5,
    `${label}: splitterRow.top drifted (${actual.rowTop} vs ${expected.rowTop})`,
  );
  assert.ok(
    Math.abs(actual.siteHeight - expected.siteHeight) <= 1.5,
    `${label}: sitePane.height drifted (${actual.siteHeight} vs ${expected.siteHeight})`,
  );
}

async function selectView(page, name) {
  await page.locator('#tripButton').click();
  await page.locator('#vacationDropdown.open').getByRole('option', { name, exact: true }).click();
}

async function maybeShot(page, filename) {
  if (process.env.VK_WRITE_EVIDENCE_1324 !== '1') return;
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, filename) });
}

const stateDir = await mkdtemp(path.join(os.tmpdir(), 'vk-admin-splitter-1324-'));
const store = new LocalVkAdminStore(stateDir);
await saveCustomerConversationManagerArtifact(store, mayaTripId, {
  snapshots: [1, 2, 3, 4].map((turn) => ({
    version: '1.0',
    turn,
    turnId: mayaTurns[turn - 1].id,
    mode: 'planning',
    mode_reason: 'default_planning',
    goals: [{ id: `g-${turn}`, label: `Goal ${turn}`, status: 'satisfied', evidence: `Turn ${turn}` }],
    disclosed_facts: [`Fact ${turn}`],
    still_private_facts: [],
    unconfirmed_names: [],
    complaint_retry_cap: 2,
    open_complaints: [],
    unresolved_gripes: [],
    sentiment: { current: 'positive', frustration_score: 1, trend: 'steady', log: [] },
  })),
});

process.env.VK_ADMIN_LOGIN = randomUUID();
process.env.VK_ADMIN_SESSION_SECRET = randomUUID();
const server = await startVkAdminLocalServer({ adminDatabase: () => query, adminStore: () => store });
const { chromium } = loadVkAdminPlaywright();
const browser = await chromium.launch({ headless: true });

try {
  const context = await browser.newContext({ viewport: VIEWPORT_390, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error)));

  assert.ok((await page.request.post(`${server.base}/api/admin/session`, {
    data: { login: process.env.VK_ADMIN_LOGIN },
  })).ok());

  await page.goto(`${server.base}/vacation-app/admin`);
  await page.getByRole('button', { name: 'Open Maya Chen', exact: true }).click();
  await page.locator('#tripButton', { hasText: 'Maya Chen' }).waitFor();
  await selectView(page, 'Vacation Summary');
  await page.getByRole('slider', { name: 'Turn' }).waitFor();

  const initial = await readSplitterState(page);
  assert.equal(initial.siteVar, '', 'initial default must not force inline --site-height');
  assert.equal(initial.chatVar, '', 'initial default must not force inline --chat-height');
  assert.equal(initial.stored, null, 'no stored split before first drag');
  await maybeShot(page, '00-default-390.png');

  await dragSplitterToFraction(page, 0.24);
  const dragged = await readSplitterState(page);
  const draggedPct = Number.parseFloat(dragged.siteVar);
  const draggedChatPct = Number.parseFloat(dragged.chatVar);
  assert.ok(Number.isFinite(draggedPct) && draggedPct >= 15 && draggedPct <= 35, `expected dragged pct near 24%, got ${dragged.siteVar}`);
  assert.ok(Math.abs(draggedPct + draggedChatPct - 100) < 0.001, 'site + chat fr must sum to 100');
  assert.ok(initial.rowTop - dragged.rowTop > 100, `splitter must move noticeably up (${initial.rowTop} -> ${dragged.rowTop})`);
  assert.equal(dragged.stored, String(draggedPct), 'dragged pct must be saved under device-local key');
  assert.deepEqual(dragged.storageKeys, [STORAGE_KEY], 'only one device-local storage key must be written');
  await maybeShot(page, '01-dragged-390.png');

  const prev = page.getByRole('button', { name: 'Previous turn' });
  const next = page.getByRole('button', { name: 'Next turn' });
  await prev.tap();
  assert.equal(await page.locator('.admin-travel-scrubber output').textContent(), '3 / 4');
  assertMatchesSplit(await readSplitterState(page), dragged, 'turn change 1 (4 -> 3)');

  await prev.tap();
  assert.equal(await page.locator('.admin-travel-scrubber output').textContent(), '2 / 4');
  assertMatchesSplit(await readSplitterState(page), dragged, 'turn change 2 (3 -> 2)');

  await prev.tap();
  assert.equal(await page.locator('.admin-travel-scrubber output').textContent(), '1 / 4');
  assertMatchesSplit(await readSplitterState(page), dragged, 'turn change 3 (2 -> 1)');

  await next.tap();
  assert.equal(await page.locator('.admin-travel-scrubber output').textContent(), '2 / 4');
  assertMatchesSplit(await readSplitterState(page), dragged, 'turn change 4 (1 -> 2)');
  await maybeShot(page, '02-after-turns-390.png');

  for (const viewName of ['Dialog', 'Turns', 'Feedback & QA', 'Vacation Summary']) {
    await selectView(page, viewName);
    assertMatchesSplit(await readSplitterState(page), dragged, `view switch -> ${viewName}`);
  }

  await page.evaluate(() => { window.__wsBeforeSwitch = document.getElementById('workspace'); });
  await selectView(page, 'All Customers');
  await page.getByRole('button', { name: 'Open Devon Brooks', exact: true }).click();
  await page.locator('#tripButton', { hasText: 'Devon Brooks' }).waitFor();
  const remountedAfterDevon = await page.evaluate(() => document.getElementById('workspace') !== window.__wsBeforeSwitch);
  assert.equal(remountedAfterDevon, true, 'switching customers must remount #workspace via render()');
  assertMatchesSplit(await readSplitterState(page), dragged, 'customer switch to Devon (render remount)');

  await page.evaluate(() => { window.__wsBeforeReturn = document.getElementById('workspace'); });
  await page.locator('#tripButton').click();
  await page.locator('#vacationDropdown.open button[data-open-account]', { hasText: 'Maya Chen' }).click();
  await page.locator('#tripButton', { hasText: 'Maya Chen' }).waitFor();
  const remountedAfterMaya = await page.evaluate(() => document.getElementById('workspace') !== window.__wsBeforeReturn);
  assert.equal(remountedAfterMaya, true, 'switching back to Maya must remount #workspace');
  await selectView(page, 'Vacation Summary');
  await page.getByRole('slider', { name: 'Turn' }).waitFor();
  assertMatchesSplit(await readSplitterState(page), dragged, 'customer switch back to Maya');
  await maybeShot(page, '03-after-customer-switch-390.png');

  await page.reload();
  await page.locator('#tripButton', { hasText: 'Maya Chen' }).waitFor();
  assertMatchesSplit(await readSplitterState(page), dragged, 'after page reload');
  await selectView(page, 'Vacation Summary');
  await page.getByRole('slider', { name: 'Turn' }).waitFor();
  assertMatchesSplit(await readSplitterState(page), dragged, 'after reload + Vacation Summary');
  await maybeShot(page, '04-after-reload-390.png');

  await context.close();

  const noStorageCtx = await browser.newContext({ viewport: VIEWPORT_390, isMobile: true, hasTouch: true });
  await noStorageCtx.addInitScript(() => {
    const blocked = () => { throw new Error('storage blocked'); };
    Storage.prototype.getItem = blocked;
    Storage.prototype.setItem = blocked;
  });
  const noStoragePage = await noStorageCtx.newPage();
  noStoragePage.on('pageerror', (error) => pageErrors.push(String(error)));
  assert.ok((await noStoragePage.request.post(`${server.base}/api/admin/session`, {
    data: { login: process.env.VK_ADMIN_LOGIN },
  })).ok());
  await noStoragePage.goto(`${server.base}/vacation-app/admin`);
  await noStoragePage.getByRole('button', { name: 'Open Maya Chen', exact: true }).click();
  await noStoragePage.locator('#tripButton', { hasText: 'Maya Chen' }).waitFor();
  await dragSplitterToFraction(noStoragePage, 0.72);
  const memDragged = await readSplitterState(noStoragePage);
  assert.ok(Number.parseFloat(memDragged.siteVar) > 60, `expected >60% drag without localStorage, got ${memDragged.siteVar}`);
  await selectView(noStoragePage, 'All Customers');
  await noStoragePage.getByRole('button', { name: 'Open Devon Brooks', exact: true }).click();
  await noStoragePage.locator('#tripButton', { hasText: 'Devon Brooks' }).waitFor();
  assertMatchesSplit(await readSplitterState(noStoragePage), memDragged, 'remount keeps module state when localStorage throws');
  await noStorageCtx.close();

  const edgeCases = [
    ['-25', '0fr', '100fr'],
    ['150', '100fr', '0fr'],
    ['0', '0fr', '100fr'],
    ['not-a-number', '', ''],
    ['', '', ''],
  ];
  for (const [raw, expectedSite, expectedChat] of edgeCases) {
    const edgeCtx = await browser.newContext({ viewport: VIEWPORT_390, isMobile: true, hasTouch: true });
    await edgeCtx.addInitScript(([key, value]) => {
      window.localStorage.setItem(key, value);
    }, [STORAGE_KEY, raw]);
    const edgePage = await edgeCtx.newPage();
    edgePage.on('pageerror', (error) => pageErrors.push(String(error)));
    assert.ok((await edgePage.request.post(`${server.base}/api/admin/session`, {
      data: { login: process.env.VK_ADMIN_LOGIN },
    })).ok());
    await edgePage.goto(`${server.base}/vacation-app/admin`);
    await edgePage.locator('#workspace').waitFor();
    const state = await readSplitterState(edgePage);
    assert.equal(state.siteVar, expectedSite, `edge raw=${JSON.stringify(raw)} --site-height`);
    assert.equal(state.chatVar, expectedChat, `edge raw=${JSON.stringify(raw)} --chat-height`);
    await edgeCtx.close();
  }

  assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join('; ')}`);
} finally {
  await browser.close();
  await server.close();
  await rm(stateDir, { recursive: true, force: true });
}

console.log('PASS VK admin splitter persists across turns, views, customer remounts, and reload at 390px (#1324)');
