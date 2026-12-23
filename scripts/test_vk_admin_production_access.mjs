import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createVkAdminHandler } from '../routes/vk-admin.mjs';
import { buildVkAdminSharedTrip } from '../src/vacation/vk-admin-fixtures.mjs';
import { LocalVkAdminStore } from '../src/vacation/vk-admin-review-storage.mjs';

const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'vk-admin-prod-access-'));
const store = new LocalVkAdminStore(workspace);
const tripId = '11111111-2222-4333-8444-555555555555';
const rows = [{
  trip_id: tripId,
  title: 'Kyoto autumn escape',
  destination: 'Kyoto, Japan',
  created_at: '2026-12-01T12:00:00.000Z',
  start_date: '2027-04-10',
  end_date: '2027-04-15',
  status: 'active',
  metadata: {},
  customer_id: 'cust-prod-1',
  customer_email: 'owner.prod@gmail.com',
  display_name: 'Elena Park',
  first_name: 'Elena',
  last_name: 'Park',
  harness_tag: null,
  share_slug: null,
  qa: null,
  survey: null,
  intake_share: false,
}];

const db = async (parts, id) => {
  const query = parts.join('?');
  if (query.includes('from transcript_turns')) return [];
  if (query.includes('from onboarding_sessions')) return [];
  if (query.includes('from onboarding_clicks')) return [];
  if (query.includes('from trips')) return id ? rows.filter((row) => row.trip_id === id) : rows;
  return [];
};

const handler = createVkAdminHandler({ database: () => db, storage: () => store });

async function call(url, { method = 'GET', host = 'vacaykeepsake.com', proto = 'https', cookie = '', body } = {}) {
  const headers = {};
  let raw = '';
  const res = {
    statusCode: 200,
    setHeader(name, value) { headers[name.toLowerCase()] = value; },
    end(value) { raw = value ? String(value) : ''; },
  };
  const reqHeaders = { host, 'x-forwarded-proto': proto };
  if (cookie) reqHeaders.cookie = cookie;
  if (body !== undefined) reqHeaders['content-type'] = 'application/json';
  await handler({ url, method, headers: reqHeaders, body }, res);
  const contentType = String(headers['content-type'] || '');
  return {
    status: res.statusCode,
    headers,
    text: raw,
    json: contentType.includes('application/json') && raw ? JSON.parse(raw) : null,
  };
}

const savedEnv = {
  VERCEL_ENV: process.env.VERCEL_ENV,
  VK_ADMIN_LOGIN: process.env.VK_ADMIN_LOGIN,
  VK_ADMIN_SESSION_SECRET: process.env.VK_ADMIN_SESSION_SECRET,
};

const login = randomUUID();
const secret = randomUUID();
process.env.VERCEL_ENV = 'production';
process.env.VK_ADMIN_LOGIN = login;
process.env.VK_ADMIN_SESSION_SECRET = secret;

try {
  const hosts = [
    'vacaykeepsake.com',
    'www.vacaykeepsake.com',
    'timesyncher.com',
    'vacation-staging.timesyncher.com',
    'timesyncher-preview.vercel.app',
  ];

  for (const host of hosts) {
    const page = await call('/vacation-app/admin', { host });
    assert.equal(page.status, 200, `admin page on ${host}`);
    assert.equal(page.headers['cache-control'], 'no-store');
    assert.equal(page.headers['x-robots-tag'], 'noindex');

    for (const [method, endpoint] of [
      ['GET', '/api/admin/session'],
      ['GET', '/api/admin/customers'],
      ['GET', `/api/admin/customers/${tripId}`],
      ['POST', `/api/admin/customers/${tripId}/open`],
      ['POST', `/api/admin/customers/${tripId}/delete`],
      ['POST', `/api/admin/customers/${tripId}/restore`],
      ['GET', '/api/admin/feedback'],
      ['POST', '/api/admin/clear-all'],
    ]) {
      const denied = await call(endpoint, { method, host });
      assert.equal(denied.status, 401, `${method} ${endpoint} signed out on ${host}`);
      assert.equal(denied.json.code, 'admin_required');
      assert.equal(denied.headers['cache-control'], 'no-store');
    }

    const forged = await call('/api/admin/customers', { host, cookie: 'vk_admin=forged.signature' });
    assert.equal(forged.status, 401, `forged cookie on ${host}`);
    assert.equal(forged.json.code, 'admin_required');

    const badLogin = await call('/api/admin/session', { method: 'POST', host, body: { login: 'wrong-login' } });
    assert.equal(badLogin.status, 401, `wrong login on ${host}`);
    assert.equal(badLogin.json.code, 'admin_required');
    assert.equal(badLogin.headers['set-cookie'], undefined);

    const signedIn = await call('/api/admin/session', { method: 'POST', host, proto: 'https', body: { login } });
    assert.equal(signedIn.status, 200, `sign-in on ${host}`);
    assert.equal(signedIn.headers['cache-control'], 'no-store');
    const setCookie = String(signedIn.headers['set-cookie'] || '');
    assert.match(setCookie, /^vk_admin=[^;]+\.[^;]+; HttpOnly; Path=\/; SameSite=Lax; Max-Age=\d+; Secure$/);
    const cookie = setCookie.split(';')[0];

    const session = await call('/api/admin/session', { host, cookie });
    assert.equal(session.status, 200, `GET session on ${host}`);
    assert.equal(session.json.role, 'admin');

    const list = await call('/api/admin/customers', { host, cookie });
    assert.equal(list.status, 200, `GET customers on ${host}`);
    assert.equal(list.headers['cache-control'], 'no-store');
    assert.deepEqual(list.json.groups.map((group) => group.tripId), [tripId]);

    const detail = await call(`/api/admin/customers/${tripId}`, { host, cookie });
    assert.equal(detail.status, 200, `GET customer detail on ${host}`);
    assert.equal(detail.json.vacation.tripId, tripId);
  }

  assert.equal(
    buildVkAdminSharedTrip('vk-admin-share-orlando-001', { headers: { host: 'vacaykeepsake.com' } }),
    null,
    'fixture shared trips stay blocked on production host',
  );

  for (const missingKey of ['VK_ADMIN_LOGIN', 'VK_ADMIN_SESSION_SECRET']) {
    const prev = process.env[missingKey];
    process.env[missingKey] = '';
    try {
      const signIn = await call('/api/admin/session', {
        method: 'POST',
        host: 'vacaykeepsake.com',
        body: { login },
      });
      assert.equal(signIn.status, 503, `${missingKey} empty refuses sign-in`);
      assert.equal(signIn.json.code, 'admin_not_configured');
      assert.equal(signIn.headers['cache-control'], 'no-store');
      assert.equal(signIn.headers['set-cookie'], undefined);

      const list = await call('/api/admin/customers', { host: 'vacaykeepsake.com' });
      assert.equal(list.status, 503, `${missingKey} empty refuses customers`);
      assert.equal(list.json.code, 'admin_not_configured');
      assert.equal(list.headers['cache-control'], 'no-store');
    } finally {
      process.env[missingKey] = prev;
    }
  }
} finally {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await fs.rm(workspace, { recursive: true, force: true });
}

console.log('ok - VK production admin access');
