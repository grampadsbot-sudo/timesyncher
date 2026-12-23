import { readFileSync } from 'node:fs';
import {
  GOAL_STATUSES,
  buildGenericAppManagerSnapshot,
  buildOpenThread,
  clipText,
  createGoalConfigResolver,
  goalCountsAsDone,
  isManagerEnabled,
  normalizeOpenThreads,
  selectNextGoalGap,
} from '../../lib/shared/conversation-manager/index.js';
import { extractVkTravelerSignals } from './vk-conversation-manager-eval.mjs';
import {
  buildVkConversationManagerTimeline,
  buildVkCustomerManagerFromEval,
} from './vk-customer-conversation-manager.mjs';
import {
  saveAppConversationManagerArtifact,
  saveCustomerConversationManagerArtifact,
  vkAdminStorage,
} from './vk-admin-review-storage.mjs';

export { buildVkConversationManagerTimeline };

export const VK_CONVERSATION_MANAGER_ENV = 'VK_CONVERSATION_MANAGER_ENABLED';

const RAW_VK_GOAL_CONFIG = JSON.parse(
  readFileSync(new URL('../../config/vk-goal-config.json', import.meta.url), 'utf8'),
);

const VK_GOAL_RESOLVER = createGoalConfigResolver(RAW_VK_GOAL_CONFIG, {
  resolvePackIds: (ctx) => {
    if (!ctx || typeof ctx !== 'object') return [];
    const overrides = ctx.goalOverrides || ctx.metadata?.goalOverrides;
    return overrides?.packIds || [];
  },
  resolveMatchText: () => [],
});

const DONE_WHEN_BY_ID = new Map();
const LABEL_BY_ID = new Map();
for (const bucket of Object.values(RAW_VK_GOAL_CONFIG.core_buckets || {})) {
  for (const goal of bucket?.goals || []) {
    if (goal?.id) {
      DONE_WHEN_BY_ID.set(goal.id, String(goal.done_when || goal.goal || ''));
      if (goal.label) LABEL_BY_ID.set(goal.id, String(goal.label));
    }
  }
}
for (const overlay of Object.values(RAW_VK_GOAL_CONFIG.overlays || {})) {
  for (const goals of Object.values(overlay?.buckets || {})) {
    for (const goal of goals || []) {
      if (goal?.id) {
        DONE_WHEN_BY_ID.set(goal.id, String(goal.done_when || goal.goal || ''));
        if (goal.label) LABEL_BY_ID.set(goal.id, String(goal.label));
      }
    }
  }
}

export function loadVkGoalConfig() {
  return VK_GOAL_RESOLVER.loadGoalConfig();
}

export function resolveVkGoalConfig(trip = null, overrides = null) {
  const tripOverrides = trip?.metadata?.goalOverrides && typeof trip.metadata.goalOverrides === 'object'
    ? trip.metadata.goalOverrides
    : null;
  const effective = overrides || tripOverrides || null;
  return VK_GOAL_RESOLVER.resolveActiveGoalConfig(trip || {}, effective);
}

export function isVkConversationManagerEnabled(state = null, { env = process.env } = {}) {
  return isManagerEnabled(state, {
    env,
    envVar: VK_CONVERSATION_MANAGER_ENV,
    experimentKey: 'conversationManager',
    defaultEnabled: true,
    allowSyntheticExperiment: true,
  });
}

function goalStatusFor(goalId, signals) {
  const { gaps } = signals;
  if (goalId === 'destination_and_anchor') return signals.hasDestination ? 'done' : (signals.currentMatches.has(goalId) ? 'in_progress' : 'pending');
  if (goalId === 'dates_and_length') return signals.hasDates ? 'done' : (signals.currentMatches.has(goalId) ? 'in_progress' : 'pending');
  if (goalId === 'travelers_and_party') return signals.hasParty ? 'done' : (signals.currentMatches.has(goalId) ? 'in_progress' : 'pending');
  if (goalId === 'must_dos_and_vibe') return signals.hasMustDos ? 'done' : (signals.currentMatches.has(goalId) ? 'in_progress' : 'pending');
  if (goalId === 'pace_and_rhythm') return signals.hasPace ? 'done' : (signals.currentMatches.has(goalId) ? 'in_progress' : 'pending');
  if (goalId === 'stay_and_neighborhood') return signals.hasLodging ? 'done' : (signals.currentMatches.has(goalId) ? 'in_progress' : 'pending');
  if (goalId === 'food_and_diet') return signals.hasFood ? 'done' : (signals.currentMatches.has(goalId) ? 'in_progress' : 'pending');
  if (goalId === 'budget_and_transport') return signals.hasBudgetTransport ? 'done' : (signals.currentMatches.has(goalId) ? 'in_progress' : 'pending');
  if (goalId === 'day_by_day_coverage') {
    if (!gaps.totalDays) return 'pending';
    if (gaps.blankDays.length === 0 && gaps.overloadedDays.length === 0 && gaps.hasSavedItinerary) return 'done';
    if (gaps.hasSavedItinerary || signals.currentMatches.has(goalId)) return 'in_progress';
    return 'pending';
  }
  if (goalId === 'unscheduled_and_conflicts') {
    const hasConflicts = gaps.unscheduledItems.length > 0 || gaps.overlappingConflicts.length > 0 || gaps.missingBookingWindows.length > 0;
    if (hasConflicts) return 'in_progress';
    if (gaps.hasSavedItinerary) return 'done';
    return 'pending';
  }
  return signals.currentMatches.has(goalId) ? 'in_progress' : 'pending';
}

function buildVkOpenThreads(signals, goals) {
  const threads = [];
  const { gaps } = signals;

  if (gaps.overlappingConflicts.length) {
    const first = gaps.overlappingConflicts[0];
    threads.push(buildOpenThread({
      id: `conflict:${first.day}`,
      label: `Overlapping times on ${first.day}: ${first.items.join(' & ')} (${first.time})`,
      status: 'active',
      priority: 95,
      goalId: 'unscheduled_and_conflicts',
      field: 'time_conflicts',
    }));
  }
  if (gaps.unscheduledItems.length) {
    const titles = gaps.unscheduledItems.slice(0, 3).map((item) => item.title).join(', ');
    const more = gaps.unscheduledItems.length > 3 ? ` (+${gaps.unscheduledItems.length - 3} more)` : '';
    threads.push(buildOpenThread({
      id: 'gap:unscheduled_items',
      label: `Unscheduled saved item${gaps.unscheduledItems.length === 1 ? '' : 's'}: ${titles}${more}`,
      status: 'open',
      priority: 85,
      goalId: 'unscheduled_and_conflicts',
      field: 'unscheduled_items',
    }));
  }
  if (gaps.missingBookingWindows.length) {
    const titles = gaps.missingBookingWindows.slice(0, 2).map((item) => item.title).join(', ');
    threads.push(buildOpenThread({
      id: 'gap:booking_windows',
      label: `Missing booking window: ${titles}`,
      status: 'open',
      priority: 80,
      goalId: 'unscheduled_and_conflicts',
      field: 'booking_windows',
    }));
  }
  if (gaps.blankDays.length) {
    const sample = gaps.blankDays.slice(0, 3).join(', ');
    threads.push(buildOpenThread({
      id: 'gap:blank_days',
      label: `Blank vacation day${gaps.blankDays.length === 1 ? '' : 's'} with no items: ${sample}`,
      status: 'open',
      priority: 75,
      goalId: 'day_by_day_coverage',
      field: 'day_coverage',
    }));
  }
  if (gaps.overloadedDays.length) {
    const first = gaps.overloadedDays[0];
    threads.push(buildOpenThread({
      id: `gap:overloaded:${first.day}`,
      label: `Heavily packed day ${first.day} (${first.count} items — check transit/pace)`,
      status: 'open',
      priority: 70,
      goalId: 'day_by_day_coverage',
      field: 'day_coverage',
    }));
  }
  for (const ask of signals.openAsks.slice(0, 4)) {
    threads.push(buildOpenThread({
      id: `ask:${ask.id || clipText(ask.text, 30)}`,
      label: clipText(ask.text || 'Open traveler ask', 160),
      status: 'open',
      priority: 65,
    }));
  }
  for (const goal of goals) {
    if (goalCountsAsDone(goal) || goal.bucket !== 'trip_frame') continue;
    threads.push(buildOpenThread({
      id: `missing:${goal.id}`,
      label: `Confirm ${goal.label.toLowerCase()}`,
      status: goal.status === 'partial' || goal.status === 'in_progress' ? 'active' : 'open',
      priority: 90,
      goalId: goal.id,
      field: goal.fields?.[0] || goal.id,
    }));
  }
  return normalizeOpenThreads(threads, { limit: 12, sort: true, includeResolved: false });
}

function buildAppGuidance({ selection, activeConfig, signals, goals }) {
  if (selection.stopRecommended) {
    return 'Conversation guidance: the traveler signaled they want to wrap up. Do not ask more intake questions; confirm what is saved and leave the door open.';
  }
  const activeGoal = selection.goal;
  if (!activeGoal) {
    return 'Conversation guidance: core itinerary goals are covered. Focus purely on answering the traveler’s request naturally.';
  }
  const selectedGuidance = VK_GOAL_RESOLVER.selectGoalGuidanceForTurn({
    context: activeConfig,
    primaryField: selection.field,
    activeGoalId: activeGoal.id,
  });
  const parts = [
    'Conversation guidance (north star: help build a realistic, personalized itinerary without form-like interrogation; treat flexible/no-preference answers as done):',
    `Active focus: ${activeGoal.label} (${activeGoal.id}).`,
  ];
  if (selectedGuidance.text) parts.push(selectedGuidance.text);
  if (selection.reason === 'partial_goal') {
    const reasonBit = activeGoal.adequacyReason ? ` Missing detail: ${activeGoal.adequacyReason}.` : '';
    const priorBit = activeGoal.lastQuestion ? ` Avoid repeating verbatim: "${activeGoal.lastQuestion}".` : '';
    parts.push(`Previous answer for ${activeGoal.label} was partial; reframe from a different angle.${reasonBit}${priorBit}`);
  }
  const { gaps } = signals;
  if (activeGoal.id === 'unscheduled_and_conflicts') {
    if (gaps.overlappingConflicts.length) {
      const c = gaps.overlappingConflicts[0];
      parts.push(`Concrete conflict to mention naturally if helpful: ${c.items.join(' and ')} overlap on ${c.day} (${c.time}).`);
    } else if (gaps.unscheduledItems.length) {
      const list = gaps.unscheduledItems.slice(0, 3).map((item) => item.title).join(', ');
      parts.push(`Unscheduled saved item(s) to help place: ${list}.`);
    }
  } else if (activeGoal.id === 'day_by_day_coverage' && gaps.blankDays.length) {
    parts.push(`Open day(s) without scheduled stops yet: ${gaps.blankDays.slice(0, 3).join(', ')}.`);
  }
  const doneCount = goals.filter(goalCountsAsDone).length;
  parts.push(`Progress: ${doneCount}/${goals.length} goals covered. Answer the traveler’s message directly first; ask at most one natural follow-up question only when it shapes a real choice.`);
  return parts.join(' ');
}

export function evaluateVkAppConversationManager({
  trip = null,
  tripStateRevision = null,
  savedItems = [],
  priorTurns = [],
  customerTurn = '',
  turnNumber = 1,
  env = process.env,
  sessionState = null,
  now = new Date().toISOString(),
} = {}) {
  const enabled = isVkConversationManagerEnabled(sessionState, { env });
  const tripOverrides = trip?.metadata?.goalOverrides && typeof trip.metadata.goalOverrides === 'object'
    ? trip.metadata.goalOverrides
    : null;
  const activeConfig = resolveVkGoalConfig(trip, tripOverrides);
  const signals = extractVkTravelerSignals({ trip, tripStateRevision, savedItems, priorTurns, customerTurn });

  const goalPatches = tripOverrides?.goals && typeof tripOverrides.goals === 'object' && !Array.isArray(tripOverrides.goals)
    ? tripOverrides.goals
    : null;
  const rawAddedById = new Map();
  for (const list of [tripOverrides?.addGoals, tripOverrides?.addedGoals, tripOverrides?.midRunGoals]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (item && typeof item === 'object' && item.id) rawAddedById.set(String(item.id).trim(), item);
    }
  }

  const goals = activeConfig.allGoals.map((cfgGoal) => {
    const addedRaw = rawAddedById.get(cfgGoal.id) || null;
    const patchRaw = goalPatches?.[cfgGoal.id] && typeof goalPatches[cfgGoal.id] === 'object' && !Array.isArray(goalPatches[cfgGoal.id])
      ? goalPatches[cfgGoal.id]
      : null;
    const meta = addedRaw || patchRaw ? { ...(addedRaw || {}), ...(patchRaw || {}) } : null;
    const rawMetaStatus = meta?.status ? String(meta.status).trim().toLowerCase() : '';
    const status = GOAL_STATUSES.includes(rawMetaStatus) ? rawMetaStatus : goalStatusFor(cfgGoal.id, signals);
    const doneWhen = DONE_WHEN_BY_ID.get(cfgGoal.id) || cfgGoal.goal;
    const entry = {
      id: cfgGoal.id,
      label: LABEL_BY_ID.get(cfgGoal.id) || cfgGoal.goal,
      status,
      doneWhen,
      bucket: cfgGoal.bucket,
      source: cfgGoal.source,
      fields: [...cfgGoal.fields],
    };
    if (typeof cfgGoal.priority === 'number') entry.priority = cfgGoal.priority;
    if (meta) {
      const rawReason = meta.adequacyReason ?? meta.adequacy_reason;
      if (rawReason) entry.adequacyReason = rawReason;
      if (Number.isInteger(meta.attempts) && meta.attempts >= 0) entry.attempts = meta.attempts;
      if (Number.isInteger(meta.maxAttempts) && meta.maxAttempts > 0) entry.maxAttempts = meta.maxAttempts;
      if (meta.targetField) entry.targetField = meta.targetField;
      if (meta.lastQuestion) entry.lastQuestion = meta.lastQuestion;
    }
    return entry;
  });

  const openThreads = buildVkOpenThreads(signals, goals);
  const goalFieldMap = Object.fromEntries(goals.map((g) => [g.id, g.fields || []]));
  const missingFields = [];
  for (const g of goals) {
    if (!goalCountsAsDone(g)) {
      for (const f of g.fields || []) {
        if (!missingFields.includes(f)) missingFields.push(f);
      }
    }
  }
  const selection = selectNextGoalGap({
    goals,
    missingFields,
    openThreads,
    goalFieldMap,
    goalOrder: goals.map((g) => g.id),
    engagement: signals.stopRequested ? { wantsToStop: true, shouldMoveToReadback: true } : null,
    goalOverrides: tripOverrides,
    preferInProgress: true,
  });

  const activeGoal = selection.goal || null;
  const activeGoalId = selection.goalId || null;
  const activeField = selection.field || null;
  const activeLabel = activeGoal?.label || null;
  const coveredCount = goals.filter(goalCountsAsDone).length;
  const totalCount = goals.length;
  const stage = selection.stopRecommended
    ? 'wrap_up'
    : (coveredCount === totalCount && totalCount > 0 ? 'complete' : (signals.gaps.hasSavedItinerary ? 'refining' : 'planning'));

  const summaryBits = [];
  if (signals.destination) summaryBits.push(`Destination: ${signals.destination}`);
  if (signals.startDate || signals.endDate) summaryBits.push(`Dates: ${[signals.startDate, signals.endDate].filter(Boolean).join(' to ')}`);
  if (signals.gaps.unscheduledItems.length) summaryBits.push(`${signals.gaps.unscheduledItems.length} unscheduled item(s)`);
  if (signals.gaps.overlappingConflicts.length) summaryBits.push(`${signals.gaps.overlappingConflicts.length} time overlap(s)`);
  if (signals.gaps.blankDays.length) summaryBits.push(`${signals.gaps.blankDays.length} blank day(s)`);
  summaryBits.push(`${coveredCount}/${totalCount} goals covered`);

  const lastDecision = selection.stopRecommended
    ? 'Traveler signaled wrap-up; stop asking intake questions.'
    : activeGoal
      ? `Advance ${activeGoal.label} (${selection.reason}${selection.field ? `: ${selection.field}` : ''})`
      : 'All active itinerary goals covered.';

  const snapshot = buildGenericAppManagerSnapshot({
    version: 1,
    turn: Number.isInteger(turnNumber) && turnNumber > 0 ? turnNumber : 1,
    stage,
    runningSummary: summaryBits.join(' · '),
    activeGoalId,
    activeField,
    activeLabel,
    openThreads,
    goals,
    goalConfig: activeConfig.summary,
    coveredCount,
    totalCount,
    lastDecision,
    updatedAt: now,
    includeGoals: true,
    sortOpenThreads: true,
  });

  return {
    enabled,
    snapshot,
    guidance: enabled ? buildAppGuidance({ selection, activeConfig, signals, goals }) : '',
    activeGoalId,
    activeField,
    activeLabel,
    gaps: signals.gaps,
    signals,
    activeConfig,
  };
}

export function buildVkCustomerConversationManager({
  trip = null,
  session = null,
  tripStateRevision = null,
  savedItems = [],
  priorTurns = [],
  customerTurn = '',
  turnNumber = 1,
  turnId = null,
  incomingCustomerManager = null,
  appEvaluation = null,
  now = new Date().toISOString(),
} = {}) {
  const sameTurn = !String(customerTurn || '').trim() || String(customerTurn || '').trim() === appEvaluation?.signals?.currentText;
  const evaluation = (appEvaluation && sameTurn) ? appEvaluation : evaluateVkAppConversationManager({
    trip, tripStateRevision, savedItems, priorTurns, customerTurn, turnNumber, now,
  });
  return buildVkCustomerManagerFromEval({
    session,
    turnNumber,
    turnId,
    incomingCustomerManager,
    evaluation,
    now,
  });
}

async function loadSavedItemsSafe(db, tripId) {
  if (!db || !tripId) return [];
  try {
    const rows = await db`
      select id, title, category, starts_at, ends_at, metadata
      from trip_things
      where trip_id = ${tripId}
    `;
    return Array.isArray(rows) ? rows : [];
  } catch (error) {
    return error ? [] : [];
  }
}

export async function runVkConversationManagersForTurn({
  db = null,
  trip = null,
  session = null,
  body = null,
  tripStateRevision = null,
  priorTurns = [],
  requestText = '',
  customerTurnNumber = 1,
  customerTurnId = null,
  env = process.env,
  store = null,
} = {}) {
  const isSynthetic = Boolean(
    trip?.metadata?.harnessTag || trip?.metadata?.synthetic || session?.metadata?.synthetic || body?.synthetic,
  );
  const sessionState = {
    synthetic: isSynthetic,
    experiments: trip?.metadata?.experiments || session?.metadata?.experiments || body?.experiments || null,
  };
  if (!isVkConversationManagerEnabled(sessionState, { env })) {
    return { enabled: false, guidance: '', appSnapshot: null, customerSnapshot: null };
  }

  const savedItems = await loadSavedItemsSafe(db, trip?.id);
  const now = new Date().toISOString();
  const appEval = evaluateVkAppConversationManager({
    trip,
    tripStateRevision,
    savedItems,
    priorTurns,
    customerTurn: requestText,
    turnNumber: customerTurnNumber,
    env,
    sessionState,
    now,
  });
  const appSnapshot = {
    ...appEval.snapshot,
    ...(customerTurnId ? { turnId: customerTurnId } : {}),
  };
  const incomingCustomerManager = body?.customerManager || body?.customer_manager || null;
  const customerSnapshot = buildVkCustomerConversationManager({
    trip,
    session,
    tripStateRevision,
    savedItems,
    priorTurns,
    customerTurn: requestText,
    turnNumber: customerTurnNumber,
    turnId: customerTurnId,
    incomingCustomerManager,
    appEvaluation: appEval,
    now,
  });

  if (trip?.id) {
    try {
      const targetStore = store || vkAdminStorage(env);
      await Promise.all([
        saveAppConversationManagerArtifact(targetStore, trip.id, appSnapshot),
        saveCustomerConversationManagerArtifact(targetStore, trip.id, customerSnapshot),
      ]);
    } catch (error) {
      console.error('vk_conversation_manager_persist_failed', String(error?.message || error));
    }
  }

  return {
    enabled: true,
    guidance: appEval.guidance,
    appSnapshot,
    customerSnapshot,
  };
}
