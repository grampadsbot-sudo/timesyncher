#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sql, useVacationDatabase } from '../src/vacation/db.mjs';
import {
  createDatabaseFetch,
  describeDatabaseError,
  formatDatabaseError,
  neonHttpHost,
  normalizeDatabaseUrl,
  preferIpv4Dns,
  sanitizeDatabaseHost,
} from '../src/vacation/db-fetch.mjs';
import { runCustomer } from './harness/customer.mjs';
import { finishMeasuredPlay } from './harness/outcomes.mjs';
import { loadStagingDatabaseUrl, markEnvBlocked } from './host/vk_ship_dry_env.mjs';
import {
  HARNESS_ERROR_TAIL_LINES,
  firstHarnessErrorLine,
  harnessErrorTail,
  preflightStagingDatabase,
  recordHarnessErrorDetails,
} from './host/vk_ship_harness_error.mjs';
import { applyDryRunCard, doorbellReasons, dryRunRecorded } from './host/vk_ship_round_core.mjs';

const SECRET_PASS = 'superSecretDbPass98765';
const SECRET_TOKEN = 'ghp_fixtureSecretToken1234567890';
const DB_URL = `postgresql://neondb_owner:${SECRET_PASS}@ep-demo-pooler.c-3.us-east-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require`;
const NEON_ENDPOINT = 'https://api.c-3.us-east-1.aws.neon.tech/sql';

assert.equal(normalizeDatabaseUrl(`  "${DB_URL}"\n`), DB_URL);
assert.equal(normalizeDatabaseUrl(`'${DB_URL}'`), DB_URL);
assert.equal(sanitizeDatabaseHost(DB_URL), 'ep-demo-pooler.c-3.us-east-1.aws.neon.tech');
assert.equal(neonHttpHost(DB_URL), 'api.c-3.us-east-1.aws.neon.tech');
assert.equal(sanitizeDatabaseHost(NEON_ENDPOINT), 'api.c-3.us-east-1.aws.neon.tech');

const loadedQuoted = await loadStagingDatabaseUrl({
  roots: [],
  env: { DATABASE_URL: `  '${DB_URL}'  ` },
});
assert.equal(loadedQuoted.url, DB_URL);
assert.equal(loadedQuoted.source, 'env');

let dnsOrder = '';
assert.equal(preferIpv4Dns((order) => { dnsOrder = order; }), true);
assert.equal(dnsOrder, 'ipv4first');

const timeoutCause = Object.assign(new Error('Connect Timeout Error'), { code: 'UND_ERR_CONNECT_TIMEOUT' });
const neonFetchErr = new TypeError('fetch failed', { cause: timeoutCause });
const neonDbErr = Object.assign(new Error('Error connecting to database: TypeError: fetch failed'), { sourceError: neonFetchErr });

const described = describeDatabaseError(neonDbErr, { databaseUrl: DB_URL, secrets: [SECRET_TOKEN] });
assert.equal(described.host, 'api.c-3.us-east-1.aws.neon.tech');
assert.equal(described.code, 'UND_ERR_CONNECT_TIMEOUT');
assert.equal(described.cause, 'Connect Timeout Error');
assert.match(described.summary, /host=api\.c-3\.us-east-1\.aws\.neon\.tech/);
assert.match(described.summary, /code=UND_ERR_CONNECT_TIMEOUT/);
assert.match(described.summary, /cause=Connect Timeout Error/);

const formatted = formatDatabaseError(neonDbErr, { databaseUrl: DB_URL, secrets: [SECRET_TOKEN] });
assert.match(formatted, /host=api\.c-3\.us-east-1\.aws\.neon\.tech/);
assert.match(formatted, /code=UND_ERR_CONNECT_TIMEOUT/);
assert.match(formatted, /cause=Connect Timeout Error/);
assert.equal(formatted.includes(SECRET_PASS), false);
assert.equal(formatted.includes('neondb_owner'), false);
assert.equal(formatted.includes('postgresql://'), false);
assert.equal(formatted.includes('sslmode=require'), false);

const ipv6Err = Object.assign(new Error('connect ENETUNREACH 2600:1f18::1:443'), { code: 'ENETUNREACH' });
const ipv4Err = Object.assign(new Error('connect ETIMEDOUT 98.89.62.209:443'), { code: 'ETIMEDOUT' });
const aggErr = new TypeError('fetch failed', { cause: new AggregateError([ipv6Err, ipv4Err], '') });
const aggInfo = describeDatabaseError(aggErr, { endpointUrl: NEON_ENDPOINT });
assert.equal(aggInfo.host, 'api.c-3.us-east-1.aws.neon.tech');
assert.equal(aggInfo.code, 'ENETUNREACH');
assert.match(aggInfo.cause, /ETIMEDOUT|ENETUNREACH/);

let retryAttempts = 0;
const retryDelays = [];
const transientFetch = createDatabaseFetch({
  retries: 2,
  retryDelayMs: 10,
  sleep: async (ms) => { retryDelays.push(ms); },
  fetchImpl: async () => {
    retryAttempts += 1;
    if (retryAttempts < 3) {
      const cause = Object.assign(new Error('Connect Timeout Error'), { code: 'UND_ERR_CONNECT_TIMEOUT' });
      throw new TypeError('fetch failed', { cause });
    }
    return { ok: true, status: 200, json: async () => ({ rows: [[1]] }) };
  },
});
const recovered = await transientFetch(NEON_ENDPOINT, { method: 'POST', headers: { 'Neon-Connection-String': DB_URL } });
assert.equal(recovered.ok, true);
assert.equal(retryAttempts, 3);
assert.deepEqual(retryDelays, [10, 20]);

let tlsAttempts = 0;
const tlsFetch = createDatabaseFetch({
  retries: 2,
  retryDelayMs: 10,
  sleep: async () => { throw new Error('TLS error should not retry'); },
  fetchImpl: async () => {
    tlsAttempts += 1;
    const cause = Object.assign(new Error(`certificate has expired for ${DB_URL}`), { code: 'CERT_HAS_EXPIRED' });
    throw new TypeError('fetch failed', { cause });
  },
});
await assert.rejects(
  () => tlsFetch(NEON_ENDPOINT, { method: 'POST', headers: { 'Neon-Connection-String': DB_URL } }),
  (err) => {
    assert.equal(tlsAttempts, 1);
    assert.equal(err.code, 'CERT_HAS_EXPIRED');
    assert.equal(err.dbHost, 'api.c-3.us-east-1.aws.neon.tech');
    assert.match(err.message, /host=api\.c-3\.us-east-1\.aws\.neon\.tech/);
    assert.match(err.message, /code=CERT_HAS_EXPIRED/);
    assert.match(err.message, /certificate has expired/);
    assert.equal(err.message.includes(SECRET_PASS), false);
    assert.equal(err.message.includes('postgresql://'), false);
    return true;
  },
);

const preflightOk = await preflightStagingDatabase({
  databaseUrl: DB_URL,
  secrets: [SECRET_TOKEN],
  queryImpl: async (url) => { assert.equal(url, DB_URL); },
});
assert.equal(preflightOk.ok, true);
assert.equal(preflightOk.host, 'api.c-3.us-east-1.aws.neon.tech');
assert.equal(preflightOk.reason, '');

const preflightDnsFail = await preflightStagingDatabase({
  databaseUrl: DB_URL,
  secrets: [SECRET_TOKEN],
  queryImpl: async () => {
    const cause = Object.assign(new Error(`getaddrinfo ENOTFOUND api.c-3.us-east-1.aws.neon.tech ${SECRET_TOKEN}`), {
      code: 'ENOTFOUND',
      hostname: 'api.c-3.us-east-1.aws.neon.tech',
    });
    const typeErr = new TypeError('fetch failed', { cause });
    throw Object.assign(new Error('Error connecting to database: TypeError: fetch failed'), { sourceError: typeErr });
  },
});
assert.equal(preflightDnsFail.ok, false);
assert.equal(preflightDnsFail.code, 'ENOTFOUND');
assert.equal(preflightDnsFail.host, 'api.c-3.us-east-1.aws.neon.tech');
assert.match(preflightDnsFail.reason, /^blocked: env \(staging db unreachable: /);
assert.match(preflightDnsFail.reason, /ENOTFOUND/);
assert.match(preflightDnsFail.reason, /api\.c-3\.us-east-1\.aws\.neon\.tech/);
assert.equal(preflightDnsFail.reason.includes(SECRET_PASS), false);
assert.equal(preflightDnsFail.reason.includes(SECRET_TOKEN), false);
assert.equal(preflightDnsFail.reason.includes('postgresql://'), false);

const blockedRound = {
  dryRun: markEnvBlocked({ ran: true, verdict: 'FAIL', reason: 'harness-error' }, '06d0cb53', 'dry-run-20261208-1420-openrouter', preflightDnsFail.reason),
  needsRebase: [],
  errors: [],
};
assert.equal(blockedRound.dryRun.blockedEnv, true);
assert.equal(blockedRound.dryRun.ran, false);
assert.notEqual(blockedRound.dryRun.reason, 'harness-error');
assert.match(blockedRound.dryRun.reason, /^blocked: env \(staging db unreachable:/);
assert.equal(dryRunRecorded(blockedRound.dryRun), false);
const blockedReasons = doorbellReasons(blockedRound, {});
assert.equal(blockedReasons.includes('blocked: env'), true);
assert.equal(blockedReasons.includes('new-failure'), false);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vk-1345-harness-error-'));
try {
  const story = JSON.parse(fs.readFileSync(new URL('./fixtures/harness/story-dry-run.json', import.meta.url), 'utf8'));
  story.reply_backend = 'openrouter';
  const storyDir = path.join(tmp, 'dry-run-20261208-1420-openrouter', 'dry-run');
  const card = await runCustomer(story, {
    runId: 'dry-run-20261208-1420-openrouter',
    outDir: storyDir,
    secrets: [DB_URL, SECRET_PASS, SECRET_TOKEN],
    play: async () => finishMeasuredPlay({
      connect: async () => {
        const cause = Object.assign(new Error(`connect ECONNREFUSED 98.89.62.209:443 ${DB_URL}`), {
          code: 'ECONNREFUSED',
          hostname: 'api.c-3.us-east-1.aws.neon.tech',
        });
        const typeErr = new TypeError('fetch failed', { cause });
        throw Object.assign(new Error('Error connecting to database: TypeError: fetch failed'), { sourceError: typeErr });
      },
      tag: 'harness:dry-run-20261208-1420-openrouter:dry-run',
      outDir: storyDir,
      secrets: [DB_URL, SECRET_PASS, SECRET_TOKEN],
      replyBackend: 'openrouter',
      play: async () => { throw new Error('should not reach play'); },
    }),
    cleanup: async () => {
      const cause = Object.assign(new Error('connect ECONNREFUSED 98.89.62.209:443'), {
        code: 'ECONNREFUSED',
        hostname: 'api.c-3.us-east-1.aws.neon.tech',
      });
      const typeErr = new TypeError('fetch failed', { cause });
      throw Object.assign(new Error('Error connecting to database: TypeError: fetch failed'), { sourceError: typeErr });
    },
  });
  assert.equal(card.verdict, 'FAIL');
  assert.equal(card.reason, 'harness-error');
  const harnessCheck = card.checks.find((row) => row.id === 'harness-error');
  assert.ok(harnessCheck);
  assert.match(harnessCheck.detail, /ECONNREFUSED/);
  assert.match(harnessCheck.detail, /api\.c-3\.us-east-1\.aws\.neon\.tech/);
  assert.equal(harnessCheck.detail.includes(SECRET_PASS), false);
  assert.equal(harnessCheck.detail.includes('postgresql://'), false);
  assert.match(card.cleanup.error, /ECONNREFUSED/);
  assert.match(card.cleanup.error, /api\.c-3\.us-east-1\.aws\.neon\.tech/);

  const outcomes = JSON.parse(fs.readFileSync(path.join(storyDir, 'outcomes.json'), 'utf8'));
  assert.equal(outcomes.reason, 'harness-error');
  assert.match(outcomes.detail, /ECONNREFUSED/);
  assert.equal(outcomes.detail.includes(SECRET_PASS), false);

  const noisyLines = Array.from({ length: 55 }, (_, i) => `log line ${i + 1} Bearer ${SECRET_TOKEN}`);
  noisyLines[18] = `Error: ${harnessCheck.detail} ${DB_URL}`;
  const rawOutput = `${noisyLines.join('\n')}\n`;

  const tail = harnessErrorTail(rawOutput, { card, secrets: [DB_URL, SECRET_PASS, SECRET_TOKEN] });
  const tailLines = tail.split('\n');
  assert.equal(tailLines.length <= HARNESS_ERROR_TAIL_LINES, true);
  assert.equal(tail.includes(SECRET_PASS), false);
  assert.equal(tail.includes(SECRET_TOKEN), false);
  assert.equal(tail.includes('postgresql://'), false);
  assert.match(tail, /ECONNREFUSED/);

  const firstLine = firstHarnessErrorLine(rawOutput, { card, secrets: [DB_URL, SECRET_PASS, SECRET_TOKEN] });
  assert.match(firstLine, /ECONNREFUSED/);
  assert.match(firstLine, /api\.c-3\.us-east-1\.aws\.neon\.tech/);
  assert.equal(firstLine.includes(SECRET_PASS), false);
  assert.equal(firstLine.includes('postgresql://'), false);

  const runDir = path.join(tmp, 'dry-run-20261208-1420-openrouter');
  const round = { dryRun: { ran: true, sha: '06d0cb53', id: 'dry-run-20261208-1420-openrouter' }, needsRebase: [], errors: [] };
  applyDryRunCard(round, card);
  const persisted = recordHarnessErrorDetails(round, { card, output: rawOutput, runDir, secrets: [DB_URL, SECRET_PASS, SECRET_TOKEN] });
  assert.ok(persisted);
  assert.equal(round.dryRun.verdict, 'FAIL');
  assert.equal(round.dryRun.reason, 'harness-error');
  assert.match(round.dryRun.reason_detail, /ECONNREFUSED/);
  assert.match(round.dryRun.reason_detail, /api\.c-3\.us-east-1\.aws\.neon\.tech/);
  assert.equal(round.dryRun.reason_detail.includes(SECRET_PASS), false);
  assert.equal(round.dryRun.error_tail.split('\n').length <= HARNESS_ERROR_TAIL_LINES, true);
  assert.equal(round.dryRun.error_tail.includes(SECRET_TOKEN), false);
  assert.equal(round.dryRun.error_tail.includes(SECRET_PASS), false);

  const findings = fs.readFileSync(path.join(runDir, 'findings.md'), 'utf8');
  assert.match(findings, /reason: harness-error/);
  assert.match(findings, /reason_detail:/);
  assert.match(findings, /ECONNREFUSED/);
  assert.match(findings, /api\.c-3\.us-east-1\.aws\.neon\.tech/);
  assert.equal(findings.includes(SECRET_PASS), false);
  assert.equal(findings.includes(SECRET_TOKEN), false);
  assert.equal(findings.includes('postgresql://'), false);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

const roundSrc = fs.readFileSync(new URL('./host/vk_ship_round.mjs', import.meta.url), 'utf8');
const runHarnessSrc = roundSrc.slice(roundSrc.indexOf('async function runHarness'));
const preflightIdx = runHarnessSrc.indexOf('preflightStagingDatabase');
const spawnIdx = runHarnessSrc.indexOf('scripts/vk-customer-harness.mjs');
const persistIdx = runHarnessSrc.indexOf('recordHarnessErrorDetails');
assert.ok(preflightIdx > 0 && spawnIdx > preflightIdx, 'DB preflight must run before spawning harness');
assert.ok(persistIdx > spawnIdx, 'harness-error details must persist after harness run');
assert.match(roundSrc, /reason_detail:/);
assert.match(roundSrc, /error_tail:/);

const dbSrc = fs.readFileSync(new URL('../src/vacation/db.mjs', import.meta.url), 'utf8');
assert.match(dbSrc, /createDatabaseFetch/);
assert.match(dbSrc, /preferIpv4Dns/);
assert.match(dbSrc, /neonConfig\.fetchFunction/);
assert.match(dbSrc, /sqlClientUrl !== databaseUrl/);

const origFetch = globalThis.fetch;
let neonAttempts = 0;
try {
  useVacationDatabase(null);
  globalThis.fetch = async (url) => {
    neonAttempts += 1;
    assert.equal(String(url), NEON_ENDPOINT);
    if (neonAttempts === 1) {
      const cause = Object.assign(new Error('Connect Timeout Error'), { code: 'UND_ERR_CONNECT_TIMEOUT' });
      throw new TypeError('fetch failed', { cause });
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        command: 'SELECT',
        fields: [{ name: 'ok', dataTypeID: 23 }],
        rows: [['1']],
        rowCount: 1,
      }),
    };
  };
  const db = sql({ DATABASE_URL: `  "${DB_URL}"\n` });
  const rows = await db`select 1 as ok`;
  assert.equal(rows[0].ok, 1);
  assert.equal(neonAttempts, 2);

  globalThis.fetch = async () => {
    const cause = Object.assign(new Error('certificate has expired'), { code: 'CERT_HAS_EXPIRED' });
    throw new TypeError('fetch failed', { cause });
  };
  await assert.rejects(
    () => db`select 1 as ok`,
    (err) => {
      const msg = formatDatabaseError(err, { databaseUrl: DB_URL });
      assert.match(msg, /host=api\.c-3\.us-east-1\.aws\.neon\.tech/);
      assert.match(msg, /code=CERT_HAS_EXPIRED/);
      assert.match(msg, /certificate has expired/);
      assert.equal(msg.includes(SECRET_PASS), false);
      assert.equal(msg.includes('postgresql://'), false);
      return true;
    },
  );
} finally {
  useVacationDatabase(null);
  globalThis.fetch = origFetch;
}

console.log('test_vk_ship_db_fetch_error: ok');
