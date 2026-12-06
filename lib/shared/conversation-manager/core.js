// Shared, zero-dependency Conversation Manager core primitives usable across
// apps (both App Conversation Manager and Customer Conversation Manager).
// Pure ESM: zero network calls, zero environment reads, zero app-specific literals.

export const GOAL_STATUSES = Object.freeze([
  'pending',
  'in_progress',
  'done',
  'deferred',
  'not_applicable',
]);

export const THREAD_STATUSES = Object.freeze([
  'active',
  'open',
  'deferred',
  'resolved',
]);

const GOAL_STATUS_SET = new Set(GOAL_STATUSES);
const THREAD_STATUS_RANK = Object.freeze({
  active: 0,
  open: 1,
  deferred: 2,
  resolved: 3,
});

const TRUTHY_ENV_RE = /^(1|true|yes|on)$/i;
const FALSY_ENV_RE = /^(0|false|no|off)$/i;

export function clipText(text, maxLen = 180) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!Number.isInteger(maxLen) || maxLen <= 0) return s;
  return s.length > maxLen ? `${s.slice(0, maxLen - 1).trim()}…` : s;
}

// Feature flag / setting gate.
// Precedence:
//   (a) Per-session experiment boolean `state.experiments[experimentKey]`,
//       honored ONLY when `allowSyntheticExperiment` is true and the session
//       is synthetic / customer_test / testSession (never real customers).
//   (b) Explicit environment override `env[envVar]` (`1`/`true`/`yes`/`on` -> ON;
//       `0`/`false`/`no`/`off` -> OFF).
//   (c) `defaultEnabled` fallback (`false` by default; apps that run the manager
//       on live customer chats can pass `defaultEnabled: true` with an env kill switch).
export function isManagerEnabled(
  state,
  {
    env = null,
    envVar = '',
    experimentKey = '',
    defaultEnabled = false,
    allowSyntheticExperiment = true,
  } = {},
) {
  const isSyntheticSession = Boolean(
    state?.synthetic || state?.customer_test || state?.testSession,
  );
  if (
    allowSyntheticExperiment &&
    isSyntheticSession &&
    experimentKey &&
    typeof state?.experiments?.[experimentKey] === 'boolean'
  ) {
    return state.experiments[experimentKey];
  }
  if (envVar && env && typeof env === 'object') {
    const raw = String(env[envVar] ?? '').trim();
    if (TRUTHY_ENV_RE.test(raw)) return true;
    if (FALSY_ENV_RE.test(raw)) return false;
  }
  return Boolean(defaultEnabled);
}

export function goalCountsAsDone(goal) {
  const status = typeof goal === 'string' ? goal : goal?.status;
  return status === 'done' || status === 'deferred' || status === 'not_applicable';
}

export function normalizeGoalEntry(raw) {
  if (!raw) return null;
  if (typeof raw === 'string') {
    const id = clipText(raw, 80);
    if (!id) return null;
    return { id, label: id, status: 'pending', doneWhen: '' };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rawStatus = String(raw.status || 'pending').trim().toLowerCase();
  const status = GOAL_STATUS_SET.has(rawStatus) ? rawStatus : 'pending';
  const entry = {
    id: String(raw.id || ''),
    label: String(raw.label || raw.goal || raw.id || ''),
    status,
    doneWhen: String(raw.doneWhen ?? raw.done_when ?? ''),
  };
  if (raw.bucket) entry.bucket = String(raw.bucket);
  if (raw.source) entry.source = String(raw.source);
  if (typeof raw.priority === 'number' && Number.isFinite(raw.priority)) entry.priority = raw.priority;
  if (typeof raw.paused === 'boolean') entry.paused = raw.paused;
  if (typeof raw.conditional === 'boolean') entry.conditional = raw.conditional;
  if (raw.notes) entry.notes = clipText(String(raw.notes), 200);
  if (Array.isArray(raw.fields) && raw.fields.length) {
    entry.fields = raw.fields.map((f) => String(f || '').trim()).filter(Boolean);
  }
  return entry;
}

export function buildOpenThread(input = {}) {
  if (typeof input === 'string') {
    const text = clipText(input, 200);
    if (!text) return null;
    return { id: clipText(text, 80), label: text, status: 'open' };
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const id = clipText(String(input.id || ''), 80);
  const label = clipText(String(input.label || id), 200);
  if (!id && !label) return null;
  const rawStatus = String(input.status || 'open').trim().toLowerCase();
  const status = rawStatus in THREAD_STATUS_RANK ? rawStatus : 'open';
  const thread = {
    id: id || clipText(label, 80),
    label: label || id,
    status,
  };
  if (typeof input.priority === 'number' && Number.isFinite(input.priority)) {
    thread.priority = input.priority;
  }
  if (input.goalId) thread.goalId = clipText(String(input.goalId), 80);
  if (input.field) thread.field = clipText(String(input.field), 80);
  return thread;
}

export function normalizeOpenThreads(
  threads,
  { limit = 20, sort = true, includeResolved = false } = {},
) {
  if (!Array.isArray(threads)) return [];
  const byId = new Map();
  const ordered = [];
  for (const raw of threads) {
    const t = buildOpenThread(raw);
    if (!t) continue;
    if (!includeResolved && t.status === 'resolved') continue;
    if (byId.has(t.id)) {
      const prev = byId.get(t.id);
      const prevRank = THREAD_STATUS_RANK[prev.status] ?? 99;
      const nextRank = THREAD_STATUS_RANK[t.status] ?? 99;
      if (nextRank < prevRank) {
        const idx = ordered.indexOf(prev);
        if (idx >= 0) ordered[idx] = t;
        byId.set(t.id, t);
      }
      continue;
    }
    byId.set(t.id, t);
    ordered.push(t);
  }
  const finalList = sort
    ? ordered
        .map((t, index) => ({ t, index }))
        .sort((a, b) => {
          const ra = THREAD_STATUS_RANK[a.t.status] ?? 99;
          const rb = THREAD_STATUS_RANK[b.t.status] ?? 99;
          if (ra !== rb) return ra - rb;
          const pa = typeof a.t.priority === 'number' ? a.t.priority : 0;
          const pb = typeof b.t.priority === 'number' ? b.t.priority : 0;
          if (pa !== pb) return pb - pa;
          return a.index - b.index;
        })
        .map(({ t }) => t)
    : ordered;
  return Number.isInteger(limit) && limit > 0 ? finalList.slice(0, limit) : finalList;
}

function toIdList(val) {
  if (Array.isArray(val)) return val.map((v) => String(v || '').trim()).filter(Boolean);
  if (typeof val === 'string' && val.trim()) return [val.trim()];
  return [];
}

// Generic next-gap / next-question selector: picks the highest-priority unmet
// goal + target gap/field without form interrogation, keeping in-progress goals
// grouped and respecting mid-run goal overrides (add, pause, prioritize).
export function selectNextGoalGap({
  goals = [],
  missingFields = [],
  deferredFields = [],
  openThreads = [],
  goalFieldMap = {},
  goalOrder = null,
  engagement = null,
  goalOverrides = null,
  midRunGoals = null,
  skipGoalIds = [],
  deprioritizeFields = [],
  preferInProgress = true,
  prerequisites = null,
} = {}) {
  if (engagement?.shouldMoveToReadback || engagement?.wantsToStop) {
    return {
      goal: null,
      goalId: null,
      field: null,
      thread: null,
      reason: 'wrap_up',
      stopRecommended: true,
    };
  }

  const overrides = goalOverrides && typeof goalOverrides === 'object' ? goalOverrides : {};
  const pauseSet = new Set([
    ...toIdList(overrides.pauseGoalIds),
    ...toIdList(overrides.pausedGoalIds),
    ...toIdList(overrides.paused),
    ...toIdList(skipGoalIds),
  ]);
  const prioritizeIds = [
    ...new Set([
      ...toIdList(overrides.prioritizeGoalIds),
      ...toIdList(overrides.priorityGoalIds),
      ...toIdList(overrides.prioritized),
    ]),
  ];
  const goalPatches =
    overrides.goals && typeof overrides.goals === 'object' && !Array.isArray(overrides.goals)
      ? overrides.goals
      : null;
  if (goalPatches) {
    for (const [gid, patch] of Object.entries(goalPatches)) {
      if (!patch || typeof patch !== 'object') continue;
      if (patch.paused === true) pauseSet.add(gid);
      if (
        (patch.prioritized === true || (typeof patch.priority === 'number' && patch.priority > 0)) &&
        !prioritizeIds.includes(gid)
      ) {
        prioritizeIds.push(gid);
      }
    }
  }

  const normalizedGoals = [];
  const seenIds = new Set();
  const pushGoal = (raw) => {
    const g = normalizeGoalEntry(raw);
    if (!g || !g.id || seenIds.has(g.id)) return;
    seenIds.add(g.id);
    if (g.paused === true) pauseSet.add(g.id);
    normalizedGoals.push(g);
  };

  for (const raw of Array.isArray(goals) ? goals : []) pushGoal(raw);
  const addedRaw = [
    ...(Array.isArray(midRunGoals) ? midRunGoals : []),
    ...(Array.isArray(overrides.addGoals) ? overrides.addGoals : []),
    ...(Array.isArray(overrides.addedGoals) ? overrides.addedGoals : []),
    ...(Array.isArray(overrides.midRunGoals) ? overrides.midRunGoals : []),
  ];
  for (const raw of addedRaw) pushGoal(raw);

  const effectiveFieldMap = { ...(goalFieldMap && typeof goalFieldMap === 'object' ? goalFieldMap : {}) };
  for (const g of normalizedGoals) {
    if (Array.isArray(g.fields) && g.fields.length && !effectiveFieldMap[g.id]) {
      effectiveFieldMap[g.id] = g.fields;
    }
  }

  const prioritizeRank = new Map(prioritizeIds.map((id, i) => [id, i]));
  const explicitOrder = Array.isArray(goalOrder) && goalOrder.length
    ? new Map(goalOrder.map((id, i) => [String(id), i]))
    : null;

  const activeGoals = normalizedGoals
    .filter((g) => !pauseSet.has(g.id) && !goalCountsAsDone(g))
    .map((g, index) => ({ g, index }))
    .sort((a, b) => {
      const pa = prioritizeRank.has(a.g.id) ? prioritizeRank.get(a.g.id) : Number.POSITIVE_INFINITY;
      const pb = prioritizeRank.has(b.g.id) ? prioritizeRank.get(b.g.id) : Number.POSITIVE_INFINITY;
      if (pa !== pb) return pa - pb;
      if (explicitOrder) {
        const oa = explicitOrder.has(a.g.id) ? explicitOrder.get(a.g.id) : Number.POSITIVE_INFINITY;
        const ob = explicitOrder.has(b.g.id) ? explicitOrder.get(b.g.id) : Number.POSITIVE_INFINITY;
        if (oa !== ob) return oa - ob;
      }
      const ga = typeof a.g.priority === 'number' ? a.g.priority : 0;
      const gb = typeof b.g.priority === 'number' ? b.g.priority : 0;
      if (ga !== gb) return gb - ga;
      return a.index - b.index;
    })
    .map(({ g }) => g);

  const missingList = Array.isArray(missingFields)
    ? missingFields.map((f) => String(f || '').trim()).filter(Boolean)
    : [];
  const deferredSet = new Set(toIdList(deferredFields));
  const deprioritizeSet = new Set(toIdList(deprioritizeFields));
  const fresh = missingList.filter((f) => !deferredSet.has(f));
  const primaryPool = fresh.filter((f) => !deprioritizeSet.has(f));
  const candidatePool = primaryPool.length ? primaryPool : fresh.length ? fresh : missingList;
  const candidateSet = new Set(candidatePool);

  const normalizedThreads = normalizeOpenThreads(openThreads, { sort: true, includeResolved: false });
  const matchThreadFor = (goalId, field) => (
    normalizedThreads.find((t) => (goalId && t.goalId === goalId) || (field && t.field === field)) || null
  );

  const pickFieldForGoal = (goal) => {
    const fields = Array.isArray(effectiveFieldMap[goal.id]) ? effectiveFieldMap[goal.id] : [];
    const candidate = fields.find((f) => candidateSet.has(f)) || null;
    if (!candidate) return null;
    if (prerequisites && Array.isArray(prerequisites[candidate])) {
      const prereq = prerequisites[candidate].find((p) => candidateSet.has(p));
      if (prereq) return prereq;
    }
    return candidate;
  };

  // 1. Explicitly prioritized unmet goals come first (whether field-backed or goal-only).
  for (const goal of activeGoals) {
    if (!prioritizeRank.has(goal.id)) continue;
    const field = pickFieldForGoal(goal);
    if (field || !candidatePool.length || !Array.isArray(effectiveFieldMap[goal.id])) {
      return {
        goal,
        goalId: goal.id,
        field,
        thread: matchThreadFor(goal.id, field),
        reason: 'prioritized_goal',
        stopRecommended: false,
      };
    }
  }

  // 2. Stay on an in-progress goal that still has an open gap so related topics
  //    stay grouped instead of jumping around like a form.
  if (preferInProgress) {
    for (const goal of activeGoals) {
      if (goal.status !== 'in_progress') continue;
      const field = pickFieldForGoal(goal);
      if (field) {
        return {
          goal,
          goalId: goal.id,
          field,
          thread: matchThreadFor(goal.id, field),
          reason: 'in_progress_goal',
          stopRecommended: false,
        };
      }
    }
  }

  // 3. Pick from the highest-priority unmet goal with a candidate field.
  for (const goal of activeGoals) {
    const field = pickFieldForGoal(goal);
    if (field) {
      return {
        goal,
        goalId: goal.id,
        field,
        thread: matchThreadFor(goal.id, field),
        reason: 'next_unmet_goal',
        stopRecommended: false,
      };
    }
  }

  // 4. Active/open thread (for apps whose conversation manager works via threads
  //    or goals without a rigid intake field map).
  const activeThread = normalizedThreads.find((t) => {
    if (t.status !== 'active' && t.status !== 'open') return false;
    if (t.goalId && pauseSet.has(t.goalId)) return false;
    return true;
  });
  if (activeThread) {
    const linkedGoal = activeThread.goalId
      ? activeGoals.find((g) => g.id === activeThread.goalId) || null
      : activeGoals[0] || null;
    const field = activeThread.field && candidateSet.has(activeThread.field)
      ? activeThread.field
      : candidatePool[0] || null;
    return {
      goal: linkedGoal,
      goalId: linkedGoal?.id || activeThread.goalId || null,
      field,
      thread: activeThread,
      reason: 'open_thread',
      stopRecommended: false,
    };
  }

  // 5. Fallback to highest-priority remaining field if any exist.
  if (candidatePool.length) {
    return {
      goal: activeGoals[0] || null,
      goalId: activeGoals[0]?.id || null,
      field: candidatePool[0],
      thread: null,
      reason: 'remaining_field',
      stopRecommended: false,
    };
  }

  // 6. Fieldless unmet goal (e.g. thread/goal-driven apps with no missingFields list).
  if (activeGoals.length) {
    const top = activeGoals[0];
    return {
      goal: top,
      goalId: top.id,
      field: null,
      thread: matchThreadFor(top.id, null),
      reason: 'unmet_goal',
      stopRecommended: false,
    };
  }

  return {
    goal: null,
    goalId: null,
    field: null,
    thread: null,
    reason: 'all_met',
    stopRecommended: false,
  };
}

// ---------- Generic stop-phrase / wrap-up detection ----------

const STRONG_STOP_RE = new RegExp(
  [
    "\\b(?:i(?:'m|\\s+am)|we(?:'re|\\s+are))\\s+(?:pretty\\s+much\\s+|all\\s+)?done(?:\\s+(?:here|now|for\\s+(?:now|today)|with\\s+(?:this|these|the\\s+questions|answering)))?(?=\\s*(?:[.,!?;]|$|and\\b|so\\b|please\\b|thanks\\b))",
    "\\bdone\\s+(?:for\\s+(?:now|today)|with\\s+(?:this|these|the\\s+questions|answering)|answering\\s+questions?)\\b",
    "\\b(?:i(?:'m|\\s+am)|we(?:'re|\\s+are)|getting)\\s+(?:pretty\\s+|really\\s+|too\\s+|a\\s+bit\\s+)?tired(?!\\s+of\\b)",
    "\\b(?:i(?:'m|\\s+am)|we(?:'re|\\s+are))\\s+(?:pretty\\s+|really\\s+|too\\s+|super\\s+|getting\\s+|a\\s+bit\\s+)?busy\\s+(?:right\\s+now|today|at\\s+the\\s+moment|here|for\\s+this|to\\s+(?:keep|answer|chat|talk|continue))\\b",
    "\\btoo\\s+busy\\s+(?:right\\s+now|today|for\\s+this|to\\s+(?:keep|answer|chat|talk|continue))\\b",
    "\\b(?:gotta|got\\s+to|have\\s+to|need\\s+to)\\s+(?:go|run|head\\s+out|get\\s+back\\s+to\\s+work)\\b",
    "\\b(?:short\\s+on\\s+time|out\\s+of\\s+time|running\\s+out\\s+of\\s+time|pressed\\s+for\\s+time|in\\s+a\\s+hurry|don['’]?t\\s+have\\s+(?:any\\s+more\\s+time|more\\s+time|time\\s+(?:right\\s+now|today|for\\s+this|to\\s+(?:keep|answer|chat|talk|continue))))\\b",
    "\\b(?:i(?:'d|\\s+would)?\\s+(?:like|want|need)\\s+to\\s+(?:stop|wrap\\s+(?:it\\s+|this\\s+)?up|finish(?:\\s+up)?|end\\s+(?:here|now))|please\\s+(?:stop(?:\\s+here)?|wrap\\s+(?:it\\s+|this\\s+)?up|finish(?:\\s+up)?))\\b",
    "\\b(?:let['’]?s\\s+(?:wrap\\s+(?:it\\s+|this\\s+)?up|finish(?:\\s+up)?|stop(?:\\s+here)?|end\\s+(?:here|now))|can\\s+we\\s+(?:wrap\\s+(?:it\\s+|this\\s+)?up|finish(?:\\s+up)?|stop(?:\\s+here)?)|wrap\\s+(?:it|this)\\s+up|stop\\s+asking|no\\s+more\\s+questions|enough\\s+questions|too\\s+many\\s+questions|skip\\s+the\\s+rest|(?:ready|let['’]?s\\s+go|move|jump)\\s+(?:for|to)\\s+(?:the\\s+)?(?:summary|read-?back|report|results))\\b",
    "\\bthat['’]?s\\s+(?:enough|all\\s+(?:i\\s+(?:have|got|'ve\\s+got)|for\\s+(?:now|today)|from\\s+me)|everything\\s+i\\s+(?:have|got))\\b",
  ].join('|'),
  'i',
);

const STANDALONE_THATS_ALL_RE =
  /^\s*(?:(?:ok|okay|yeah|yep|nope|no|alright|honestly|look)[,.]?\s+)?(?:that['’]?s\s+(?:all|it|everything)(?:\s+(?:from\s+me|for\s+now|for\s+today|i\s+(?:have|got|'ve\s+got)))?)\s*[.!]?\s*$/i;

const SHORT_BUSY_STOP_RE =
  /\b(?:i(?:'m|\s+am)|we(?:'re|\s+are))\s+(?:pretty\s+|really\s+|too\s+|super\s+|getting\s+|a\s+bit\s+)?busy\b/i;

const BUSY_CONTEXT_RE =
  /\b(?:busy\s+(?:on\s+(?:weekends?|weekdays?|fridays?|saturdays?|sundays?|mondays?|tuesdays?|wednesdays?|thursdays?)|with\s+(?:jobs?|customers?|clients?|orders?|patients?|guests?|calls?)|in\s+(?:the\s+)?(?:summer|winter|spring|fall|morning|evening)|season|period|times?|to\s+(?:answer|post|market|reply|follow\s+up|update)))\b/i;

function countWords(text) {
  const tokens = String(text || '').trim().match(/[A-Za-z0-9']+|[0-9]+/g);
  return tokens ? tokens.length : 0;
}

export function isExplicitStopPhrase(
  text,
  { openField = null, allowStandaloneThatsAll = true, excludeStandaloneFields = [] } = {},
) {
  const raw = String(text || '').trim();
  if (!raw) return false;
  if (STRONG_STOP_RE.test(raw)) return true;
  if (countWords(raw) <= 10 && SHORT_BUSY_STOP_RE.test(raw) && !BUSY_CONTEXT_RE.test(raw)) {
    return true;
  }
  const excluded =
    openField && Array.isArray(excludeStandaloneFields) && excludeStandaloneFields.includes(openField);
  if (allowStandaloneThatsAll && !excluded && STANDALONE_THATS_ALL_RE.test(raw)) return true;
  return false;
}

export function isPureStopPhrase(
  text,
  { openField = null, allowStandaloneThatsAll = true, excludeStandaloneFields = [] } = {},
) {
  const raw = String(text || '').trim();
  if (!isExplicitStopPhrase(raw, { openField, allowStandaloneThatsAll, excludeStandaloneFields })) {
    return false;
  }
  return countWords(raw) <= 12;
}

// ---------- Uniform per-turn Admin snapshot & timeline builders ----------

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

// Build a uniform per-turn App Conversation Manager snapshot usable by any
// app's Admin UI (preserving exact optional-goal omission when includeGoals=false).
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
        ? (normalizedGoals?.find((g) => g.status === 'in_progress')?.id ||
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

// Sanitize an incoming Customer Conversation Manager snapshot.
// Preserves 100% backward-compatible AI Scan fields AND normalizes generic
// fields (goals, openThreads, activeGoalId, activeLabel, gripes, sentiment,
// runningSummary, goalConfig) whenever present.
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

// Build a complete, uniform Customer Conversation Manager snapshot carrying
// both the 12 backward-compatible fields and all normalized generic fields
// (goals, openThreads, activeGoalId, activeLabel, gripes, sentiment,
// runningSummary, goalConfig).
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

// Build a uniform per-turn paired timeline for Admin views, pairing App and
// Customer Conversation Manager snapshots turn by turn and carrying per-turn
// goal attribution (`activeGoalId`) when present.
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
