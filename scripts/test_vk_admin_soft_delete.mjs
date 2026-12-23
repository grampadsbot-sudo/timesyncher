import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVkAdminHandler } from '../routes/vk-admin.mjs';
import { buildFeedbackArtifact } from '../src/vacation/vk-admin-feedback.mjs';
import { LocalVkAdminStore, saveFeedbackArtifact } from '../src/vacation/vk-admin-review-storage.mjs';
import { SSR_CHECKPOINTS } from './customer_suite/ssr/checkpoints.mjs';
import { startVkAdminLocalServer } from './qa/vk-admin-local-server.mjs';
import { loadVkAdminPlaywright } from './qa/vk-admin-playwright.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const FIXTURE_FILES = [
  path.join(ROOT, 'scripts/fixtures/vk-admin-review/roster-catalog.json'),
  path.join(ROOT, 'scripts/fixtures/vk-admin-review/vacation-fixtures.json'),
];
const fixtureBytesBefore = await Promise.all(FIXTURE_FILES.map((file) => fs.readFile(file)));

const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'vk-admin-soft-delete-'));
const store = new LocalVkAdminStore(workspace);

const tripA = '22222222-0000-4000-8000-000000000001';
const tripB = '22222222-0000-4000-8000-000000000002';
const tripTest = '22222222-0000-4000-8000-000000000003';
const rows = [
  {
    trip_id: tripA,
    title: 'Broken Lisbon Run',
    destination: 'Lisbon, Portugal',
    created_at: '2026-12-03T12:00:00.000Z',
    start_date: '2027-05-01',
    end_date: '2027-05-05',
    status: 'active',
    metadata: {},
    customer_id: 'cust-a',
    customer_email: 'ada.lisbon@gmail.com',
    display_name: 'Ada Novak',
    first_name: 'Ada',
    last_name: 'Novak',
    harness_tag: null,
    share_slug: null,
    qa: null,
    survey: null,
    intake_share: false,
  },
  {
    trip_id: tripB,
    title: 'Keeping Oslo Run',
    destination: 'Oslo, Norway',
    created_at: '2026-12-02T12:00:00.000Z',
    start_date: '2027-06-01',
    end_date: '2027-06-05',
    status: 'active',
    metadata: {},
    customer_id: 'cust-b',
    customer_email: 'omar.oslo@gmail.com',
    display_name: 'Omar Diaz',
    first_name: 'Omar',
    last_name: 'Diaz',
    harness_tag: null,
    share_slug: null,
    qa: null,
    survey: null,
    intake_share: false,
  },
  {
    trip_id: tripTest,
    title: 'Noisy Test Run',
    destination: 'Boise, ID',
    created_at: '2026-12-01T12:00:00.000Z',
    start_date: '2027-07-01',
    end_date: '2027-07-03',
    status: 'active',
    metadata: {},
    customer_id: 'cust-test',
    customer_email: 'noisy@example.com',
    display_name: 'Noisy Tester',
    first_name: 'Noisy',
    last_name: 'Tester',
    harness_tag: null,
    share_slug: null,
    qa: null,
    survey: null,
    intake_share: false,
  },
];
const rowsSnapshotBefore = JSON.stringify(rows);
const queries = [];
const turnsA = [{
  id: 'turn-a-1',
  request_id: 'req-a-1',
  speaker: 'customer',
  direction: 'inbound',
  body: 'Evidence preserved after soft delete',
  payload: {},
  at: '2026-12-03T12:01:00.000Z',
}];

const db = async (parts, id) => {
  const query = parts.join('?');
  queries.push(query.trim());
  if (query.includes('from transcript_turns')) return id === tripA ? turnsA : [];
  if (query.includes('from onboarding_sessions')) return [];
  if (query.includes('from onboarding_clicks')) return [];
  if (query.includes('from trips')) return id ? rows.filter((row) => row.trip_id === id) : rows;
  return [];
};

const reactions = SSR_CHECKPOINTS.map((checkpoint, index) => ({
  checkpoint: checkpoint.id,
  label: checkpoint.label,
  constructs: [...checkpoint.constructs],
  prompt: checkpoint.prompt,
  reply: `Soft-delete feedback reply ${index + 1}`,
}));
await saveFeedbackArtifact(store, tripA, buildFeedbackArtifact({
  story: { story_id: 'soft-delete-test', customer: { name: 'Ada Novak' }, destination: 'Lisbon, Portugal' },
  played: { tripId: tripA },
  reactions,
  ssr: {
    method: 'ssr-maier-2025',
    anchor_set_version: 'test',
    summary_by_construct: {},
    checkpoints: reactions.map((reaction) => ({
      checkpoint: reaction.checkpoint,
      construct: reaction.constructs[0],
      expected_score: 4,
      pmf_by_rating: { 4: 1 },
    })),
  },
}));

const savedEnv = {
  VERCEL_ENV: process.env.VERCEL_ENV,
  VK_ADMIN_LOGIN: process.env.VK_ADMIN_LOGIN,
  VK_ADMIN_SESSION_SECRET: process.env.VK_ADMIN_SESSION_SECRET,
};
const login = randomUUID();
process.env.VK_ADMIN_LOGIN = login;
process.env.VK_ADMIN_SESSION_SECRET = randomUUID();
delete process.env.VERCEL_ENV;

const handler = createVkAdminHandler({ database: () => db, storage: () => store });

async function apiCall(url, { method = 'GET', host = 'localhost', cookie = '', body } = {}) {
  const headers = {};
  let raw = '';
  const res = {
    statusCode: 200,
    setHeader(name, value) { headers[name.toLowerCase()] = value; },
    end(value) { raw = value ? String(value) : ''; },
  };
  const reqHeaders = { host };
  if (cookie) reqHeaders.cookie = cookie;
  if (body !== undefined) reqHeaders['content-type'] = 'application/json';
  await handler({ url, method, headers: reqHeaders, body }, res);
  return { status: res.statusCode, headers, json: raw ? JSON.parse(raw) : null };
}

try {
  const unauthDel = await apiCall(`/api/admin/customers/${tripA}/delete`, { method: 'POST' });
  assert.equal(unauthDel.status, 401);
  assert.equal(unauthDel.json.code, 'admin_required');
  const unauthRes = await apiCall(`/api/admin/customers/${tripA}/restore`, { method: 'POST' });
  assert.equal(unauthRes.status, 401);
  assert.equal(await store.getJson(`deletions/${tripA}.json`), null);

  const auth = await apiCall('/api/admin/session', { method: 'POST', body: { login } });
  assert.equal(auth.status, 200);
  let cookie = String(auth.headers['set-cookie']).split(';')[0];

  assert.equal((await apiCall(`/api/admin/customers/${tripA}/delete`, { method: 'GET', cookie })).status, 405);
  assert.equal((await apiCall(`/api/admin/customers/${tripA}/restore`, { method: 'GET', cookie })).status, 405);
  assert.equal((await apiCall('/api/admin/customers/not-a-real-trip/delete', { method: 'POST', cookie })).status, 404);
  assert.equal(await store.getJson('deletions/not-a-real-trip.json'), null);

  const opened = await apiCall(`/api/admin/customers/${tripA}/open`, { method: 'POST', cookie });
  assert.equal(opened.status, 200);
  cookie = String(opened.headers['set-cookie'] || '').split(';')[0] || cookie;

  const before = (await apiCall('/api/admin/customers', { cookie })).json;
  const beforeAll = (await apiCall('/api/admin/customers?includeTest=1', { cookie })).json;
  assert.ok(before.groups.some((g) => g.tripId === tripA));
  assert.ok(before.groups.some((g) => g.tripId === tripB));
  assert.equal(before.deletedCount, 0);
  const feedbackBefore = (await apiCall('/api/admin/feedback', { cookie })).json;
  assert.ok(feedbackBefore.rows.length > 0);

  const delA = await apiCall(`/api/admin/customers/${tripA}/delete`, { method: 'POST', cookie });
  assert.equal(delA.status, 200);
  assert.equal(delA.json.tripId, tripA);
  assert.equal(delA.json.name, 'Ada Novak');
  assert.match(delA.json.deletedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(delA.json.alreadyDeleted, false);
  assert.equal(delA.json.opened.includes(tripA), false);
  cookie = String(delA.headers['set-cookie'] || '').split(';')[0] || cookie;

  const delAgain = await apiCall(`/api/admin/customers/${tripA}/delete`, { method: 'POST', cookie });
  assert.equal(delAgain.status, 200);
  assert.equal(delAgain.json.deletedAt, delA.json.deletedAt);
  assert.equal(delAgain.json.alreadyDeleted, true);

  const afterDel = (await apiCall('/api/admin/customers', { cookie })).json;
  assert.equal(afterDel.groups.some((g) => g.tripId === tripA), false);
  assert.equal(afterDel.groups.some((g) => g.tripId === tripB), true);
  assert.equal(afterDel.deletedCount, 1);
  assert.equal(afterDel.counts.deleted, 1);
  assert.equal(afterDel.counts.listed, before.counts.listed - 1);

  const feedbackAfterDel = (await apiCall('/api/admin/feedback', { cookie })).json;
  assert.equal(feedbackAfterDel.rows.length, 0);

  const detailAfterDel = (await apiCall(`/api/admin/customers/${tripA}`, { cookie })).json;
  assert.equal(detailAfterDel.vacation.deletedAt, delA.json.deletedAt);
  assert.equal(detailAfterDel.vacation.turns.length, 1);
  assert.equal(detailAfterDel.vacation.turns[0].body, 'Evidence preserved after soft delete');

  const withDeleted = (await apiCall('/api/admin/customers?deleted=1', { cookie })).json;
  const shownDeleted = withDeleted.groups.find((g) => g.tripId === tripA);
  assert.equal(shownDeleted.deletedAt, delA.json.deletedAt);
  assert.equal(withDeleted.deletedCount, 1);

  const delTest = await apiCall(`/api/admin/customers/${tripTest}/delete`, { method: 'POST', cookie });
  assert.equal(delTest.status, 200);
  const afterTestDel = (await apiCall('/api/admin/customers?includeTest=1', { cookie })).json;
  assert.equal(afterTestDel.testCustomerCount, beforeAll.testCustomerCount - 1);
  assert.equal(afterTestDel.hiddenTestCount, beforeAll.hiddenTestCount - 1);
  assert.equal(afterTestDel.deletedCount, 2);
  assert.equal(afterTestDel.groups.some((g) => g.tripId === tripTest), false);

  const resA = await apiCall(`/api/admin/customers/${tripA}/restore`, { method: 'POST', cookie });
  assert.equal(resA.status, 200);
  assert.equal(resA.json.deletedAt, null);
  assert.match(resA.json.restoredAt, /^\d{4}-\d{2}-\d{2}T/);
  const markA = await store.getJson(`deletions/${tripA}.json`);
  assert.equal(markA.deletedAt, null);
  assert.equal(markA.previouslyDeletedAt, delA.json.deletedAt);

  const resTest = await apiCall(`/api/admin/customers/${tripTest}/restore`, { method: 'POST', cookie });
  assert.equal(resTest.status, 200);

  const back = (await apiCall('/api/admin/customers', { cookie })).json;
  assert.equal(back.deletedCount, 0);
  assert.equal(back.testCustomerCount, before.testCustomerCount);
  assert.equal(back.hiddenTestCount, before.hiddenTestCount);
  assert.equal(back.groups.find((g) => g.tripId === tripA).deletedAt, undefined);
  const feedbackRestored = (await apiCall('/api/admin/feedback', { cookie })).json;
  assert.equal(feedbackRestored.rows.length, feedbackBefore.rows.length);

  process.env.VERCEL_ENV = 'production';
  try {
    assert.equal((await apiCall(`/api/admin/customers/${tripA}/delete`, { method: 'POST', host: 'vacaykeepsake.com' })).status, 401);
    const prodDel = await apiCall(`/api/admin/customers/${tripA}/delete`, { method: 'POST', host: 'vacaykeepsake.com', cookie });
    assert.equal(prodDel.status, 200);
    const prodRes = await apiCall(`/api/admin/customers/${tripA}/restore`, { method: 'POST', host: 'vacaykeepsake.com', cookie });
    assert.equal(prodRes.status, 200);
  } finally {
    delete process.env.VERCEL_ENV;
  }

  const server = await startVkAdminLocalServer({
    adminDatabase: () => db,
    adminStore: () => store,
  });
  const { chromium } = loadVkAdminPlaywright();
  const browser = await chromium.launch({ headless: true });
  try {
    for (const width of [390, 1280]) {
      const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 800 } });
      const page = await context.newPage();
      const pageErrors = [];
      page.on('pageerror', (error) => pageErrors.push(String(error)));

      await page.goto(`${server.base}/vacation-app/admin`);
      await page.fill('#adminLoginInput', login);
      await page.click('#adminLogin button[type="submit"]');
      await page.waitForSelector(`[data-trip-group="${tripA}"]`);

      const delBtn = page.locator(`[data-delete-run="${tripA}"]`);
      const delBox = await delBtn.boundingBox();
      assert.ok(delBox && delBox.height >= 44, `delete button >= 44px at ${width}`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `no overflow list ${width}`);

      await delBtn.click();
      await page.waitForSelector('[data-confirm-dialog]');
      assert.equal(await page.locator('[data-confirm-run-name]').textContent(), 'Ada Novak');
      assert.match(await page.locator('[data-confirm-dialog]').innerText(), /Delete Ada Novak\?/);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `no overflow confirm ${width}`);

      await page.keyboard.press('Escape');
      assert.equal(await page.locator('[data-confirm-dialog]').count(), 0);
      assert.equal(await page.locator(`[data-trip-group="${tripA}"]`).count(), 1);

      await delBtn.click();
      await page.locator('[data-confirm-cancel]').click();
      assert.equal(await page.locator('[data-confirm-dialog]').count(), 0);
      assert.equal(await page.locator(`[data-trip-group="${tripA}"]`).count(), 1);

      await delBtn.click();
      await page.locator('[data-confirm-accept]').click();
      await page.waitForSelector(`[data-trip-group="${tripA}"]`, { state: 'detached' });
      assert.equal(await page.locator(`[data-trip-group="${tripB}"]`).count(), 1);
      assert.match(await page.locator('.admin-show-deleted').textContent(), /Show deleted \(1\)/);

      await page.locator('[data-show-deleted]').check();
      const restoreBtn = page.locator(`[data-restore-run="${tripA}"]`);
      await restoreBtn.waitFor();
      assert.equal(await page.locator(`[data-trip-group="${tripA}"]`).getAttribute('data-deleted'), '1');
      assert.match(await page.locator(`[data-trip-group="${tripA}"]`).innerText(), /Deleted/);
      const restoreBox = await restoreBtn.boundingBox();
      assert.ok(restoreBox && restoreBox.height >= 44, `restore button >= 44px at ${width}`);

      await restoreBtn.click();
      await page.waitForSelector('[data-confirm-dialog]');
      assert.equal(await page.locator('[data-confirm-run-name]').textContent(), 'Ada Novak');
      assert.match(await page.locator('[data-confirm-dialog]').innerText(), /Restore Ada Novak\?/);
      await page.locator('[data-confirm-accept]').click();
      await page.waitForSelector(`[data-delete-run="${tripA}"]`);
      assert.equal(await page.locator(`[data-trip-group="${tripA}"]`).getAttribute('data-deleted'), null);

      await page.locator('[data-show-deleted]').uncheck();
      await page.locator(`[data-delete-run="${tripA}"]`).waitFor();
      assert.equal(await page.locator(`[data-trip-group="${tripB}"]`).count(), 1);
      assert.deepEqual(pageErrors, []);
      await context.close();
    }
  } finally {
    await browser.close();
    await server.close();
  }

  assert.equal(JSON.stringify(rows), rowsSnapshotBefore, 'customer rows untouched');
  assert.ok(queries.length > 0 && queries.every((q) => /^\s*select\b/i.test(q)), 'soft delete never writes to customer tables');
  const fixtureBytesAfter = await Promise.all(FIXTURE_FILES.map((file) => fs.readFile(file)));
  for (let i = 0; i < FIXTURE_FILES.length; i += 1) {
    assert.equal(fixtureBytesAfter[i].equals(fixtureBytesBefore[i]), true, `fixture unchanged: ${FIXTURE_FILES[i]}`);
  }
} finally {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await fs.rm(workspace, { recursive: true, force: true });
}

console.log('ok - VK admin soft-delete and restore');
