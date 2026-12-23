export const GOAL_STATUSES = Object.freeze([
  'pending',
  'in_progress',
  'partial',
  'adequate',
  'declined',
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
  return (
    status === 'adequate' ||
    status === 'declined' ||
    status === 'done' ||
    status === 'deferred' ||
    status === 'not_applicable'
  );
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
  const rawReason = raw.adequacyReason ?? raw.adequacy_reason;
  if (rawReason) entry.adequacyReason = clipText(String(rawReason), 200);
  if (Number.isInteger(raw.attempts) && raw.attempts >= 0) entry.attempts = raw.attempts;
  if (Number.isInteger(raw.maxAttempts) && raw.maxAttempts > 0) entry.maxAttempts = raw.maxAttempts;
  if (raw.targetField) entry.targetField = clipText(String(raw.targetField), 80);
  if (raw.lastQuestion) entry.lastQuestion = clipText(String(raw.lastQuestion), 240);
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
