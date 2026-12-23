import {
  clipText,
  goalCountsAsDone,
  normalizeGoalEntry,
  normalizeOpenThreads,
} from './primitives.js';

function cleanList(arr, limit = 20, itemLen = 160) {
  if (!Array.isArray(arr)) return [];
  return arr
    .slice(0, limit)
    .map((item) => {
      if (typeof item === 'string') return clipText(item, itemLen);
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        return Object.fromEntries(
          Object.entries(item)
            .slice(0, 8)
            .map(([k, v]) => [
              clipText(String(k), 40),
              typeof v === 'boolean' || typeof v === 'number' ? v : clipText(String(v ?? ''), itemLen),
            ]),
        );
      }
      return null;
    })
    .filter(Boolean);
}

function cleanMap(obj, limit = 24, valLen = 180) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
  return Object.fromEntries(
    Object.entries(obj)
      .slice(0, limit)
      .map(([k, v]) => [clipText(String(k), 48), clipText(String(v ?? ''), valLen)])
      .filter(([k, v]) => k && v),
  );
}

function sanitizeGoalConfigSummary(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  if (raw.version !== undefined) out.version = raw.version;
  if (raw.vertical !== undefined) out.vertical = raw.vertical ? clipText(String(raw.vertical), 64) : null;
  if (raw.overlay !== undefined) out.overlay = raw.overlay ? clipText(String(raw.overlay), 64) : null;
  if (Array.isArray(raw.buckets)) {
    out.buckets = raw.buckets.slice(0, 16).map((b) => clipText(String(b), 64)).filter(Boolean);
  }
  if (Number.isInteger(raw.coreCount)) out.coreCount = raw.coreCount;
  if (Number.isInteger(raw.overlayCount)) out.overlayCount = raw.overlayCount;
  if (Array.isArray(raw.overlayIds)) {
    out.overlayIds = raw.overlayIds.slice(0, 32).map((id) => clipText(String(id), 80)).filter(Boolean);
  }
  if (Number.isInteger(raw.midRunCount)) out.midRunCount = raw.midRunCount;
  if (Array.isArray(raw.midRunIds)) {
    out.midRunIds = raw.midRunIds.slice(0, 24).map((id) => clipText(String(id), 80)).filter(Boolean);
  }
  if (Array.isArray(raw.pausedGoalIds)) {
    out.pausedGoalIds = raw.pausedGoalIds.slice(0, 24).map((id) => clipText(String(id), 80)).filter(Boolean);
  }
  if (Array.isArray(raw.prioritizedGoalIds)) {
    out.prioritizedGoalIds = raw.prioritizedGoalIds.slice(0, 24).map((id) => clipText(String(id), 80)).filter(Boolean);
  }
  return Object.keys(out).length ? out : null;
}

function sanitizeSentiment(raw) {
  if (raw == null) return null;
  if (typeof raw === 'string') {
    const s = clipText(raw, 40);
    return s || null;
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const label = clipText(String(raw.label || raw.level || ''), 40);
    const out = {};
    if (label) out.label = label;
    if (typeof raw.score === 'number' && Number.isFinite(raw.score)) out.score = raw.score;
    if (raw.note) out.note = clipText(String(raw.note), 160);
    return Object.keys(out).length ? out : null;
  }
  return null;
}

export function buildGenericAppManagerSnapshot({
  version = 1,
  turn = 0,
  status = undefined,
  stage = 'gathering',
  runningSummary = '',
  activeGoalId = undefined,
  activeField = null,
  activeLabel = null,
  openThreads = [],
  goals = undefined,
  goalConfig = undefined,
  coveredCount = undefined,
  totalCount = undefined,
  lastDecision = '',
  updatedAt = undefined,
  includeGoals = undefined,
  sortOpenThreads = false,
  extra = null,
} = {}) {
  const showGoals = includeGoals !== false && (Array.isArray(goals) || includeGoals === true);
  const normalizedGoals = showGoals && Array.isArray(goals)
    ? goals.map(normalizeGoalEntry).filter(Boolean)
    : null;
  const resolvedActiveGoalId =
    activeGoalId !== undefined
      ? (activeGoalId ? String(activeGoalId) : null)
      : showGoals
        ? (normalizedGoals?.find((g) => g.status === 'partial')?.id ||
            normalizedGoals?.find((g) => g.status === 'in_progress')?.id ||
            normalizedGoals?.find((g) => !goalCountsAsDone(g))?.id ||
            null)
        : undefined;

  const resolvedCovered = Number.isInteger(coveredCount)
    ? coveredCount
    : normalizedGoals
      ? normalizedGoals.filter(goalCountsAsDone).length
      : 0;
  const resolvedTotal = Number.isInteger(totalCount)
    ? totalCount
    : normalizedGoals
      ? normalizedGoals.length
      : 0;

  const snapshot = {
    version: Number.isInteger(version) ? version : 1,
    turn: Number.isInteger(turn) ? turn : 0,
    ...(status !== undefined ? { status: String(status) } : {}),
    stage: String(stage || 'gathering'),
    runningSummary: String(runningSummary || ''),
    ...(resolvedActiveGoalId !== undefined ? { activeGoalId: resolvedActiveGoalId } : {}),
    activeField: activeField ? String(activeField) : null,
    activeLabel: activeLabel ? String(activeLabel) : null,
    openThreads: normalizeOpenThreads(openThreads, { sort: sortOpenThreads }),
    ...(showGoals
      ? {
          goals: normalizedGoals || [],
          ...(goalConfig !== undefined ? { goalConfig } : {}),
        }
      : {}),
    coveredCount: resolvedCovered,
    totalCount: resolvedTotal,
    lastDecision: clipText(lastDecision || '', 240),
    updatedAt: clipText(String(updatedAt || new Date().toISOString()), 40),
  };

  if (extra && typeof extra === 'object' && !Array.isArray(extra)) {
    return { ...snapshot, ...extra };
  }
  return snapshot;
}

export function sanitizeCustomerManagerState(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const personaRaw = raw.persona && typeof raw.persona === 'object' && !Array.isArray(raw.persona)
    ? raw.persona
    : {};
  const persona = {
    name: clipText(String(personaRaw.name || raw.name || ''), 80),
    businessName: clipText(String(personaRaw.businessName || personaRaw.business || ''), 120),
    businessType: clipText(String(personaRaw.businessType || personaRaw.service || ''), 80),
    location: clipText(String(personaRaw.location || ''), 100),
    tone: clipText(String(personaRaw.tone || ''), 100),
    edgeCase: clipText(String(personaRaw.edgeCase || ''), 80),
    ...(personaRaw.role ? { role: clipText(String(personaRaw.role), 80) } : {}),
    ...(personaRaw.summary ? { summary: clipText(String(personaRaw.summary), 180) } : {}),
  };

  const out = {
    version: Number.isInteger(raw.version) ? raw.version : 1,
    turn: Number.isInteger(raw.turn) ? raw.turn : null,
    mode: clipText(String(raw.mode || 'llm'), 32),
    model: clipText(String(raw.model || ''), 80) || null,
    persona,
    disclosedFacts: cleanMap(raw.disclosedFacts),
    privateFacts: cleanMap(raw.privateFacts),
    goalChecklist: cleanList(raw.goalChecklist, 16, 140),
    pushback: cleanList(raw.pushback || raw.openPushbacks, 10, 160),
    lastDecision: clipText(String(raw.lastDecision || ''), 240),
    newlyDisclosed: cleanList(raw.newlyDisclosed, 12, 60),
    updatedAt: clipText(String(raw.updatedAt || new Date().toISOString()), 40),
  };

  if (Array.isArray(raw.goals)) {
    out.goals = raw.goals.slice(0, 24).map(normalizeGoalEntry).filter(Boolean);
  }
  if (Array.isArray(raw.openThreads)) {
    out.openThreads = normalizeOpenThreads(raw.openThreads, { limit: 20, sort: false });
  }
  if (raw.activeGoalId !== undefined) {
    out.activeGoalId = clipText(String(raw.activeGoalId || ''), 80) || null;
  }
  if (raw.activeLabel !== undefined) {
    out.activeLabel = clipText(String(raw.activeLabel || ''), 140) || null;
  }
  if (Array.isArray(raw.gripes)) {
    out.gripes = cleanList(raw.gripes, 16, 180);
  }
  if (raw.sentiment !== undefined) {
    out.sentiment = sanitizeSentiment(raw.sentiment);
  }
  if (raw.runningSummary !== undefined) {
    out.runningSummary = clipText(String(raw.runningSummary || ''), 500);
  }
  if (raw.goalConfig !== undefined) {
    out.goalConfig = sanitizeGoalConfigSummary(raw.goalConfig);
  }

  return out;
}

export function buildGenericCustomerManagerSnapshot(input = {}) {
  const base = sanitizeCustomerManagerState(input && typeof input === 'object' ? input : {}) || {
    version: 1,
    turn: null,
    mode: 'llm',
    model: null,
    persona: { name: '', businessName: '', businessType: '', location: '', tone: '', edgeCase: '' },
    disclosedFacts: {},
    privateFacts: {},
    goalChecklist: [],
    pushback: [],
    lastDecision: '',
    newlyDisclosed: [],
    updatedAt: new Date().toISOString(),
  };

  const goals = Array.isArray(base.goals)
    ? base.goals
    : base.goalChecklist.map(normalizeGoalEntry).filter(Boolean);

  const openThreads = Array.isArray(base.openThreads)
    ? base.openThreads
    : [];

  const activeGoal =
    (base.activeGoalId && goals.find((g) => g.id === base.activeGoalId)) ||
    goals.find((g) => g.status === 'in_progress') ||
    goals.find((g) => !goalCountsAsDone(g)) ||
    null;

  const activeGoalId =
    base.activeGoalId !== undefined
      ? base.activeGoalId
      : activeGoal?.id || null;

  const activeLabel =
    base.activeLabel !== undefined
      ? base.activeLabel
      : activeGoal?.label || null;

  return {
    ...base,
    goals,
    openThreads,
    activeGoalId,
    activeLabel,
    gripes: Array.isArray(base.gripes) ? base.gripes : [],
    sentiment: base.sentiment !== undefined ? base.sentiment : null,
    runningSummary: typeof base.runningSummary === 'string' ? base.runningSummary : '',
    goalConfig: base.goalConfig !== undefined ? base.goalConfig : null,
  };
}

function matchesSpeaker(speaker, target) {
  if (!speaker) return false;
  if (Array.isArray(target)) return target.includes(speaker);
  return speaker === target;
}

export function buildGenericManagerTimeline({
  turns = [],
  latestApp = null,
  latestCustomer = null,
  appSpeaker = ['APP', 'ASSISTANT'],
  customerSpeaker = ['OWNER', 'CUSTOMER', 'USER'],
  normalizeApp = null,
  normalizeCustomer = null,
  messageMaxLen = 220,
  extra = null,
} = {}) {
  const outTurns = [];
  const normApp = (snap, row) => (snap ? (normalizeApp ? normalizeApp(snap, row) : snap) : null);
  const normCustomer = (snap, row) => (snap ? (normalizeCustomer ? normalizeCustomer(snap, row) : snap) : null);

  const fallbackApp = normApp(latestApp, null);
  const fallbackCustomer = normCustomer(latestCustomer, null);
  let latestAppSeen = null;
  let latestCustomerSeen = null;

  for (const row of Array.isArray(turns) ? turns : []) {
    if (!row || typeof row !== 'object') continue;
    const isCustTurn = matchesSpeaker(row.speaker, customerSpeaker);
    const isAppTurn = matchesSpeaker(row.speaker, appSpeaker);

    if (isCustTurn && row.customerManager) {
      latestCustomerSeen = normCustomer(row.customerManager, row);
    }
    if (isAppTurn && row.appManager) {
      latestAppSeen = normApp(row.appManager, row);
    }
    if (row.appManager || row.customerManager) {
      const appManager = row.appManager ? normApp(row.appManager, row) : (latestAppSeen || null);
      const customerManager = row.customerManager ? normCustomer(row.customerManager, row) : (latestCustomerSeen || null);
      const servedGoalId =
        row.servedGoalId ||
        row.goalId ||
        (isCustTurn
          ? (customerManager?.activeGoalId || appManager?.activeGoalId || null)
          : (appManager?.activeGoalId || customerManager?.activeGoalId || null));
      outTurns.push({
        turn: row.t ?? row.turn ?? null,
        at: row.at || null,
        speaker: row.speaker ?? null,
        message: clipText(row.text ?? row.message ?? '', messageMaxLen),
        appManager,
        customerManager,
        ...(servedGoalId ? { activeGoalId: servedGoalId } : {}),
      });
    }
  }

  return {
    app: latestAppSeen || fallbackApp || null,
    customer: latestCustomerSeen || fallbackCustomer || null,
    turns: outTurns,
    ...(extra && typeof extra === 'object' && !Array.isArray(extra) ? extra : {}),
  };
}
