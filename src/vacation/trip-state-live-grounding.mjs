import {
  isNegatedItemMention,
  isValidTripStateItemLabel,
  parseCustomerClockStart,
  proactivePlanBlocks,
  validTripStateId,
} from './trip-state-action-input.mjs';
import { isTripThingName, normalizeTripThingName, tripThingNameInText } from './trip-thing-name-shape.mjs';

const CLOCK_START_SRC = '(?:(?:[01]?\\d|2[0-3]):[0-5]\\d(?:\\s*[ap]\\.?m\\.?)?|(?:1[0-2]|0?[1-9])(?:\\s*[ap]\\.?m\\.?)?)';
const CLOCK_END_SRC = '(?:(?:[01]?\\d|2[0-3]):[0-5]\\d(?:\\s*[ap]\\.?m\\.?)?|(?:1[0-2]|0?[1-9])(?::[0-5]\\d)?\\s*[ap]\\.?m\\.?|noon|midnight)';
const CLOCK_SCAN_RE = new RegExp(
  `\\b(${CLOCK_START_SRC})\\s*(?:-|–|—|\\bto\\b|\\buntil\\b|\\bthrough\\b)\\s*(${CLOCK_END_SRC})\\b|\\b((?:[01]?\\d|2[0-3]):[0-5]\\d(?:\\s*[ap]\\.?m\\.?)?|(?:1[0-2]|0?[1-9])(?::[0-5]\\d)?\\s*[ap]\\.?m\\.?)\\b`,
  'gi',
);
const NULLABLE_EMPTY_KEYS = ['before', 'move', 'occurrence', 'replace_hotel', 'time_evidence', 'check_in_evidence', 'check_out_evidence'];
const MUTATION_INTENT_RE = /\b(?:put|place|add|move|shift|set|change|reschedule|schedule|save|lock|keep|make|swap|replace|switch|update|assign|plan|stay|check[- ]?in|check[- ]?out|remove|delete|drop|take\s+off|take\s+out|clear|unassign|cut|omit|exclude|skip|scratch|cancel|get\s+rid|undo|revert|restore|bring\s+back|put\s+back|go\s+ahead|do\s+it|apply|confirm|yes|yeah|yep|please\s+do|sounds\s+good)\b/i;
const HYPOTHETICAL_ONLY_RE = /^\s*(?:(?:could|would|might)\s+[^?!.]*\bwork\b|what\s+if\b|what\s+time\s+does\b|when\s+does\b|how\s+(?:far|long|much|is)\b|is\s+[^?!.]*\bopen\b)/i;
const REMOVE_INTENT_RE = /\b(?:remove|delete|drop|take\s+(?:it\s+|them\s+|that\s+|those\s+)?off|take\s+(?:it\s+|them\s+|that\s+|those\s+)?out|get\s+rid\s+of|clear|unassign|cut|omit|exclude|don(?:'|’)t\s+want|do\s+not\s+want|no\s+longer\s+want|don(?:'|’)t\s+include|do\s+not\s+include|leave\s+off|leave\s+out|skip|scratch|cancel|pull\s+off|nix|off\s+the\s+(?:itinerary|plan|schedule|list|day))\b/i;
const UNDO_INTENT_RE = /\b(?:undo|revert|put\s+(?:it|that)\s+back|bring\s+(?:it|that)\s+back|restore|take\s+that\s+back|roll\s+back|go\s+back)\b/i;
const CONFIRM_RE = /\b(?:yes|yeah|yep|sure|go\s+ahead|please\s+do|do\s+it|apply|lock\s+(?:it|them|those)\s+in|sounds\s+good)\b/i;
const ACCESS_GRANT_RE = /\b(?:(?:edit|view|collaborator)\s+(?:access|invite)|(?:give|grant)\b[^.!?]{0,60}\b(?:access|invite)|(?:hold|pause|wait)\b[^.!?]{0,60}\b(?:invite|sending|email))\b/i;
const SEND_INVITE_RE = /\b(?:send|email|invite)\b/i;
const HOLD_NEGATION_RE = /\b(?:hold(?:\s+off)?|pause|wait\s+to\s+(?:send|email|invite)|don(?:'|’)t\s+(?:send|email|invite)|do\s+not\s+(?:send|email|invite))\b/i;
const PLACEHOLDER_CUE_RE = /\b(?:tbd|placeholder|to\s+be\s+decided)\b/i;
const GENERIC_ITEM_WORDS = new Set([
  'the', 'a', 'an', 'and', 'of', 'at', 'in', 'on', 'for', 'to', 'by', 'near',
  'park', 'parks', 'hotel', 'resort', 'inn', 'suites', 'lodge', 'activity', 'activities',
  'restaurant', 'dinner', 'lunch', 'breakfast', 'meal', 'bar', 'event', 'visit', 'trip',
  'free', 'time', 'explore', 'nearby', 'settle', 'oriented', 'pack', 'ready', 'leave', 'placeholder',
]);
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

function escapeRegExp(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeOptionalNullableArgs(op, rawArgs) {
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) return rawArgs;
  const next = { ...rawArgs };
  for (const key of NULLABLE_EMPTY_KEYS) {
    if (next[key] === '') next[key] = null;
  }
  if ((op === 'add_from_search' || op === 'remove_item') && next.day === '') next.day = null;
  return next;
}

function customerTurnSources(customerText, priorTurns, turn) {
  const sources = [];
  if (typeof customerText === 'string' && customerText.trim()) {
    sources.push({ turn, text: customerText });
  }
  const priors = (Array.isArray(priorTurns) ? priorTurns : [])
    .filter((row) => row?.role === 'customer' && Number.isInteger(row.turn) && row.turn < turn && typeof row.text === 'string' && row.text.trim())
    .sort((a, b) => b.turn - a.turn);
  for (const row of priors) sources.push({ turn: row.turn, text: row.text });
  return sources;
}

function findExactPhraseSpan(phrase, sources) {
  const cleaned = String(phrase || '').trim();
  const targetNorm = normalizeTripThingName(cleaned);
  if (!cleaned || !targetNorm) return null;
  const escaped = escapeRegExp(cleaned);
  const directRe = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'iu');
  const tokens = cleaned.match(/[\p{L}\p{M}\p{N}]+/gu) || [];
  const flexRe = tokens.length
    ? new RegExp(`(?<![\\p{L}\\p{N}])${tokens.map(escapeRegExp).join('[\\s\\p{P}’\']+?')}(?![\\p{L}\\p{N}])`, 'iu')
    : null;
  for (const source of sources) {
    const direct = directRe.exec(source.text);
    if (direct && normalizeTripThingName(direct[0]) === targetNorm) {
      return { start: direct.index, end: direct.index + direct[0].length, turn: source.turn, text: direct[0], sourceText: source.text };
    }
    if (flexRe) {
      const flex = flexRe.exec(source.text);
      if (flex && normalizeTripThingName(flex[0]) === targetNorm) {
        return { start: flex.index, end: flex.index + flex[0].length, turn: source.turn, text: flex[0], sourceText: source.text };
      }
    }
  }
  return null;
}

function findTimeSpanForValue(timeObj, sources) {
  if (!timeObj || typeof timeObj !== 'object' || typeof timeObj.value !== 'string') return null;
  const { value, precision } = timeObj;
  if (precision === 'window') {
    if (!/\p{N}/u.test(value)) {
      const found = findExactPhraseSpan(value, sources);
      if (found && !/\p{N}/u.test(found.text) && isTripThingName(value)) {
        return {
          span: { kind: 'time', start: found.start, end: found.end, turn: found.turn, precision: 'window' },
          normalizedTime: { value, precision: 'window' },
        };
      }
      return null;
    }
    const startClock = parseCustomerClockStart(value);
    if (!startClock) return null;
    return findTimeSpanForValue({ value: startClock, precision: 'exact' }, sources);
  }
  if (!['exact', 'approximate'].includes(precision)) return null;
  const targetHHMM = /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : parseCustomerClockStart(value);
  if (!targetHHMM) return null;
  for (const source of sources) {
    CLOCK_SCAN_RE.lastIndex = 0;
    for (const match of source.text.matchAll(CLOCK_SCAN_RE)) {
      const matched = match[0];
      if (parseCustomerClockStart(matched) !== targetHHMM) continue;
      return {
        span: { kind: 'time', start: match.index, end: match.index + matched.length, turn: source.turn, precision },
        normalizedTime: { value: targetHHMM, precision },
      };
    }
  }
  return null;
}

function hasActionRequestIntent(text) {
  const raw = String(text || '').trim();
  if (!raw) return false;
  if (HYPOTHETICAL_ONLY_RE.test(raw) && !MUTATION_INTENT_RE.test(raw)) return false;
  return MUTATION_INTENT_RE.test(raw);
}

function weekdayForIso(dateText) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateText || ''));
  if (!match) return '';
  return WEEKDAYS[new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))).getUTCDay()] || '';
}

function itemReferencedInText(itemRecord, text, saved, itemId) {
  const source = String(text || '');
  if (!source.trim() || !itemRecord?.title) return false;
  if (tripThingNameInText(itemRecord.title, source)) return true;
  const lower = source.toLowerCase();
  const normTokens = normalizeTripThingName(itemRecord.title).split(/\s+/).filter((t) => t.length >= 4 && !GENERIC_ITEM_WORDS.has(t));
  if (normTokens.some((token) => new RegExp(`\\b${escapeRegExp(token)}\\b`, 'i').test(lower))) return true;
  if (itemRecord.type === 'hotel' && /\b(?:hotel|lodging|resort|stay|placeholder)\b/i.test(lower)) return true;
  if (itemRecord.basis === 'placeholder' && /\b(?:placeholder|tbd)\b/i.test(lower)) return true;
  if (itemId && saved?.days) {
    const ordered = Object.entries(saved.days).sort(([, a], [, b]) => String(a.date || '').localeCompare(String(b.date || '')));
    for (let idx = 0; idx < ordered.length; idx += 1) {
      const [, day] = ordered[idx];
      const matches = (day.assigned || []).filter((row) => row.item === itemId);
      if (!matches.length) continue;
      const weekday = weekdayForIso(day.date);
      const dayMentioned = (day.date && lower.includes(day.date.toLowerCase()))
        || (weekday && new RegExp(`\\b${weekday}\\b`, 'i').test(lower))
        || new RegExp(`\\bday\\s+${idx + 1}\\b`, 'i').test(lower);
      if (dayMentioned && matches.some((row) => row.time?.value && lower.includes(row.time.value.replace(/^0/, '')))) return true;
    }
  }
  return false;
}

function resolveLiveItemId(rawItem, state, handles) {
  if (typeof rawItem !== 'string' || !rawItem.trim()) return rawItem;
  if (rawItem.startsWith('$') && handles?.has(rawItem.slice(1))) return rawItem;
  const items = state?.saved?.items || {};
  if (Object.hasOwn(items, rawItem)) return rawItem;
  const target = normalizeTripThingName(rawItem);
  if (!target) return rawItem;
  const matches = Object.entries(items).filter(([, item]) => normalizeTripThingName(item?.title) === target);
  return matches.length === 1 ? matches[0][0] : rawItem;
}

function resolveLiveDayId(rawDay, state) {
  if (typeof rawDay !== 'string' || !rawDay.trim()) return rawDay;
  const days = state?.saved?.days || {};
  if (Object.hasOwn(days, rawDay)) return rawDay;
  const trimmed = rawDay.trim();
  const byDate = Object.entries(days).find(([, day]) => day?.date === trimmed);
  if (byDate) return byDate[0];
  const dayNum = /^day\s*(\d+)$/i.exec(trimmed);
  if (dayNum) {
    const ordered = Object.entries(days).sort(([, a], [, b]) => String(a.date || '').localeCompare(String(b.date || '')));
    const target = ordered[Number(dayNum[1]) - 1];
    if (target) return target[0];
  }
  return rawDay;
}

function groundTimeFields({ args, timeKey, evidenceKey, allowProposed, sources, spans, nextSpanId }) {
  if (args[timeKey] === undefined || args[timeKey] === null) return { ok: true, args };
  const timeObj = args[timeKey];
  if (typeof timeObj !== 'object' || Array.isArray(timeObj)) return { ok: false, args };
  if (timeObj.precision === 'proposed') {
    if (!allowProposed) return { ok: false, args };
    const next = { ...args };
    delete next[evidenceKey];
    return { ok: true, args: next };
  }
  const found = findTimeSpanForValue(timeObj, sources);
  if (!found) return { ok: false, args };
  const ref = nextSpanId('time');
  spans[ref] = found.span;
  return { ok: true, args: { ...args, [timeKey]: found.normalizedTime, [evidenceKey]: ref } };
}

function groundSingleOperation({ op, args: rawArgs, state, sources, customerText, turn, spans, selectedCandidates, handles, nextSpanId }) {
  const args = normalizeOptionalNullableArgs(op, rawArgs);
  const saved = state?.saved || {};
  const priorCustomerTexts = sources.filter((s) => s.turn < turn).map((s) => s.text);
  const currentConfirm = CONFIRM_RE.test(customerText);

  if (op === 'add_named_item') {
    const label = typeof args.label === 'string' ? args.label.trim() : '';
    const allowedBlock = Object.hasOwn(proactivePlanBlocks, label);
    if (!allowedBlock && !isValidTripStateItemLabel(label)) return { ok: false, args };
    const found = findExactPhraseSpan(label, sources);
    if (!found || isNegatedItemMention(found.sourceText, found.start, found.end)) return { ok: false, args };
    if (!hasActionRequestIntent(customerText) && !currentConfirm) return { ok: false, args };
    const ref = nextSpanId('place');
    spans[ref] = {
      kind: allowedBlock ? 'plan_block' : 'place',
      start: found.start,
      end: found.end,
      turn: found.turn,
      ...(PLACEHOLDER_CUE_RE.test(label) ? { basis: 'placeholder' } : {}),
    };
    return { ok: true, args: { ...args, label, evidence: ref }, resolvedItem: { title: label, type: args.type } };
  }

  if (op === 'add_from_search') {
    const candidateId = args.candidate;
    const cand = validTripStateId(candidateId) ? state?.candidates?.[candidateId] : null;
    if (!cand || !hasActionRequestIntent(customerText)) return { ok: false, args };
    const found = findExactPhraseSpan(cand.title, sources);
    if (!found || isNegatedItemMention(found.sourceText, found.start, found.end)) return { ok: false, args };
    let grounded = { ...args };
    if (grounded.day != null) grounded.day = resolveLiveDayId(grounded.day, state);
    if (grounded.replace_hotel != null) grounded.replace_hotel = resolveLiveItemId(grounded.replace_hotel, state, handles);
    const timed = groundTimeFields({
      args: grounded, timeKey: 'time', evidenceKey: 'time_evidence',
      allowProposed: true, sources, spans, nextSpanId,
    });
    if (!timed.ok) return { ok: false, args: timed.args };
    selectedCandidates.add(candidateId);
    return { ok: true, args: timed.args, resolvedItem: { title: cand.title, type: cand.type } };
  }

  if (op === 'place_on_day' || op === 'set_time') {
    if (!hasActionRequestIntent(customerText)) return { ok: false, args };
    let grounded = { ...args };
    grounded.item = resolveLiveItemId(grounded.item, state, handles);
    grounded.day = resolveLiveDayId(grounded.day, state);
    const isHandle = typeof grounded.item === 'string' && grounded.item.startsWith('$');
    const entity = isHandle ? handles?.get(grounded.item.slice(1)) : saved.items?.[grounded.item];
    if (!entity) return { ok: false, args: grounded };
    const mentionedNow = itemReferencedInText(entity, customerText, saved, isHandle ? null : grounded.item);
    const mentionedBefore = currentConfirm && priorCustomerTexts.some((t) => itemReferencedInText(entity, t, saved, isHandle ? null : grounded.item));
    if (!mentionedNow && !mentionedBefore && !isHandle) return { ok: false, args: grounded };
    const timed = groundTimeFields({
      args: grounded, timeKey: 'time', evidenceKey: 'time_evidence',
      allowProposed: op === 'place_on_day', sources, spans, nextSpanId,
    });
    if (!timed.ok) return { ok: false, args: timed.args };
    return { ok: true, args: timed.args };
  }

  if (op === 'set_stay') {
    if (!hasActionRequestIntent(customerText)) return { ok: false, args };
    let grounded = {
      ...args,
      hotel: resolveLiveItemId(args.hotel, state, handles),
      check_in: resolveLiveDayId(args.check_in, state),
      check_out: resolveLiveDayId(args.check_out, state),
    };
    const isHandle = typeof grounded.hotel === 'string' && grounded.hotel.startsWith('$');
    const entity = isHandle ? handles?.get(grounded.hotel.slice(1)) : saved.items?.[grounded.hotel];
    if (!entity) return { ok: false, args: grounded };
    const mentionedNow = itemReferencedInText(entity, customerText, saved, isHandle ? null : grounded.hotel);
    const mentionedBefore = currentConfirm && priorCustomerTexts.some((t) => itemReferencedInText(entity, t, saved, isHandle ? null : grounded.hotel));
    if (!mentionedNow && !mentionedBefore && !isHandle) return { ok: false, args: grounded };
    const checkInTimed = groundTimeFields({
      args: grounded, timeKey: 'check_in_time', evidenceKey: 'check_in_evidence',
      allowProposed: false, sources, spans, nextSpanId,
    });
    if (!checkInTimed.ok) return { ok: false, args: checkInTimed.args };
    const checkOutTimed = groundTimeFields({
      args: checkInTimed.args, timeKey: 'check_out_time', evidenceKey: 'check_out_evidence',
      allowProposed: false, sources, spans, nextSpanId,
    });
    if (!checkOutTimed.ok) return { ok: false, args: checkOutTimed.args };
    return { ok: true, args: checkOutTimed.args };
  }

  if (op === 'remove_item') {
    const wantsRemove = REMOVE_INTENT_RE.test(customerText)
      || (currentConfirm && priorCustomerTexts.some((t) => REMOVE_INTENT_RE.test(t)));
    if (!wantsRemove) return { ok: false, args };
    const grounded = {
      ...args,
      item: resolveLiveItemId(args.item, state, handles),
      ...(args.day != null ? { day: resolveLiveDayId(args.day, state) } : {}),
    };
    const entity = saved.items?.[grounded.item];
    if (!entity) return { ok: false, args: grounded };
    const mentionedNow = itemReferencedInText(entity, customerText, saved, grounded.item);
    const mentionedBefore = currentConfirm && priorCustomerTexts.some((t) => itemReferencedInText(entity, t, saved, grounded.item));
    if (!mentionedNow && !mentionedBefore) return { ok: false, args: grounded };
    return { ok: true, args: grounded };
  }

  if (op === 'hold_invite') {
    const { name, access } = args;
    if (!isTripThingName(name) || !['view', 'edit', 'collaborator'].includes(access)) return { ok: false, args };
    if (!tripThingNameInText(name, customerText) || !ACCESS_GRANT_RE.test(customerText)) return { ok: false, args };
    const ref = nextSpanId('grant');
    spans[ref] = { kind: 'access_grant', name: name.trim(), access, start: 0, end: customerText.length };
    return { ok: true, args };
  }

  if (op === 'invite_collaborator') {
    const { name, email, access, send_request: sendRequest } = args;
    if (!isTripThingName(name) || !['view', 'edit', 'collaborator'].includes(access) || typeof sendRequest !== 'boolean') {
      return { ok: false, args };
    }
    if (!tripThingNameInText(name, customerText)) return { ok: false, args };
    if (!sendRequest) {
      if (!ACCESS_GRANT_RE.test(customerText)) return { ok: false, args };
      const ref = nextSpanId('grant');
      spans[ref] = { kind: 'access_grant', name: name.trim(), access, start: 0, end: customerText.length };
      return { ok: true, args };
    }
    const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!normalizedEmail || !customerText.toLowerCase().includes(normalizedEmail)) return { ok: false, args };
    if (!SEND_INVITE_RE.test(customerText) || HOLD_NEGATION_RE.test(customerText)) return { ok: false, args };
    const ref = nextSpanId('invite');
    spans[ref] = { kind: 'invite_send', name: name.trim(), email: normalizedEmail, access, start: 0, end: customerText.length };
    return { ok: true, args };
  }

  if (op === 'undo') {
    if (!UNDO_INTENT_RE.test(customerText) || !validTripStateId(args.edit_id)) return { ok: false, args };
    return { ok: true, args };
  }

  return { ok: false, args };
}

export function buildLiveToolCallExecution({ op, args, state, customerText = '', priorTurns = [], turn = 1 }) {
  const text = String(customerText || '');
  const spans = {};
  const selectedCandidates = new Set();
  const commands = [];
  let seq = 0;
  const nextSpanId = (prefix) => {
    seq += 1;
    return `${prefix}-${seq}`;
  };
  if (op === 'search_places') {
    return {
      args,
      authority: { source: 'customer', id: 'current', commands: [], spans: {} },
    };
  }
  const sources = customerTurnSources(text, priorTurns, turn);
  if (op === 'save_plan') {
    if (!Array.isArray(args?.operations) || !args.operations.length || args.operations.length > 32) {
      return { args, authority: { source: 'customer', id: 'current', commands: [], spans: {} } };
    }
    const handles = new Map();
    const groundedOps = [];
    for (const entry of args.operations) {
      if (!entry || typeof entry !== 'object' || typeof entry.op !== 'string' || !entry.args || typeof entry.args !== 'object') {
        groundedOps.push(entry);
        continue;
      }
      const grounded = groundSingleOperation({
        op: entry.op, args: entry.args, state, sources, customerText: text, turn,
        spans, selectedCandidates, handles, nextSpanId,
      });
      const nextEntry = { op: entry.op, args: grounded.args, ...(entry.as ? { as: entry.as } : {}) };
      groundedOps.push(nextEntry);
      if (grounded.ok) {
        commands.push(nextEntry);
        if (entry.as && grounded.resolvedItem) handles.set(entry.as, grounded.resolvedItem);
      }
    }
    return {
      args: { authority: 'current', operations: groundedOps },
      authority: {
        source: 'customer',
        id: 'current',
        commands,
        spans,
        ...(selectedCandidates.size ? { selectedCandidates: [...selectedCandidates], researchKey: state?.research?.key } : {}),
      },
    };
  }

  const grounded = groundSingleOperation({
    op, args, state, sources, customerText: text, turn,
    spans, selectedCandidates, handles: new Map(), nextSpanId,
  });
  if (grounded.ok) commands.push({ op, args: grounded.args });
  return {
    args: grounded.args,
    authority: {
      source: 'customer',
      id: 'current',
      commands,
      spans,
      ...(selectedCandidates.size ? { selectedCandidates: [...selectedCandidates], researchKey: state?.research?.key } : {}),
    },
  };
}
