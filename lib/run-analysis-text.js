// Text helpers for the per-run Experience & Performance analysis (#330).
// Pure module shared between server and browser — zero model calls, zero side effects.

export function clean(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

export function clip(value, max = 160) {
  const s = clean(value);
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

export function plural(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

export function formatMs(ms) {
  if (!Number.isFinite(ms) || ms < 0) return 'not recorded';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  if (s < 90) return `${s.toFixed(s < 10 ? 1 : 0)} s`;
  const m = Math.floor(s / 60);
  const rest = Math.round(s - m * 60);
  return rest ? `${m} min ${rest} s` : `${m} min`;
}

export function median(values) {
  const nums = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!nums.length) return null;
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
}

const STOP = new Set(('about above after again against all also always and any are around because been before being '
  + 'between both but can could did does doing down during each even every from further get gets got had has have '
  + 'having here how into its just like more most much need only other our ours out over own really same should '
  + 'some still such than that the their theirs them then there these they this those through too under until very '
  + 'want was way were what when where which while who whom why will with would you your yours we us me my mine '
  + 'one ones thing things kind sort usually typically honestly actually maybe think know well sure yes okay thanks '
  + 'thank sounds right good great clear picture part team week weekly typical').split(' '));

export function contentWords(text) {
  return new Set(clean(text).toLowerCase().replace(/[^a-z0-9$%' -]+/g, ' ').split(/[\s-]+/)
    .map((w) => w.replace(/^'+|'+$/g, '').replace(/'s$/, ''))
    .filter((w) => w.length >= 4 && !STOP.has(w)));
}

export function overlap(a, b) {
  let n = 0;
  for (const w of a) if (b.has(w)) n += 1;
  return n;
}

export function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  const inter = overlap(a, b);
  return inter / (a.size + b.size - inter);
}

function speakerOf(raw) {
  const s = clean(raw).toUpperCase();
  if (s === 'APP' || s === 'ASSISTANT' || s === 'AI SCAN') return 'APP';
  if (s === 'OWNER' || s === 'USER' || s === 'CUSTOMER') return 'OWNER';
  return s;
}

function turnNumber(value) {
  if (Number.isInteger(value)) return value;
  return /^\d+$/.test(String(value ?? '')) ? Number(value) : null;
}

// Merge the stored dialog with the manager timeline. Dialog text wins (it is the
// full transcript); the manager timeline fills turns the dialog lacks.
export function normalizeTurns(run) {
  const byTurn = new Map();
  const add = (row, idx, textKeys) => {
    if (!row || typeof row !== 'object') return;
    const turn = turnNumber(row.t) ?? turnNumber(row.turn) ?? idx + 1;
    const text = clean(textKeys.map((k) => row[k]).find((v) => clean(v)) || '');
    const prev = byTurn.get(turn);
    // Published transcripts keep full text but often only the manager timeline
    // carries timestamps and the competitor suggestions for that same turn.
    const proposed = (row.appManager || row.app)?.proposedCompetitors;
    const timing = row.turnTiming || row.telemetry?.turnTiming || null;
    const ownerWaitMs = Number.isFinite(row.ownerWaitMs)
      ? Math.round(row.ownerWaitMs)
      : (Number.isFinite(row.telemetry?.ownerWaitMs) ? Math.round(row.telemetry.ownerWaitMs)
        : (Number.isFinite(timing?.ownerWaitMs) ? Math.round(timing.ownerWaitMs) : null));
    const uiWaitMs = Number.isFinite(row.uiWaitMs)
      ? Math.round(row.uiWaitMs)
      : (Number.isFinite(row.telemetry?.uiWaitMs) ? Math.round(row.telemetry.uiWaitMs)
        : (Number.isFinite(timing?.uiWaitMs) ? Math.round(timing.uiWaitMs) : null));
    if (prev?.text) {
      prev.at ||= row.at || null;
      prev.proposedCompetitors ||= proposed;
      prev.findingId ||= row.asks?.findingId;
      prev.turnTiming ||= timing;
      if (prev.turnTiming && timing) {
        if (prev.turnTiming.ownerWaitMs == null && timing.ownerWaitMs != null) {
          prev.turnTiming = { ...prev.turnTiming, ownerWaitMs: timing.ownerWaitMs };
        }
        if (prev.turnTiming.uiWaitMs == null && timing.uiWaitMs != null) {
          prev.turnTiming = { ...prev.turnTiming, uiWaitMs: timing.uiWaitMs };
        }
      }
      if (prev.ownerWaitMs == null && ownerWaitMs != null) prev.ownerWaitMs = ownerWaitMs;
      if (prev.uiWaitMs == null && uiWaitMs != null) prev.uiWaitMs = uiWaitMs;
      return;
    }
    byTurn.set(turn, {
      turn,
      speaker: speakerOf(row.speaker) || prev?.speaker || '',
      text: text || prev?.text || '',
      at: row.at || prev?.at || null,
      proposedCompetitors: proposed,
      findingId: row.asks?.findingId,
      tag: row.tag || prev?.tag || null,
      turnTiming: timing || prev?.turnTiming || null,
      ...(ownerWaitMs != null ? { ownerWaitMs } : (prev?.ownerWaitMs != null ? { ownerWaitMs: prev.ownerWaitMs } : {})),
      ...(uiWaitMs != null ? { uiWaitMs } : (prev?.uiWaitMs != null ? { uiWaitMs: prev.uiWaitMs } : {})),
    });
  };
  const dialog = Array.isArray(run?.dialog?.turns) ? run.dialog.turns : [];
  dialog.forEach((row, idx) => add(row, idx, ['text', 'message']));
  const managers = Array.isArray(run?.conversationManagers?.turns) ? run.conversationManagers.turns : [];
  managers.forEach((row, idx) => add(row, idx, ['text', 'message']));
  return [...byTurn.values()]
    .filter((t) => t.speaker === 'APP' || t.speaker === 'OWNER')
    .sort((a, b) => a.turn - b.turn);
}

export function sentences(text) {
  return clean(text).split(/(?<=[.!?])\s+(?=[A-Z"'“(])/).map((s) => s.trim()).filter(Boolean);
}

export function lastQuestion(text) {
  const qs = sentences(text).filter((s) => s.endsWith('?'));
  return qs.length ? qs[qs.length - 1] : '';
}
