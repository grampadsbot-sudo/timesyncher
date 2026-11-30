import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

import {
  ensureOnboardingOpener,
  queueVacationAppTurnForTests,
  useVacationAppDatabase,
} from '../routes/vacation-itinerary.mjs';
import { renderOnboardingWelcome } from '../src/vacation/onboarding-welcome.mjs';
import { welcomeBeforeFirstTurn } from '../.cursor/skills/verify-timesyncher-vacation/scripts/onboarding-welcome-precheck.mjs';
import { testPlanEnv } from './fixtures/reply-plan-test-fixtures.mjs';

const api = await readFile(new URL('../routes/vacation-itinerary.mjs', import.meta.url), 'utf8');
assert.match(api, /if \(eula\.accepted\)/);
assert.match(api, /await ensureOnboardingOpener\(db, session, selected \|\| null\)/);
assert.match(api, /await ensureOnboardingOpener\(db, session, selected \|\| null\)/);
assert.match(api, /insert into vacation_onboarding_welcomes/);
assert.match(api, /on conflict \(onboarding_session_id, welcome_for\) do nothing/);
assert.doesNotMatch(api, /ensureOwnerShellTrip/);

const templates = JSON.parse(await readFile(new URL('../content/onboarding-welcome.json', import.meta.url), 'utf8'));
const firstName = 'leaabc12';
const welcomeText = renderOnboardingWelcome({ audience: 'owner_no_site', firstName });
assert.equal(welcomeText, templates.owner_no_site.replace('{firstName}', firstName));
assert.match(welcomeText, /^Welcome, /);
assert.match(welcomeText, /You're all set\./);
const paragraphs = welcomeText.split(/\n\n+/);
assert.equal(paragraphs[0], `Welcome, ${firstName}! You're all set.`);
assert.match(paragraphs[1], /^Here's how this works\./);
assert.match(paragraphs[2], /^The easiest way to start is to tap the mic button/);
assert.doesNotMatch(welcomeText, /your vacation already has its own website/i);
assert.doesNotMatch(welcomeText, /Anyone you share that link with can see your plans and photos without signing in/i);
assert.match(welcomeText, /tap the mic button/i);
assert.doesNotMatch(welcomeText, /hold the mic/i);
assert.doesNotMatch(welcomeText, /https?:\/\//);

const customerCopyRoots = ['content', 'public', 'src/vacation'];
const skipHoldMicScan = new Set([
  path.join('content', 'onboarding-welcome.json'),
]);
async function scanCustomerHoldMic(dir, rel = '') {
  const hits = [];
  for (const name of await readdir(dir, { withFileTypes: true })) {
    const relPath = rel ? `${rel}/${name.name}` : name.name;
    const full = path.join(dir, name.name);
    if (name.isDirectory()) {
      hits.push(...await scanCustomerHoldMic(full, relPath));
      continue;
    }
    if (!/\.(json|mjs|js|html|tsx?)$/.test(name.name)) continue;
    if (skipHoldMicScan.has(relPath)) continue;
    const body = await readFile(full, 'utf8');
    if (/\bhold the mic\b/i.test(body)) hits.push(relPath);
  }
  return hits;
}
const holdMicHits = [];
for (const root of customerCopyRoots) {
  holdMicHits.push(...await scanCustomerHoldMic(new URL(`../${root}`, import.meta.url).pathname, root));
}
assert.deepEqual(holdMicHits, [], `customer-facing hold the mic copy: ${holdMicHits.join(', ')}`);

const session = {
  id: 'session-1',
  customer_id: 'owner-1',
  trip_id: null,
  order_id: 'order-1',
  first_name: firstName,
  display_name: firstName,
  metadata: {},
};

function sqlText(strings) {
  return strings.join(' ').replace(/\s+/g, ' ').trim();
}

function createWelcomeDb(state) {
  const claimKey = (sessionId, welcomeFor) => `${sessionId}|${welcomeFor}`;
  return async (strings, ...values) => {
    const text = sqlText(strings);
    if (/from vacation_onboarding_welcomes/i.test(text) && /where onboarding_session_id =/i.test(text)) {
      const sessionId = values[0];
      const welcomeFor = values[1];
      const key = claimKey(sessionId, welcomeFor);
      return state.welcomeClaims.has(key) ? [{ id: 'welcome-claim-prior' }] : [];
    }
    if (/insert into vacation_onboarding_welcomes/i.test(text)) {
      const sessionId = values[0];
      const welcomeFor = values[1];
      const key = claimKey(sessionId, welcomeFor);
      if (state.welcomeClaims.has(key)) return [];
      state.welcomeClaims.add(key);
      return [{ id: 'welcome-claim-1' }];
    }
    if (/insert into transcript_turns/i.test(text)) {
      const payload = values.find((v) => v && typeof v === 'object' && v.liveTranscript);
      if (payload?.liveTranscript?.jev?.reason === 'fixed_onboarding_opener') {
        state.welcomeTurns.push(payload);
        return [{ id: `welcome-turn-${state.welcomeTurns.length}` }];
      }
      state.transcriptTurns.push({ id: `turn-${state.transcriptTurns.length + 1}` });
      return [{ id: state.transcriptTurns.at(-1).id }];
    }
    if (/from customers/i.test(text)) return [{ first_name: firstName, display_name: firstName }];
    if (/update vacation_onboarding_welcomes/i.test(text) && /set trip_id =/i.test(text)) {
      return [];
    }
    if (/update transcript_turns/i.test(text) && /set trip_id =/i.test(text)) {
      return [];
    }
    if (/from transcript_turns/i.test(text) && /welcomeAudience/i.test(text)) {
      const audience = values.find((value) => value === 'owner' || value === 'collaborator');
      const tripId = values.find((value) => typeof value === 'string' && value.length === 36);
      const rows = state.welcomeTurns.filter((payload) => {
        if (payload?.welcomeAudience !== audience) return false;
        if (!tripId) return payload?.selectedTripId === null;
        return payload?.selectedTripId === tripId || payload?.selectedTripId === null;
      });
      return rows.length ? [{ id: 'welcome-turn-existing' }] : [];
    }
    if (/from transcript_turns/i.test(text) && /count\(\*\)/i.test(text)) {
      const welcomeCount = state.welcomeTurns.length;
      return [{ n: welcomeCount + state.transcriptTurns.length, started_at: new Date().toISOString() }];
    }
    if (/from transcript_turns/i.test(text) && /payload->'liveTranscript'/i.test(text)) {
      return state.welcomeTurns.map((payload) => ({
        speaker: 'app',
        body: payload.liveTranscript.text,
        payload,
      }));
    }
    if (/insert into vacation_requests/i.test(text)) {
      return [{ id: 'req-1', received_at: new Date().toISOString(), queued_at: new Date().toISOString() }];
    }
    if (/insert into vacation_request_events/i.test(text)) return [];
    if (/insert into worker_jobs/i.test(text)) return [{ id: 'job-1' }];
    if (/update transcript_turns/i.test(text)) return [];
    if (/update worker_jobs/i.test(text)) return [];
    if (/update trips/i.test(text)) return [];
    if (/from entitlements/i.test(text)) {
      return [{
        plan: 'single',
        status: 'active',
        metadata: { product: 'timesyncher_vacation_single' },
      }];
    }
    if (/^\s*select\b/i.test(text)) return [];
    throw new Error(`unexpected ${text.slice(0, 200)}`);
  };
}

const state = {
  welcomeClaims: new Set(),
  welcomeTurns: [],
  transcriptTurns: [],
  logs: [],
};
const db = createWelcomeDb(state);

{
  const mintedSiteState = {
    welcomeClaims: new Set(),
    welcomeTurns: [],
    transcriptTurns: [],
    logs: [],
  };
  const mintedSiteDb = createWelcomeDb(mintedSiteState);
  const mintedSession = {
    id: 'session-minted-site',
    customer_id: 'owner-minted',
    trip_id: null,
    order_id: 'order-minted',
    first_name: firstName,
    display_name: firstName,
    metadata: {},
  };
  const shellTrip = {
    id: '01234567-89ab-4cde-8f01-23456789ab01',
    title: 'Orlando Theme Parks Family Trip',
    destination: 'Orlando',
    startDate: '2027-04-05',
    endDate: '2027-04-09',
    shareToken: 'intake-0123456789ab',
    publicUrl: 'https://vacation-staging.timesyncher.com/shared/intake-0123456789ab/',
    itineraryItemCount: 0,
    hasItineraryItems: false,
  };
  await ensureOnboardingOpener(mintedSiteDb, mintedSession, shellTrip, {});
  assert.equal(mintedSiteState.welcomeTurns.length, 1);
  assert.equal(mintedSiteState.welcomeTurns[0].liveTranscript.text, welcomeText);
  assert.doesNotMatch(mintedSiteState.welcomeTurns[0].liveTranscript.text, /your vacation already has its own website/i);
}

const originalLog = console.log;
console.log = (...args) => {
  state.logs.push(args.map((item) => String(item)).join(' '));
};

try {

  await ensureOnboardingOpener(db, session, null, {});
  await ensureOnboardingOpener(db, session, null, {});

  assert.equal(state.welcomeTurns.length, 1);
  assert.equal(state.welcomeTurns[0].welcomeAudience, 'owner');
  assert.equal(state.welcomeTurns[0].selectedTripId, null);
  assert.equal(state.welcomeTurns[0].liveTranscript.text, welcomeText);
  assert.equal(state.welcomeTurns[0].liveTranscript.jev.reason, 'fixed_onboarding_opener');

  const cannedLogsAfterLanding = state.logs
    .map((line) => JSON.parse(line))
    .filter((row) => row.event === 'canned_welcome');
  assert.equal(cannedLogsAfterLanding.length, 1);
  assert.equal(cannedLogsAfterLanding[0].tripId, null);
  assert.equal(cannedLogsAfterLanding[0].welcomeAudience, 'owner');

  const concurrentState = {
    welcomeClaims: new Set(),
    welcomeTurns: [],
    transcriptTurns: [],
    logs: [],
  };
  const concurrentDb = createWelcomeDb(concurrentState);
  const concurrentSession = {
    ...session,
    id: 'session-concurrent',
    customer_id: 'owner-concurrent',
  };
  const concurrentLog = [];
  console.log = (...args) => {
    concurrentLog.push(args.map((item) => String(item)).join(' '));
  };
  await Promise.all([
    ensureOnboardingOpener(concurrentDb, concurrentSession, null, {}),
    ensureOnboardingOpener(concurrentDb, concurrentSession, null, {}),
  ]);
  assert.equal(concurrentState.welcomeTurns.length, 1);
  const concurrentCanned = concurrentLog
    .map((line) => JSON.parse(line))
    .filter((row) => row.event === 'canned_welcome');
  assert.equal(concurrentCanned.length, 1);

  console.log = (...args) => {
    state.logs.push(args.map((item) => String(item)).join(' '));
  };
  await ensureOnboardingOpener(db, session, null, {});
  const savedEnv = {};
  const fixtureEnv = {
    ...testPlanEnv,
    OPENROUTER_API_KEY: 'test-key',
    JEV_ROUTER_MODEL: 'test/jev-router',
    DATABASE_URL: 'postgres://owner-welcome-on-landing-test',
  };
  for (const key of Object.keys(fixtureEnv)) savedEnv[key] = process.env[key];
  Object.assign(process.env, fixtureEnv);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const href = String(url);
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (href.includes('/decisions')) {
      const questions = body?.questions || body?.input?.questions || {};
      if (questions.overall_quality) {
        return { ok: true, json: async () => ({ ok: true, answers: { overall_quality: { score: 4 }, disposition: { choice: 'keep' }, fix_focus: { choice: 'keep' } } }) };
      }
      return {
        ok: true,
        json: async () => ({
          ok: true,
          answers: { model_tier: { score: 0 }, route_type: { choice: 'general' } },
        }),
      };
    }
    const corpus = JSON.stringify(body?.messages || []);
    if (corpus.includes('Starter facts')) {
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { content: 'Where are you headed, and what dates work for you?' } }],
        }),
      };
    }
    return {
      ok: true,
      json: async () => ({
        choices: [{
          message: {
            content: JSON.stringify({
              things: [],
              roster: [],
              destination: '',
              hasDates: false,
              startDate: '',
              endDate: '',
              title: '',
            }),
          },
        }],
      }),
    };
  };
  useVacationAppDatabase(db);
  const turn = await queueVacationAppTurnForTests(db, session, null, { text: 'hi' });
  assert.equal(turn.ok, true);
  assert.match(turn.reply || '', /\?/);

  const TRIP_ID = '01234567-89ab-4cde-8f01-23456789abcd';
  const tripLifecycleState = {
    welcomeClaims: new Set(),
    welcomeTurns: [],
    transcriptTurns: [],
    logs: [],
  };
  const tripLifecycleDb = createWelcomeDb(tripLifecycleState);
  const lifecycleSession = {
    id: 'session-trip-lifecycle',
    customer_id: 'owner-lifecycle',
    trip_id: null,
    order_id: 'order-lifecycle',
    first_name: firstName,
    display_name: firstName,
    metadata: {},
  };
  const lifecycleTrip = {
    id: TRIP_ID,
    title: 'Harbor week',
    publicUrl: '',
    shareToken: '',
  };
  const lifecycleLog = [];
  console.log = (...args) => {
    lifecycleLog.push(args.map((item) => String(item)).join(' '));
  };
  useVacationAppDatabase(tripLifecycleDb);
  await ensureOnboardingOpener(tripLifecycleDb, lifecycleSession, null, {});
  await queueVacationAppTurnForTests(tripLifecycleDb, lifecycleSession, null, { text: 'hi' });
  lifecycleSession.trip_id = TRIP_ID;
  await ensureOnboardingOpener(tripLifecycleDb, lifecycleSession, lifecycleTrip, {});
  await queueVacationAppTurnForTests(tripLifecycleDb, lifecycleSession, lifecycleTrip, { text: 'hi' });
  assert.equal(tripLifecycleState.welcomeTurns.length, 1);
  const lifecycleCanned = lifecycleLog
    .map((line) => JSON.parse(line))
    .filter((row) => row.event === 'canned_welcome');
  assert.equal(lifecycleCanned.length, 1);

  globalThis.fetch = originalFetch;
  for (const key of Object.keys(fixtureEnv)) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
} finally {
  console.log = originalLog;
}

const turns = [{ speaker: 'app', body: welcomeText, at: '2026-10-01T00:00:00.000Z' }];
const order = welcomeBeforeFirstTurn(turns);
assert.equal(order.ok, false);
assert.equal(order.reason, 'no_customer_turn');

console.log('owner welcome on landing passed');
