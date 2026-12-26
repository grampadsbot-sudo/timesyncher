// Pure time, URL, title, and turn-window utilities for live research analysis (#282).
// Shared between server (lib/scan-server/) and browser (scan-app/) — zero Node built-ins.

const TRACKING_PARAMS = new Set([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
  'fbclid', 'gclid', 'mc_cid', 'mc_eid', 'ref', 'ref_src',
]);

export const GENERIC_PUBLISHER_NAMES = new Set([
  'yelp', 'google', 'google maps', 'tripadvisor', 'facebook', 'instagram',
  'reddit', 'tiktok', 'youtube', 'x', 'twitter', 'nextdoor',
  'mapquest', 'yellow pages', 'bbb', 'better business bureau', 'doordash',
  'ubereats', 'uber eats', 'grubhub', 'postmates', 'opentable', 'resy',
  'toast', 'square', 'wikipedia', 'linkedin', 'pinterest', 'apple maps',
  'ktar', 'ktar news', 'tasting table', 'eater', 'phoenix new times',
  'azcentral', 'the republic', 'infatuation', 'the infatuation',
  'home', 'reviews', 'menu', 'about', 'contact', 'hours', 'location',
]);

export function cleanText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

export function parseTimestampMs(iso) {
  if (typeof iso === 'number' && Number.isFinite(iso) && iso > 0) return iso;
  const s = cleanText(iso);
  if (!s) return null;
  const ms = Date.parse(s);
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

export function computeDurationMs(startIso, endIso) {
  const start = parseTimestampMs(startIso);
  const end = parseTimestampMs(endIso);
  if (start === null || end === null || end < start) return null;
  return end - start;
}

export function formatDuration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return 'timing not recorded';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const sec = ms / 1000;
  if (sec < 10) return `${Number(sec.toFixed(1))} s`;
  return `${Math.round(sec)} s`;
}

export function formatDurationWithMinutes(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return 'timing not recorded';
  if (ms < 60_000) return formatDuration(ms);
  const totalSec = Math.round(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const rem = totalSec % 60;
  return `${mins}m ${String(rem).padStart(2, '0')}s (${totalSec} s)`;
}

export function normalizeUrlForMatch(raw) {
  const text = cleanText(raw);
  if (!text) return '';
  try {
    const u = new URL(text);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const kept = [];
    for (const [k, v] of u.searchParams.entries()) {
      if (!TRACKING_PARAMS.has(k.toLowerCase())) kept.push([k.toLowerCase(), v]);
    }
    kept.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
    const query = kept.length ? `?${kept.map(([k, v]) => `${k}=${v}`).join('&')}` : '';
    const pathname = u.pathname.replace(/\/+$/, '') || '';
    return `${host}${pathname.toLowerCase()}${query}`;
  } catch {
    return text.toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/#.*$/, '').replace(/\/+$/, '');
  }
}

export function normalizeTitleForMatch(raw) {
  return cleanText(raw)
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function titlesMatch(a, b) {
  const na = normalizeTitleForMatch(a);
  const nb = normalizeTitleForMatch(b);
  if (!na || !nb || na.length < 6 || nb.length < 6) return false;
  if (GENERIC_PUBLISHER_NAMES.has(na) || GENERIC_PUBLISHER_NAMES.has(nb)) return false;
  if (na === nb) return true;
  const shorter = na.length <= nb.length ? na : nb;
  const longer = na.length <= nb.length ? nb : na;
  return shorter.length >= 12 && longer.includes(shorter);
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function containsPhrase(haystack, needle) {
  const h = cleanText(haystack);
  const n = cleanText(needle);
  if (!h || !n || n.length < 3) return false;
  const re = new RegExp(`(?<![a-z0-9])${escapeRegExp(n)}(?![a-z0-9])`, 'i');
  return re.test(h);
}

// Collect unified turn list with turn number, speaker ('APP'|'OWNER'), text, timestamp, and timing.
export function collectNormalizedTurns(run) {
  const byTurn = new Map();
  const dialogTurns = Array.isArray(run?.dialog?.turns) ? run.dialog.turns : [];
  const managerTurns = Array.isArray(run?.conversationManagers?.turns) ? run.conversationManagers.turns : [];

  const mergeTiming = (a, b) => {
    if (!a) return b || null;
    if (!b) return a;
    const ownerWaitMs = a.ownerWaitMs ?? b.ownerWaitMs ?? null;
    const uiWaitMs = a.uiWaitMs ?? b.uiWaitMs ?? null;
    if (ownerWaitMs === (a.ownerWaitMs ?? null) && uiWaitMs === (a.uiWaitMs ?? null)) return a;
    return { ...a, ...(ownerWaitMs != null ? { ownerWaitMs } : {}), ...(uiWaitMs != null ? { uiWaitMs } : {}) };
  };

  for (let idx = 0; idx < dialogTurns.length; idx += 1) {
    const row = dialogTurns[idx];
    if (!row || typeof row !== 'object') continue;
    const turnNum = Number.isInteger(row.t) ? row.t : (Number.isInteger(row.turn) ? row.turn : (/^\d+$/.test(String(row.t ?? '')) ? Number(row.t) : idx + 1));
    const rawSpeaker = cleanText(row.speaker).toUpperCase();
    const speaker = rawSpeaker === 'APP' || rawSpeaker === 'ASSISTANT'
      ? 'APP'
      : (rawSpeaker === 'OWNER' || rawSpeaker === 'USER' || rawSpeaker === 'CUSTOMER' ? 'OWNER' : rawSpeaker);
    const turnTiming = row.turnTiming || row.telemetry?.turnTiming || null;
    const ownerWaitMs = Number.isFinite(row.ownerWaitMs) ? Math.round(row.ownerWaitMs) : (Number.isFinite(row.telemetry?.ownerWaitMs) ? Math.round(row.telemetry.ownerWaitMs) : (Number.isFinite(turnTiming?.ownerWaitMs) ? Math.round(turnTiming.ownerWaitMs) : null));
    const uiWaitMs = Number.isFinite(row.uiWaitMs) ? Math.round(row.uiWaitMs) : (Number.isFinite(row.telemetry?.uiWaitMs) ? Math.round(row.telemetry.uiWaitMs) : (Number.isFinite(turnTiming?.uiWaitMs) ? Math.round(turnTiming.uiWaitMs) : null));
    byTurn.set(turnNum, {
      turn: turnNum,
      speaker,
      text: cleanText(row.text),
      at: row.at || null,
      atMs: parseTimestampMs(row.at),
      tag: row.tag || null,
      asks: row.asks || null,
      turnTiming,
      ...(ownerWaitMs != null ? { ownerWaitMs } : {}),
      ...(uiWaitMs != null ? { uiWaitMs } : {}),
    });
  }

  for (const mt of managerTurns) {
    if (!mt || typeof mt !== 'object') continue;
    const turnNum = Number.isInteger(mt.turn) ? mt.turn : (Number.isInteger(mt.t) ? mt.t : null);
    if (turnNum === null) continue;
    const existing = byTurn.get(turnNum);
    const mtSpeaker = cleanText(mt.speaker).toUpperCase();
    const speaker = mtSpeaker === 'APP' ? 'APP' : (mtSpeaker === 'OWNER' || mtSpeaker === 'CUSTOMER' ? 'OWNER' : existing?.speaker || '');
    const at = existing?.at || mt.at || null;
    const text = existing?.text || cleanText(mt.text);
    const mtTiming = mt.turnTiming || mt.telemetry?.turnTiming || null;
    const turnTiming = mergeTiming(existing?.turnTiming, mtTiming);
    const ownerWaitMs = existing?.ownerWaitMs ?? (Number.isFinite(mt.ownerWaitMs) ? Math.round(mt.ownerWaitMs) : (Number.isFinite(turnTiming?.ownerWaitMs) ? Math.round(turnTiming.ownerWaitMs) : null));
    const uiWaitMs = existing?.uiWaitMs ?? (Number.isFinite(mt.uiWaitMs) ? Math.round(mt.uiWaitMs) : (Number.isFinite(turnTiming?.uiWaitMs) ? Math.round(turnTiming.uiWaitMs) : null));
    byTurn.set(turnNum, {
      turn: turnNum,
      speaker,
      text,
      at,
      atMs: parseTimestampMs(at),
      tag: existing?.tag || mt.tag || null,
      asks: existing?.asks || null,
      turnTiming,
      ...(ownerWaitMs != null ? { ownerWaitMs } : {}),
      ...(uiWaitMs != null ? { uiWaitMs } : {}),
      appSnapshot: mt.app || null,
    });
  }

  return [...byTurn.values()].sort((a, b) => a.turn - b.turn);
}

// Infer trigger turn for a pass from queuedAt vs chat turn timestamps.
// Returns { turn, inferred, speaker, label } — never fabricates when timing is missing.
export function inferTriggerTurn(pass, turns) {
  if (Number.isInteger(pass?.triggerTurn)) {
    return { turn: pass.triggerTurn, inferred: false, speaker: null, label: `Turn ${pass.triggerTurn}` };
  }
  const queuedMs = parseTimestampMs(pass?.queuedAt);
  if (queuedMs === null || !Array.isArray(turns) || !turns.length) {
    return { turn: null, inferred: false, speaker: null, label: 'not recorded' };
  }
  const timed = turns.filter((t) => t.atMs !== null);
  if (!timed.length) {
    return { turn: null, inferred: false, speaker: null, label: 'not recorded' };
  }
  const ownerBefore = timed.filter((t) => t.speaker === 'OWNER' && t.atMs <= queuedMs + 2000);
  if (ownerBefore.length) {
    const picked = ownerBefore.at(-1);
    return { turn: picked.turn, inferred: true, speaker: 'OWNER', label: `Turn ${picked.turn} (inferred)` };
  }
  const anyBefore = timed.filter((t) => t.atMs <= queuedMs + 2000);
  if (anyBefore.length) {
    const picked = anyBefore.at(-1);
    return { turn: picked.turn, inferred: true, speaker: picked.speaker, label: `Turn ${picked.turn} (inferred)` };
  }
  return { turn: null, inferred: false, speaker: null, label: 'not recorded' };
}

// Compute where a pass finished relative to chat turns.
export function passWindowRelativeToTurns(pass, triggerInfo, turns) {
  const finishedMs = parseTimestampMs(pass?.finishedAt);
  const timed = Array.isArray(turns) ? turns.filter((t) => t.atMs !== null) : [];
  if (finishedMs === null || !timed.length) {
    return {
      finishedAfterTurn: null,
      finishedBeforeTurn: null,
      finishedBeforeChatEnd: null,
      turnsAfterFinish: null,
      windowLabel: triggerInfo.turn != null
        ? `Started near Turn ${triggerInfo.turn}; finish timing not recorded`
        : 'Timing relative to chat turns not recorded',
    };
  }
  let lastBefore = null;
  let firstAfter = null;
  for (const t of timed) {
    if (t.atMs <= finishedMs) lastBefore = t;
    else if (!firstAfter) firstAfter = t;
  }
  const lastTurn = timed.at(-1);
  const finishedBeforeChatEnd = finishedMs <= lastTurn.atMs;
  const turnsAfterFinish = timed.filter((t) => t.atMs > finishedMs).length;
  const startPart = triggerInfo.turn != null ? `Started near Turn ${triggerInfo.turn}` : 'Start turn not recorded';
  let endPart;
  if (lastBefore && firstAfter) {
    endPart = `finished after Turn ${lastBefore.turn} (before Turn ${firstAfter.turn})`;
  } else if (lastBefore && !firstAfter) {
    endPart = `finished after final Turn ${lastBefore.turn}`;
  } else if (!lastBefore && firstAfter) {
    endPart = `finished before Turn ${firstAfter.turn}`;
  } else {
    endPart = 'finish window unclear';
  }
  return {
    finishedAfterTurn: lastBefore?.turn ?? null,
    finishedBeforeTurn: firstAfter?.turn ?? null,
    finishedBeforeChatEnd,
    turnsAfterFinish,
    windowLabel: `${startPart}, ${endPart}`,
  };
}
