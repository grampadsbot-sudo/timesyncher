import assert from 'node:assert/strict';
import {
  ANY_TEST_DIFF,
  compareEnvParity,
  formatParityReport,
} from '../lib/shared/env-parity.js';
import versionHandler from '../routes/version.mjs';
import {
  createMemoryHeartbeatStore,
  recordWorkerHeartbeat,
  setWorkerHeartbeatStoreForTests,
} from '../src/vacation/worker-heartbeat.mjs';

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

async function testCompareEnvParity() {
  const testVersion = {
    parityFlags: {
      conversationManager: true,
      tripStateActions: true,
      vkBotMcp: false,
      searchBotPrimary: true,
      stripeTestMode: true,
      liveStripeDisabled: true,
      outboundEmailStubbed: true,
      nonProductionHost: true,
    },
    workers: { timestopper: true },
  };
  const prodVersion = {
    parityFlags: {
      conversationManager: true,
      tripStateActions: true,
      vkBotMcp: false,
      searchBotPrimary: true,
      stripeTestMode: false,
      liveStripeDisabled: false,
      outboundEmailStubbed: false,
      nonProductionHost: false,
    },
    workers: { timestopper: true },
  };

  const flatOk = compareEnvParity(testVersion, prodVersion, {
    stripeTestMode: true,
    liveStripeDisabled: true,
    outboundEmailStubbed: true,
    nonProductionHost: true,
  });
  assert.equal(flatOk.ok, true, flatOk.summary);
  assert.deepEqual(flatOk.mismatches, []);
  assert.match(flatOk.summary, /Parity check passed/);

  const arrayOk = compareEnvParity(testVersion, prodVersion, [
    'stripeTestMode',
    'liveStripeDisabled',
    'outboundEmailStubbed',
    'nonProductionHost',
  ]);
  assert.equal(arrayOk.ok, true);

  const setOk = compareEnvParity(testVersion, prodVersion, new Set([
    'stripeTestMode',
    'liveStripeDisabled',
    'outboundEmailStubbed',
    'nonProductionHost',
  ]));
  assert.equal(setOk.ok, true);

  const structuredPolicy = {
    testOnlyFlags: {
      stripeTestMode: true,
      liveStripeDisabled: true,
      outboundEmailStubbed: true,
      nonProductionHost: ANY_TEST_DIFF,
    },
    requiredValues: {
      vkBotMcp: false,
    },
    requiredFlags: ['conversationManager', 'tripStateActions'],
    requiredWorkers: ['timestopper'],
    flagLabels: { tripStateActions: 'Trip state actions', stripeTestMode: 'Stripe test mode' },
    workerLabels: { timestopper: 'TimeStopper worker' },
    testLabel: 'VK Staging',
    prodLabel: 'VK Production',
  };
  const policyOk = compareEnvParity(testVersion, prodVersion, structuredPolicy);
  assert.equal(policyOk.ok, true, policyOk.summary);
  assert.match(policyOk.summary, /VK Staging matches VK Production/);
  assert.match(policyOk.summary, /1 worker healthy/);

  const flagDrift = compareEnvParity(
    { ...testVersion, parityFlags: { ...testVersion.parityFlags, tripStateActions: false } },
    prodVersion,
    structuredPolicy,
  );
  assert.equal(flagDrift.ok, false);
  assert.equal(flagDrift.mismatches.length, 1);
  assert.equal(flagDrift.mismatches[0].kind, 'flag_mismatch');
  assert.match(flagDrift.summary, /Trip state actions \(tripStateActions\)/);

  const requiredBothBad = compareEnvParity(
    { ...testVersion, parityFlags: { ...testVersion.parityFlags, vkBotMcp: true } },
    { ...prodVersion, parityFlags: { ...prodVersion.parityFlags, vkBotMcp: true } },
    structuredPolicy,
  );
  assert.equal(requiredBothBad.ok, false);
  assert.equal(requiredBothBad.mismatches[0].kind, 'required_value');

  const safetyBad = compareEnvParity(
    { ...testVersion, parityFlags: { ...testVersion.parityFlags, stripeTestMode: false } },
    prodVersion,
    structuredPolicy,
  );
  assert.equal(safetyBad.ok, false);
  assert.equal(safetyBad.mismatches[0].kind, 'test_safety');
  assert.match(safetyBad.summary, /Stripe test mode \(stripeTestMode\)/);

  const missingPayload = compareEnvParity({}, prodVersion, structuredPolicy);
  assert.equal(missingPayload.ok, false);
  assert.equal(missingPayload.mismatches[0].kind, 'missing_payload');

  const missingSafety = compareEnvParity(
    {
      ...testVersion,
      parityFlags: Object.fromEntries(Object.entries(testVersion.parityFlags).filter(([k]) => k !== 'nonProductionHost')),
    },
    prodVersion,
    structuredPolicy,
  );
  assert.equal(missingSafety.ok, false);
  assert.equal(missingSafety.mismatches[0].kind, 'test_safety_missing');

  const workerDown = compareEnvParity(
    { ...testVersion, workers: { timestopper: false } },
    prodVersion,
    structuredPolicy,
  );
  assert.equal(workerDown.ok, false);
  assert.equal(workerDown.mismatches[0].kind, 'worker_unhealthy');
  assert.match(workerDown.summary, /TimeStopper worker \(timestopper\)/);

  const prodWorkerIgnored = compareEnvParity(
    testVersion,
    { ...prodVersion, workers: { timestopper: false } },
    { ...structuredPolicy, requireProdWorkersHealthy: false },
  );
  assert.equal(prodWorkerIgnored.ok, true);
  assert.match(formatParityReport(prodWorkerIgnored, { testLabel: 'Staging', prodLabel: 'Prod' }), /Staging matches Prod/);
}

async function testVersionRoute() {
  const store = createMemoryHeartbeatStore();
  setWorkerHeartbeatStoreForTests(store);
  try {
    await recordWorkerHeartbeat(store, 'timestopper', { now: Date.now(), throttleMs: 0 });
    const commonEnv = {
      VERCEL_GIT_COMMIT_SHA: '1234567890abcdef1234567890abcdef12345678',
      DATABASE_URL: 'postgres://secret-user:secret-pass@db.internal.test/vk',
      TIMESYNCHER_WORKER_TOKEN: 'worker-secret-val',
      RESEND_API_KEY: 'resend-secret-val',
      STRIPE_SECRET_KEY: 'stripe-secret-val',
      TIMESYNCHER_VK_INTAKE_MCP_TOKEN: 'mcp-secret-val',
      TIMESYNCHER_VK_INTAKE_MCP_URL: 'https://mcp.internal.test/mcp',
      VK_SEARCH_WAKE_URL: 'https://wake.internal.test/run',
      OPENROUTER_API_KEY: 'or-secret-val',
      TIMESYNCHER_BASE_PRICE_CENTS: '1900',
      TIMESYNCHER_ORDER_BUMP_PRICE_CENTS: '1000',
      TIMESYNCHER_COLLABORATOR_SINGLE_PRICE_CENTS: '500',
      TIMESYNCHER_MEDIA_PRICE_CENTS: '700',
      TIMESYNCHER_SINGLE_NAME: 'Single',
      TIMESYNCHER_UNLIMITED_NAME: 'Bundle',
      TIMESYNCHER_COLLABORATOR_NAME: 'Collaborator',
      TIMESYNCHER_MEDIA_NAME: 'Media',
      TIMESYNCHER_CHECKOUT_CURRENCY: 'usd',
      VK_CONVERSATION_MANAGER_ENABLED: '1',
      VK_TRIP_STATE_ACTIONS: '1',
      TIMESYNCHER_VK_BOT_MCP: '0',
      VK_SEARCH_BOT_PRIMARY: '1',
      SEARCH_BACKEND: 'grok',
      TIMESYNCHER_STYLE2_INCLUDE_MAPS: '1',
      TIMESYNCHER_DOSSIER_TEST_IMPLS: undefined,
      VK_ADMIN_FIXTURE_ROSTER: undefined,
    };

    const pollRes = mockRes();
    await withEnv(commonEnv, () => versionHandler({ method: 'GET', url: '/api/version?poll=1', headers: {} }, pollRes));
    assert.equal(pollRes.statusCode, 200);
    const pollBody = JSON.parse(pollRes.body);
    assert.deepEqual(Object.keys(pollBody).sort(), ['ok', 'sha']);

    const stagingEnv = {
      ...commonEnv,
      VERCEL_ENV: 'preview',
      STRIPE_MODE: 'test',
      ALLOW_LIVE_STRIPE: undefined,
      TIMESYNCHER_HARNESS_STUB_OUTBOUND: '1',
      TIMESYNCHER_SITE_BASE_URL: 'https://vacation-staging.timesyncher.com',
    };
    const stagingRes = mockRes();
    await withEnv(stagingEnv, () => versionHandler({
      method: 'GET',
      url: '/api/version',
      headers: { host: 'vacation-staging.timesyncher.com' },
    }, stagingRes));
    assert.equal(stagingRes.statusCode, 200);
    assert.equal(stagingRes.headers['cache-control'], 'no-store');
    const stagingBody = JSON.parse(stagingRes.body);
    assert.equal(stagingBody.ok, true);
    assert.equal(stagingBody.checkout.ok, true);
    assert.deepEqual(stagingBody.workers, { timestopper: true });
    assert.deepEqual(stagingBody.testSafety, {
      stripeTestMode: true,
      liveStripeDisabled: true,
      outboundEmailStubbed: true,
      nonProductionHost: true,
    });
    for (const [k, v] of Object.entries(stagingBody.parityFlags)) {
      assert.equal(typeof v, 'boolean', `parityFlags.${k} must be boolean`);
    }
    for (const [k, v] of Object.entries(stagingBody.workers)) {
      assert.equal(typeof v, 'boolean', `workers.${k} must be boolean`);
    }
    for (const [k, v] of Object.entries(stagingBody.testSafety)) {
      assert.equal(typeof v, 'boolean', `testSafety.${k} must be boolean`);
    }
    const serialized = JSON.stringify(stagingBody);
    assert.equal(/https?:\/\/|postgres:\/\//i.test(serialized), false);
    for (const secret of [
      'secret-user',
      'secret-pass',
      'worker-secret-val',
      'resend-secret-val',
      'stripe-secret-val',
      'mcp-secret-val',
      'mcp.internal.test',
      'wake.internal.test',
      'or-secret-val',
    ]) {
      assert.equal(serialized.includes(secret), false, `/api/version leaked ${secret}`);
    }

    const prodEnv = {
      ...commonEnv,
      VERCEL_ENV: 'production',
      STRIPE_MODE: 'live',
      ALLOW_LIVE_STRIPE: 'true',
      TIMESYNCHER_HARNESS_STUB_OUTBOUND: undefined,
      TIMESYNCHER_SITE_BASE_URL: 'https://www.timesyncher.com',
    };
    const prodRes = mockRes();
    await withEnv(prodEnv, () => versionHandler({
      method: 'GET',
      url: '/api/version',
      headers: { host: 'vacation.timesyncher.com' },
    }, prodRes));
    const prodBody = JSON.parse(prodRes.body);
    assert.deepEqual(prodBody.testSafety, {
      stripeTestMode: false,
      liveStripeDisabled: false,
      outboundEmailStubbed: false,
      nonProductionHost: false,
    });

    const vkPolicy = {
      testOnlyFlags: {
        stripeTestMode: true,
        liveStripeDisabled: true,
        outboundEmailStubbed: true,
        nonProductionHost: true,
      },
      requiredValues: {
        dossierTestImpls: false,
        adminFixtureRoster: false,
      },
      requiredWorkers: ['timestopper'],
    };
    const parityOk = compareEnvParity(stagingBody, prodBody, vkPolicy);
    assert.equal(parityOk.ok, true, parityOk.summary);

    const driftedRes = mockRes();
    await withEnv({ ...stagingEnv, VK_TRIP_STATE_ACTIONS: '0' }, () => versionHandler({
      method: 'GET',
      url: '/api/version',
      headers: { host: 'vacation-staging.timesyncher.com' },
    }, driftedRes));
    const driftedParity = compareEnvParity(JSON.parse(driftedRes.body), prodBody, vkPolicy);
    assert.equal(driftedParity.ok, false);
    assert.ok(driftedParity.mismatches.some((m) => m.key === 'tripStateActions'));
  } finally {
    setWorkerHeartbeatStoreForTests(null);
  }
}

await testCompareEnvParity();
await testVersionRoute();
process.stdout.write('env parity and version route tests passed\n');
