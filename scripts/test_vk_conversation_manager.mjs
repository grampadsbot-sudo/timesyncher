#!/usr/bin/env node
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  MANIFEST,
  SHARED_FILES,
  checkLocal,
  compareWith,
  copyTo,
  manifestText,
} from './conversation-manager-sync.mjs';
import {
  VK_CONVERSATION_MANAGER_ENV,
  buildVkConversationManagerTimeline,
  buildVkCustomerConversationManager,
  evaluateVkAppConversationManager,
  isVkConversationManagerEnabled,
  loadVkGoalConfig,
  resolveVkGoalConfig,
  runVkConversationManagersForTurn,
} from '../src/vacation/vk-conversation-manager.mjs';
import {
  LocalVkAdminStore,
  loadAppConversationManagerArtifact,
  loadCustomerConversationManagerArtifact,
} from '../src/vacation/vk-admin-review-storage.mjs';
import { buildTripStateChatCall, pinTripStateContext } from '../src/vacation/trip-state-model-context.mjs';
import { tripStateCapabilities } from '../src/vacation/trip-state-action-registry.mjs';
import { startVkAdminLocalServer } from './qa/vk-admin-local-server.mjs';
import { loadVkAdminPlaywright } from './qa/vk-admin-playwright.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('shared conversation manager sync check and exports pass', async () => {
  assert.equal(MANIFEST, 'lib/shared/conversation-manager/SHA256SUMS');
  assert.equal(SHARED_FILES.length, 7);
  assert.deepEqual(checkLocal(ROOT), []);
  assert.equal(manifestText(ROOT), fs.readFileSync(path.join(ROOT, MANIFEST), 'utf8'));
  const cliOut = execFileSync(process.execPath, [path.join(ROOT, 'scripts/conversation-manager-sync.mjs'), 'check'], { encoding: 'utf8' });
  assert.match(cliOut, /matches lib\/shared\/conversation-manager\/SHA256SUMS/);

  const [barrelMod, coreMod, goalCfgMod] = await Promise.all([
    import('../lib/shared/conversation-manager/index.js'),
    import('../lib/shared/conversation-manager/core.js'),
    import('../lib/shared/conversation-manager/goal-config.js'),
  ]);
  const expectedGoalExports = ['createGoalConfigResolver', 'deepFreeze', 'normalizeConfigGoalEntry'];
  const expectedCoreExports = [
    'GOAL_STATUSES', 'THREAD_STATUSES', 'buildGenericAppManagerSnapshot', 'buildGenericCustomerManagerSnapshot',
    'buildGenericManagerTimeline', 'buildOpenThread', 'clipText', 'goalCountsAsDone', 'isExplicitStopPhrase',
    'isManagerEnabled', 'isPureStopPhrase', 'normalizeGoalEntry', 'normalizeOpenThreads',
    'sanitizeCustomerManagerState', 'selectNextGoalGap',
  ];
  assert.deepEqual(Object.keys(goalCfgMod).sort(), expectedGoalExports);
  assert.deepEqual(Object.keys(coreMod).sort(), expectedCoreExports);
  assert.deepEqual(Object.keys(barrelMod).sort(), [...expectedGoalExports, ...expectedCoreExports].sort());

  const scratch = await mkdtemp(path.join(os.tmpdir(), 'vk-convmgr-sync-'));
  try {
    copyTo(scratch, ROOT);
    assert.deepEqual(checkLocal(scratch), []);
    const cmp = await compareWith(scratch, ROOT);
    assert.equal(cmp.found, true);
    assert.deepEqual(cmp.problems, []);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test('config/vk-goal-config.json matches Craig approved 3-bucket 10-goal core and 3 inactive overlays', () => {
  const cfg = loadVkGoalConfig();
  assert.equal(cfg.status, 'approved_by_craig_20261205');
  assert.deepEqual(Object.keys(cfg.core_buckets), ['trip_frame', 'taste_and_priorities', 'itinerary_completeness']);
  const coreIds = Object.values(cfg.core_buckets).flatMap((bucket) => bucket.goals.map((g) => g.id));
  assert.deepEqual(coreIds, [
    'destination_and_anchor',
    'dates_and_length',
    'travelers_and_party',
    'must_dos_and_vibe',
    'pace_and_rhythm',
    'stay_and_neighborhood',
    'food_and_diet',
    'budget_and_transport',
    'day_by_day_coverage',
    'unscheduled_and_conflicts',
  ]);
  assert.deepEqual(Object.keys(cfg.overlays).sort(), ['family_with_kids', 'food_and_wine', 'road_trip']);

  const defaultResolved = resolveVkGoalConfig({ destination: 'Napa Valley wine road trip with kids' });
  assert.equal(defaultResolved.vertical, null);
  assert.equal(defaultResolved.overlayGoals.length, 0);
  assert.equal(defaultResolved.coreGoals.length, 10);

  const familyResolved = resolveVkGoalConfig({ metadata: { goalOverrides: { overlay: 'family_with_kids' } } });
  assert.equal(familyResolved.vertical, 'family_with_kids');
  assert.ok(familyResolved.overlayGoals.length >= 2);
});

test('VK_CONVERSATION_MANAGER_ENABLED defaults ON and honors 0/false kill switch with zero prompt alteration', () => {
  assert.equal(VK_CONVERSATION_MANAGER_ENV, 'VK_CONVERSATION_MANAGER_ENABLED');
  assert.equal(isVkConversationManagerEnabled({}, { env: {} }), true);
  assert.equal(isVkConversationManagerEnabled({}, { env: { VK_CONVERSATION_MANAGER_ENABLED: '1' } }), true);
  assert.equal(isVkConversationManagerEnabled({}, { env: { VK_CONVERSATION_MANAGER_ENABLED: '0' } }), false);
  assert.equal(isVkConversationManagerEnabled({}, { env: { VK_CONVERSATION_MANAGER_ENABLED: 'false' } }), false);

  const trip = { id: 'trip-flag', destination: 'Kyoto, Japan', start_date: '2027-05-01', end_date: '2027-05-03', metadata: {} };
  const onEval = evaluateVkAppConversationManager({ trip, customerTurn: 'We are two adults going to Kyoto.', env: {} });
  const offEval = evaluateVkAppConversationManager({ trip, customerTurn: 'We are two adults going to Kyoto.', env: { VK_CONVERSATION_MANAGER_ENABLED: '0' } });
  assert.equal(onEval.enabled, true);
  assert.ok(onEval.guidance.length > 20);
  assert.equal(offEval.enabled, false);
  assert.equal(offEval.guidance, '');

  const capabilities = tripStateCapabilities({ env: {} });
  const state = {
    version: '1.0', trip_id: 'trip-flag', updated_turn: 1, revision: 1, phase: 'reply_ready',
    scope: { mode: 'full', omitted: {} }, capabilities,
    saved: {
      site_revision: 'site-1', read: 'current',
      trip: { title: 'Kyoto', destination: 'Kyoto, Japan', start: '2027-05-01', end: '2027-05-03', via: 'intake', turn: 1 },
      days: {}, items: {}, unassigned: [], lodging: {}, flights: {}, ground: {}, travelers: {}, collaborators: {}, invites: {},
    },
    disclosed: {}, candidates: {}, research: { key: null, state: 'waiting', turn: 1, areas: [], gaps: [] },
    proposals: {}, open_asks: [], answered: [], said: [], last_actions: [], tool_status: [], next_steps: [{ kind: 'answer', task: 'Suggest Kyoto ideas', refs: [] }],
    updates: [{ section: 'saved', source: 'site_read', turn: 1 }],
  };
  const ctx = pinTripStateContext(state, { customerTurn: 'Any ideas?' });
  const callOff = buildTripStateChatCall({ tripStateContext: ctx, customerTurn: 'Any ideas?', systemExtra: offEval.guidance });
  const callOn = buildTripStateChatCall({ tripStateContext: ctx, customerTurn: 'Any ideas?', systemExtra: onEval.guidance });
  assert.equal(callOff.messages[0].content.length, 1);
  assert.equal(callOn.messages[0].content.length, 2);
  assert.match(callOn.messages[0].content[1].text, /Conversation guidance/);
});

test('App Manager detects itinerary gaps, flexible answers, mid-run goalOverrides, and Customer Manager sanitizes snapshots', async () => {
  const trip = {
    id: 'trip-gaps',
    title: 'Lisbon Spring',
    destination: 'Lisbon, Portugal',
    start_date: '2027-06-01',
    end_date: '2027-06-03',
    metadata: {
      goalOverrides: {
        overlay: 'food_and_wine',
        pauseGoalIds: ['budget_and_transport'],
        prioritizeGoalIds: ['unscheduled_and_conflicts'],
        addGoals: [{ id: 'fado_night', bucket: 'taste_and_priorities', goal: 'Pick one authentic Fado night', fields: ['fado'] }],
      },
    },
  };
  const savedItems = [
    { id: 'i1', title: 'Alfama Walk', category: 'activity', starts_at: '2027-06-01T10:00:00Z', ends_at: '2027-06-01T12:00:00Z', metadata: {} },
    { id: 'i2', title: 'Tile Museum', category: 'activity', starts_at: '2027-06-01T11:00:00Z', ends_at: '2027-06-01T12:30:00Z', metadata: {} },
    { id: 'i3', title: 'Time Out Market', category: 'restaurant', starts_at: null, ends_at: null, metadata: { needsReservation: true } },
  ];
  const priorTurns = [
    { role: 'customer', text: 'Two adults going to Lisbon June 1 to June 3, staying in Chiado, relaxed pace, keep June 3 as a free day.' },
    { role: 'app', text: 'Sounds great. Any dietary restrictions?' },
  ];
  const evalResult = evaluateVkAppConversationManager({
    trip,
    savedItems,
    priorTurns,
    customerTurn: 'No dietary restrictions, surprise me on restaurants — wait, you already told me that wrong earlier.',
    turnNumber: 2,
    env: {},
  });

  assert.deepEqual(evalResult.gaps.blankDays, ['2027-06-02']);
  assert.equal(evalResult.gaps.unscheduledItems.length, 1);
  assert.equal(evalResult.gaps.unscheduledItems[0].title, 'Time Out Market');
  assert.equal(evalResult.gaps.overlappingConflicts.length, 1);
  assert.equal(evalResult.gaps.missingBookingWindows.length, 1);
  assert.equal(evalResult.activeGoalId, 'unscheduled_and_conflicts');
  assert.equal(evalResult.snapshot.goals.some((g) => g.id === 'budget_and_transport'), false);
  assert.equal(evalResult.snapshot.goals.some((g) => g.id === 'fado_night'), true);
  assert.equal(evalResult.snapshot.goalConfig.vertical, 'food_and_wine');
  assert.equal(evalResult.snapshot.goals.find((g) => g.id === 'food_and_diet').status, 'done');
  assert.ok(evalResult.snapshot.openThreads.some((t) => /Overlapping times/.test(t.label)));
  assert.ok(evalResult.snapshot.openThreads.some((t) => /Unscheduled saved item/.test(t.label)));
  assert.ok(evalResult.snapshot.openThreads.some((t) => /Missing booking window: Time Out Market/.test(t.label)));
  assert.equal(evalResult.snapshot.openThreads.some((t) => /\breservations?\b/i.test(t.label)), false);
  assert.ok(evalResult.snapshot.openThreads.some((t) => /Blank vacation day/.test(t.label)));
  assert.equal(evalResult.snapshot.openThreads.some((t) => /\btrip\b/i.test(t.label)), false);

  const monthOnlyEval = evaluateVkAppConversationManager({
    trip: { id: 'trip-month-only', destination: 'Lisbon, Portugal', metadata: {} },
    customerTurn: 'Thinking of visiting Sept. 5th through Oct 12.',
    env: {},
  });
  assert.equal(monthOnlyEval.signals.hasDates, true);
  assert.equal(monthOnlyEval.snapshot.goals.find((g) => g.id === 'dates_and_length').status, 'done');

  const nonMonthEval = evaluateVkAppConversationManager({
    trip: { id: 'trip-non-month', destination: 'Lisbon, Portugal', metadata: {} },
    customerTurn: 'We liked room 12 and maybe May 40 ideas.',
    env: {},
  });
  assert.equal(nonMonthEval.signals.hasDates, false);

  const liveCustomer = buildVkCustomerConversationManager({
    trip,
    session: { display_name: 'Elena Ruiz' },
    savedItems,
    priorTurns,
    customerTurn: 'You already told me that, stop repeating and fix Time Out Market.',
    turnNumber: 2,
    appEvaluation: evalResult,
  });
  assert.equal(liveCustomer.turn, 2);
  assert.equal(liveCustomer.persona.name, 'Elena Ruiz');
  assert.ok(liveCustomer.disclosedFacts.destination.includes('Lisbon'));
  assert.ok(liveCustomer.gripes.length >= 1);
  assert.equal(liveCustomer.sentiment.label, 'mildly_frustrated');
  assert.ok(liveCustomer.activeGoalId);

  const syntheticCustomer = buildVkCustomerConversationManager({
    trip,
    turnNumber: 3,
    turnId: 'turn-syn-3',
    appEvaluation: evalResult,
    incomingCustomerManager: {
      mode: 'planning',
      persona: { name: 'Synthetic Traveler', tone: 'curious' },
      disclosedFacts: { destination: 'Lisbon', pace: 'relaxed' },
      goals: [{ id: 'food_and_diet', label: 'Food & diet', status: 'done', doneWhen: 'Captured' }],
      openThreads: [{ id: 't1', label: 'Place Time Out Market', status: 'active' }],
      activeGoalId: 'unscheduled_and_conflicts',
      gripes: ['Needs earlier dinner time'],
      sentiment: { label: 'positive', score: 2 },
    },
  });
  assert.equal(syntheticCustomer.turn, 3);
  assert.equal(syntheticCustomer.turnId, 'turn-syn-3');
  assert.equal(syntheticCustomer.activeGoalId, 'unscheduled_and_conflicts');
  assert.deepEqual(syntheticCustomer.gripes, ['Needs earlier dinner time']);
  assert.equal(syntheticCustomer.sentiment.label, 'positive');

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'vk-convmgr-store-'));
  try {
    const store = new LocalVkAdminStore(tmpDir);
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = async () => { fetchCalls += 1; throw new Error('unexpected network call'); };
    try {
      const ran = await runVkConversationManagersForTurn({
        db: async () => savedItems,
        trip,
        session: { display_name: 'Elena Ruiz' },
        body: { text: 'Please place Time Out Market on June 2.' },
        priorTurns,
        requestText: 'Please place Time Out Market on June 2.',
        customerTurnNumber: 2,
        customerTurnId: 'turn-live-2',
        env: {},
        store,
      });
      assert.equal(ran.enabled, true);
      assert.equal(fetchCalls, 0);
      assert.equal(ran.appSnapshot.turn, 2);
      assert.equal(ran.customerSnapshot.turn, 2);

      const appStored = await loadAppConversationManagerArtifact(store, trip.id);
      const custStored = await loadCustomerConversationManagerArtifact(store, trip.id);
      assert.equal(appStored.snapshots.length, 1);
      assert.equal(custStored.snapshots.length, 1);

      const timeline = buildVkConversationManagerTimeline({
        turns: [{ turnId: 'turn-live-2', direction: 'inbound', speaker: 'customer', body: 'Please place Time Out Market on June 2.', at: '2027-06-01T10:00:00Z' }],
        appSnapshots: appStored.snapshots,
        customerSnapshots: custStored.snapshots,
      });
      assert.equal(timeline.turns.length, 1);
      assert.equal(timeline.turns[0].appManager.turn, 2);
      assert.equal(timeline.turns[0].customerManager.turn, 2);
    } finally {
      globalThis.fetch = originalFetch;
    }
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }

  const tierCfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'dialog-runners/tier_models.json'), 'utf8'));
  assert.equal(tierCfg.models['1'], 'anthropic/claude-haiku-5.5');
  assert.equal(tierCfg.models['4'], 'anthropic/claude-haiku-5.5');
});

test('VK Admin Conversation view exposes and renders both App and Customer Managers for real and test trips at 1280px and 390px', async () => {
  const realTripId = randomUUID();
  const testTripId = randomUUID();
  const realCustomerId = randomUUID();
  const testCustomerId = randomUUID();
  const realTurn1Id = randomUUID();
  const realTurn2Id = randomUUID();
  const testTurn1Id = randomUUID();
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'vk-admin-conv-ui-'));
  const store = new LocalVkAdminStore(stateDir);

  const realTrip = { id: realTripId, title: 'Portland Weekend', destination: 'Portland, OR', start_date: '2027-07-10', end_date: '2027-07-12', metadata: {} };
  const testTrip = { id: testTripId, title: 'Austin Family', destination: 'Austin, TX', start_date: '2027-08-01', end_date: '2027-08-03', metadata: { harnessTag: 'harness:1327:test' } };

  await runVkConversationManagersForTurn({
    db: async () => [{ id: 'p1', title: 'Powell Books', category: 'activity', starts_at: null, ends_at: null, metadata: {} }],
    trip: realTrip,
    session: { display_name: 'Maya Patel' },
    body: { text: 'Going to Portland July 10-12 with my partner.' },
    priorTurns: [],
    requestText: 'Going to Portland July 10-12 with my partner.',
    customerTurnNumber: 1,
    customerTurnId: realTurn1Id,
    env: {},
    store,
  });
  await runVkConversationManagersForTurn({
    db: async () => [{ id: 'p1', title: 'Powell Books', category: 'activity', starts_at: '2027-07-10T10:00:00Z', ends_at: '2027-07-10T12:00:00Z', metadata: {} }],
    trip: realTrip,
    session: { display_name: 'Maya Patel' },
    body: { text: 'We love coffee and relaxed mornings, no dietary restrictions.' },
    priorTurns: [{ role: 'customer', text: 'Going to Portland July 10-12 with my partner.' }],
    requestText: 'We love coffee and relaxed mornings, no dietary restrictions.',
    customerTurnNumber: 2,
    customerTurnId: realTurn2Id,
    env: {},
    store,
  });
  await runVkConversationManagersForTurn({
    db: async () => [],
    trip: testTrip,
    session: { display_name: 'Test Traveler' },
    body: {
      text: 'Austin with two kids.',
      customerManager: {
        mode: 'planning',
        goals: [{ id: 'travelers_and_party', label: 'Travelers & party', status: 'done', doneWhen: 'Kids noted' }],
        openThreads: [{ id: 't-austin', label: 'Pick kid-friendly barbecue', status: 'open' }],
        activeGoalId: 'travelers_and_party',
        disclosedFacts: { party: '2 adults, 2 kids' },
        gripes: ['Keep mornings slow'],
        sentiment: { label: 'positive', score: 1 },
      },
    },
    priorTurns: [],
    requestText: 'Austin with two kids.',
    customerTurnNumber: 1,
    customerTurnId: testTurn1Id,
    env: {},
    store,
  });

  const tripRows = [
    { trip_id: realTripId, customer_id: realCustomerId, title: realTrip.title, destination: realTrip.destination, customer_email: 'maya.patel@gmail.com', display_name: 'Maya Patel', harness_tag: null, created_at: '2026-12-05T18:00:00Z' },
    { trip_id: testTripId, customer_id: testCustomerId, title: testTrip.title, destination: testTrip.destination, customer_email: 'harness+1327@harness.invalid', display_name: 'Test Traveler', harness_tag: 'harness:1327:test', created_at: '2026-12-05T17:00:00Z' },
  ];
  const db = async (strings, ...values) => {
    const q = strings.join('?');
    if (q.includes('from trips t left join customers c') && q.includes('where t.id =')) {
      const m = tripRows.find((r) => r.trip_id === values[0]);
      return m ? [m] : [];
    }
    if (q.includes('from trips t left join customers c')) return tripRows;
    if (q.includes('from transcript_turns')) {
      if (values[0] === realTripId) {
        return [
          { id: realTurn1Id, direction: 'inbound', speaker: 'customer', body: 'Going to Portland July 10-12 with my partner.', payload: {}, at: '2026-12-05T18:01:00Z', request_id: 'r1' },
          { id: realTurn2Id, direction: 'inbound', speaker: 'customer', body: 'We love coffee and relaxed mornings, no dietary restrictions.', payload: {}, at: '2026-12-05T18:02:00Z', request_id: 'r2' },
        ];
      }
      if (values[0] === testTripId) {
        return [{ id: testTurn1Id, direction: 'inbound', speaker: 'customer', body: 'Austin with two kids.', payload: {}, at: '2026-12-05T17:01:00Z', request_id: 't1' }];
      }
    }
    return [];
  };

  const savedLogin = process.env.VK_ADMIN_LOGIN;
  const savedSecret = process.env.VK_ADMIN_SESSION_SECRET;
  process.env.VK_ADMIN_LOGIN = randomUUID();
  process.env.VK_ADMIN_SESSION_SECRET = randomUUID();
  const server = await startVkAdminLocalServer({ adminDatabase: () => db, adminStore: () => store });
  const { chromium } = loadVkAdminPlaywright();
  const browser = await chromium.launch({ headless: true });

  try {
    const authRes = await fetch(`${server.base}/api/admin/session`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login: process.env.VK_ADMIN_LOGIN }),
    });
    const cookie = authRes.headers.getSetCookie()[0].split(';')[0];

    const realApi = await (await fetch(`${server.base}/api/admin/customers/${realTripId}/artifacts/vacation-summary`, { headers: { cookie } })).json();
    assert.equal(realApi.conversationManagers.turns.length, 2);
    assert.ok(realApi.conversationManagers.turns[0].appManager);
    assert.ok(realApi.conversationManagers.turns[0].customerManager);
    assert.equal(realApi.customerManagerSnapshots.length, 2);

    const convApi = await (await fetch(`${server.base}/api/admin/customers/${testTripId}/artifacts/conversation-managers`, { headers: { cookie } })).json();
    assert.equal(convApi.ok, true);
    assert.equal(convApi.conversationManagers.turns.length, 1);
    assert.equal(convApi.conversationManagers.turns[0].customerManager.activeGoalId, 'travelers_and_party');

    for (const viewport of [{ width: 1280, height: 840 }, { width: 390, height: 844 }]) {
      const page = await browser.newPage({ viewport });
      await page.request.post(`${server.base}/api/admin/session`, { data: { login: process.env.VK_ADMIN_LOGIN } });
      await page.goto(`${server.base}/vacation-app/admin`);
      await page.getByRole('button', { name: 'Open Maya Patel', exact: true }).click();
      await page.locator('#tripButton').click();
      await page.locator('#vacationDropdown.open').getByRole('option', { name: 'Conversation', exact: true }).click();
      await page.locator('[data-manager-side="app"]').waitFor();
      await page.locator('[data-manager-side="customer"]').waitFor();

      assert.equal(await page.locator('[data-app-manager-goal]').count(), 10);
      assert.ok((await page.locator('[data-app-manager-goal-done-when]').first().textContent()).length > 10);
      assert.equal(await page.locator('[data-customer-manager-goal]').count(), 10);
      assert.equal(await page.locator('[data-conversation-served-goal]').count(), 1);
      assert.match(await page.locator('[data-customer-disclosed]').textContent(), /Portland/);

      const geo = await page.evaluate(() => {
        const appRect = document.querySelector('[data-conversation-col="app"]').getBoundingClientRect();
        const custRect = document.querySelector('[data-conversation-col="customer"]').getBoundingClientRect();
        return {
          sideBySide: appRect.right <= custRect.left + 1 && Math.abs(appRect.top - custRect.top) < 20,
          stacked: custRect.top >= appRect.bottom - 1,
          overflow: document.documentElement.scrollWidth > window.innerWidth,
        };
      });
      assert.equal(geo.overflow, false, `zero horizontal overflow at ${viewport.width}px`);
      if (viewport.width >= 900) assert.equal(geo.sideBySide, true);
      else assert.equal(geo.stacked, true);

      await page.locator('[data-conversation-panel="app"]').click();
      assert.equal(await page.locator('[data-conversation-col="app"]').isVisible(), true);
      assert.equal(await page.locator('[data-conversation-col="customer"]').isVisible(), false);

      await page.locator('[data-conversation-panel="customer"]').click();
      assert.equal(await page.locator('[data-conversation-col="app"]').isVisible(), false);
      assert.equal(await page.locator('[data-conversation-col="customer"]').isVisible(), true);

      await page.locator('[data-conversation-panel="both"]').click();
      await page.getByRole('button', { name: 'Previous turn' }).click();
      assert.equal(await page.locator('[data-conversation-snapshot]').getAttribute('data-conversation-snapshot'), '1');
      assert.ok((await page.locator('[data-app-manager-threads]').textContent()).includes('Unscheduled'));
      await page.close();
    }
  } finally {
    await browser.close();
    await server.close();
    await rm(stateDir, { recursive: true, force: true });
    if (savedLogin === undefined) delete process.env.VK_ADMIN_LOGIN;
    else process.env.VK_ADMIN_LOGIN = savedLogin;
    if (savedSecret === undefined) delete process.env.VK_ADMIN_SESSION_SECRET;
    else process.env.VK_ADMIN_SESSION_SECRET = savedSecret;
  }
});
