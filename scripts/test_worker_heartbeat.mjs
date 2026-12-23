import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import workerJobsHandler from '../routes/worker-jobs.mjs';
import { useVacationDatabase } from '../src/vacation/db.mjs';
import {
  VK_WORKER_HEARTBEAT_PREFIX,
  VK_WORKER_ROLES,
  WORKER_HEARTBEAT_MAX_AGE_MS,
  WORKER_HEARTBEAT_MAX_FUTURE_SKEW_MS,
  WORKER_HEARTBEAT_WRITE_THROTTLE_MS,
  createMemoryHeartbeatStore,
  createPostgresHeartbeatStore,
  getWorkerHeartbeatStore,
  isHeartbeatFresh,
  isWorkerRole,
  parseHeartbeatMs,
  readWorkerHealth,
  recordWorkerHeartbeat,
  resolveWorkerRole,
  setWorkerHeartbeatStoreForTests,
  workerHeartbeatPath,
} from '../src/vacation/worker-heartbeat.mjs';

const BASE_NOW = 1_760_000_000_000;

async function withEnv(overrides, fn) {
  const saved = new Map();
  for (const key of Object.keys(overrides)) {
    saved.set(key, process.env[key]);
    if (overrides[key] === undefined) delete process.env[key];
    else process.env[key] = overrides[key];
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of saved.entries()) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function mockRes() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    setHeader(name, value) {
      this.headers[String(name).toLowerCase()] = value;
    },
    getHeader(name) {
      return this.headers[String(name).toLowerCase()];
    },
    end(payload) {
      this.body = payload ?? '';
    },
  };
}

function mockJsonReq({ method = 'GET', url = '/', headers = {}, body = null } = {}) {
  const stream = Readable.from(body === null ? [] : [Buffer.from(JSON.stringify(body))]);
  stream.method = method;
  stream.url = url;
  stream.headers = headers;
  return stream;
}

async function testWorkerHeartbeat() {
  assert.deepEqual(VK_WORKER_ROLES, ['timestopper']);
  assert.equal(VK_WORKER_HEARTBEAT_PREFIX, 'vk/worker-heartbeats/');
  assert.equal(isWorkerRole('timestopper'), true);
  assert.equal(isWorkerRole('unknown'), false);
  assert.equal(resolveWorkerRole('TimeStopper'), 'timestopper');
  assert.equal(resolveWorkerRole('timestopper-staging-1'), 'timestopper');
  assert.equal(resolveWorkerRole('other'), null);
  assert.equal(resolveWorkerRole('', { fallbackRole: 'timestopper' }), 'timestopper');
  assert.equal(workerHeartbeatPath('timestopper'), 'vk/worker-heartbeats/timestopper.json');
  assert.throws(() => workerHeartbeatPath('nope'), { code: 'invalid_worker_role' });

  const customRoles = ['planner', 'indexer'];
  const customPrefix = 'custom-app/hb/';
  assert.equal(isWorkerRole('planner', customRoles), true);
  assert.equal(workerHeartbeatPath('indexer', { roles: customRoles, prefix: customPrefix }), 'custom-app/hb/indexer.json');

  assert.equal(parseHeartbeatMs({ ts: 1_760_000_000 }), 1_760_000_000_000);
  assert.equal(parseHeartbeatMs({ at: 1_760_000_000 }), 1_760_000_000_000);
  assert.equal(parseHeartbeatMs({ data: { at: new Date(BASE_NOW).toISOString() } }), BASE_NOW);
  assert.equal(parseHeartbeatMs({ at: 'not-a-date' }), null);
  assert.equal(parseHeartbeatMs({ ts: -1 }), null);
  assert.equal(parseHeartbeatMs(null), null);

  assert.equal(isHeartbeatFresh(BASE_NOW - 10_000, { now: BASE_NOW }), true);
  assert.equal(isHeartbeatFresh(BASE_NOW - WORKER_HEARTBEAT_MAX_AGE_MS, { now: BASE_NOW }), true);
  assert.equal(isHeartbeatFresh(BASE_NOW - WORKER_HEARTBEAT_MAX_AGE_MS - 1, { now: BASE_NOW }), false);
  assert.equal(isHeartbeatFresh(BASE_NOW + WORKER_HEARTBEAT_MAX_FUTURE_SKEW_MS, { now: BASE_NOW }), true);
  assert.equal(isHeartbeatFresh(BASE_NOW + WORKER_HEARTBEAT_MAX_FUTURE_SKEW_MS + 1, { now: BASE_NOW }), false);

  let ioCalls = 0;
  const unconfigured = {
    ready: () => false,
    async listJson() { ioCalls += 1; return []; },
    async getJson() { ioCalls += 1; return null; },
    async putJson() { ioCalls += 1; },
  };
  const unconfHealth = await readWorkerHealth(unconfigured, { roles: customRoles, prefix: customPrefix, now: BASE_NOW });
  assert.equal(unconfHealth.allAlive, false);
  assert.deepEqual(unconfHealth.workers, { planner: false, indexer: false });
  assert.equal(ioCalls, 0);
  const unconfWrite = await recordWorkerHeartbeat(unconfigured, 'planner', { roles: customRoles, prefix: customPrefix, now: BASE_NOW });
  assert.equal(unconfWrite.ok, false);
  assert.equal(unconfWrite.skipped, true);
  assert.equal(ioCalls, 0);

  const memStore = createMemoryHeartbeatStore();
  const emptyHealth = await readWorkerHealth(memStore, { roles: customRoles, prefix: customPrefix, now: BASE_NOW });
  assert.equal(emptyHealth.allAlive, false);
  assert.deepEqual(emptyHealth.workers, { planner: false, indexer: false });

  const badRoleWrite = await recordWorkerHeartbeat(memStore, 'bogus', { roles: customRoles, prefix: customPrefix, now: BASE_NOW });
  assert.equal(badRoleWrite.ok, false);
  assert.equal(badRoleWrite.reason, 'invalid_role');

  const write1 = await recordWorkerHeartbeat(memStore, 'planner', { roles: customRoles, prefix: customPrefix, now: BASE_NOW });
  assert.equal(write1.ok, true);
  assert.equal(write1.throttled, false);
  const throttled = await recordWorkerHeartbeat(memStore, 'planner', {
    roles: customRoles,
    prefix: customPrefix,
    now: BASE_NOW + WORKER_HEARTBEAT_WRITE_THROTTLE_MS - 1_000,
  });
  assert.equal(throttled.ok, true);
  assert.equal(throttled.throttled, true);

  const rec = await memStore.getJson('custom-app/hb/planner.json');
  assert.deepEqual(Object.keys(rec.data).sort(), ['at', 'role', 'ts']);
  assert.equal(rec.data.role, 'planner');

  await recordWorkerHeartbeat(memStore, 'indexer', { roles: customRoles, prefix: customPrefix, now: BASE_NOW });
  const alive = await readWorkerHealth(memStore, { roles: customRoles, prefix: customPrefix, now: BASE_NOW + 30_000 });
  assert.equal(alive.allAlive, true);
  assert.deepEqual(alive.workers, { planner: true, indexer: true });

  const stale = await readWorkerHealth(memStore, {
    roles: customRoles,
    prefix: customPrefix,
    now: BASE_NOW + WORKER_HEARTBEAT_MAX_AGE_MS + 10_000,
  });
  assert.equal(stale.allAlive, false);
  assert.deepEqual(stale.workers, { planner: false, indexer: false });

  const coldStore = {
    ready: () => true,
    writes: 0,
    async getJson(pathname) { return memStore.getJson(pathname); },
    async putJson(pathname, value) { this.writes += 1; return memStore.putJson(pathname, value); },
    async listJson(prefix) { return memStore.listJson(prefix); },
  };
  const coldThrottled = await recordWorkerHeartbeat(coldStore, 'planner', {
    roles: customRoles,
    prefix: customPrefix,
    now: BASE_NOW + 10_000,
  });
  assert.equal(coldThrottled.ok, true);
  assert.equal(coldThrottled.throttled, true);
  assert.equal(coldStore.writes, 0);

  const failingStore = {
    ready: () => true,
    async putJson() { throw Object.assign(new Error('db down'), { code: 'ECONNREFUSED' }); },
    async getJson() { return null; },
    async listJson() { throw new Error('list failed'); },
  };
  const failWrite = await recordWorkerHeartbeat(failingStore, 'timestopper', { now: BASE_NOW });
  assert.equal(failWrite.ok, false);
  assert.equal(failWrite.reason, 'ECONNREFUSED');
  const failRead = await readWorkerHealth(failingStore, { now: BASE_NOW });
  assert.equal(failRead.allAlive, false);
  assert.deepEqual(failRead.workers, { timestopper: false });

  const pgRows = new Map();
  const mockDb = async (strings, ...values) => {
    const query = strings.join(' ');
    if (/insert into eula_store_objects/i.test(query)) {
      pgRows.set(values[0], values[1]);
      return [];
    }
    if (/select document\s+from eula_store_objects/i.test(query)) {
      const doc = pgRows.get(values[0]);
      return doc ? [{ document: doc }] : [];
    }
    if (/select key as pathname, document as data/i.test(query)) {
      const prefix = values[1];
      const out = [];
      for (const [key, doc] of pgRows.entries()) {
        if (key.startsWith(prefix) && key.endsWith('.json')) out.push({ pathname: key, data: doc });
      }
      return out;
    }
    return [];
  };
  const pgStore = createPostgresHeartbeatStore({ db: mockDb });
  assert.equal(pgStore.ready(), true);
  await recordWorkerHeartbeat(pgStore, 'timestopper', { now: BASE_NOW });
  const pgHealth = await readWorkerHealth(pgStore, { now: BASE_NOW + 5_000 });
  assert.equal(pgHealth.allAlive, true);
  assert.deepEqual(pgHealth.workers, { timestopper: true });

  const cachedA = getWorkerHeartbeatStore({ db: mockDb });
  const cachedB = getWorkerHeartbeatStore({ db: mockDb });
  assert.equal(cachedA, cachedB);
}

async function testWorkerJobsHeartbeats() {
  const token = 'vk-test-worker-token';
  const authHeaders = { authorization: `Bearer ${token}` };
  const store = createMemoryHeartbeatStore();
  let claimRows = [];
  const fakeDb = async (strings) => {
    const query = strings.join(' ');
    if (/with claimable as/i.test(query)) return claimRows;
    if (/update worker_jobs/i.test(query) && /returning request_id, trip_id/i.test(query)) {
      return [{ request_id: 'req-1', trip_id: 'trip-1' }];
    }
    return [];
  };

  setWorkerHeartbeatStoreForTests(store);
  useVacationDatabase(fakeDb);
  try {
    await withEnv({ TIMESYNCHER_WORKER_TOKEN: token }, async () => {
      const unauthRes = mockRes();
      await workerJobsHandler(mockJsonReq({ method: 'GET', url: '/api/worker-jobs?workerId=TimeStopper' }), unauthRes);
      assert.equal(unauthRes.statusCode, 401);
      assert.equal((await readWorkerHealth(store)).workers.timestopper, false);

      claimRows = [];
      const idleRes = mockRes();
      await workerJobsHandler(
        mockJsonReq({ method: 'GET', url: '/api/worker-jobs?workerId=secret-host-worker-1', headers: authHeaders }),
        idleRes,
      );
      assert.equal(idleRes.statusCode, 200);
      assert.equal((await readWorkerHealth(store)).workers.timestopper, true);
      const saved = await store.getJson(workerHeartbeatPath('timestopper'));
      assert.equal(JSON.stringify(saved).includes('secret-host-worker-1'), false);

      const notModRes = mockRes();
      await workerJobsHandler(
        mockJsonReq({
          method: 'GET',
          url: '/api/worker-jobs?workerId=TimeStopper',
          headers: { ...authHeaders, 'if-none-match': '"worker-jobs-empty"' },
        }),
        notModRes,
      );
      assert.equal(notModRes.statusCode, 304);

      claimRows = [{ id: 'job-1', request_id: 'req-1', trip_id: 'trip-1', attempts: 1 }];
      const claimRes = mockRes();
      await workerJobsHandler(
        mockJsonReq({ method: 'GET', url: '/api/worker-jobs?workerId=TimeStopper', headers: authHeaders }),
        claimRes,
      );
      assert.equal(claimRes.statusCode, 200);
      assert.equal(JSON.parse(claimRes.body).jobs.length, 1);

      const hbBadRes = mockRes();
      await workerJobsHandler(
        mockJsonReq({ method: 'POST', url: '/api/worker-jobs', headers: authHeaders, body: { action: 'heartbeat', role: 'unknown' } }),
        hbBadRes,
      );
      assert.equal(hbBadRes.statusCode, 400);

      const hbGoodRes = mockRes();
      await workerJobsHandler(
        mockJsonReq({ method: 'POST', url: '/api/worker-jobs', headers: authHeaders, body: { action: 'heartbeat', role: 'timestopper' } }),
        hbGoodRes,
      );
      assert.equal(hbGoodRes.statusCode, 200);
      assert.equal(JSON.parse(hbGoodRes.body).heartbeat.ok, true);

      const completeStore = createMemoryHeartbeatStore();
      setWorkerHeartbeatStoreForTests(completeStore);
      const completeOkRes = mockRes();
      await workerJobsHandler(
        mockJsonReq({
          method: 'POST',
          url: '/api/worker-jobs',
          headers: authHeaders,
          body: { jobId: 'job-1', workerId: 'TimeStopper', status: 'completed', result: {} },
        }),
        completeOkRes,
      );
      assert.equal(completeOkRes.statusCode, 200);
      assert.equal(JSON.parse(completeOkRes.body).ok, true);
      assert.equal((await readWorkerHealth(completeStore)).workers.timestopper, true);

      setWorkerHeartbeatStoreForTests({
        ready: () => true,
        async putJson() { throw new Error('heartbeat store down'); },
        async getJson() { return null; },
        async listJson() { return []; },
      });
      const completeRes = mockRes();
      await workerJobsHandler(
        mockJsonReq({
          method: 'POST',
          url: '/api/worker-jobs',
          headers: authHeaders,
          body: { jobId: 'job-1', workerId: 'TimeStopper', status: 'completed', result: {} },
        }),
        completeRes,
      );
      assert.equal(completeRes.statusCode, 200);
      assert.equal(JSON.parse(completeRes.body).ok, true);
    });
  } finally {
    setWorkerHeartbeatStoreForTests(null);
    useVacationDatabase(null);
  }
}

await testWorkerHeartbeat();
await testWorkerJobsHeartbeats();
process.stdout.write('worker heartbeat and worker-jobs tests passed\n');
