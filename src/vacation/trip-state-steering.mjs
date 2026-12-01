import { digestTripState } from './trip-state-action-site.mjs';
import { proactivePlanBlocks } from './trip-state-action-input.mjs';

const VALID_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/;
const SEARCH_ASK_RE = /\b(?:find|search|look\s+up|recommend|suggest|options?\s+for|ideas?\s+for|where\s+(?:should|can)\s+we|best\s+(?:hotels?|parks?|restaurants?|places?|dining|food|resorts?))\b/i;
const ACTION_ASK_RE = /\b(?:add|put|place|move|shift|change|reschedule|schedule|set\s+(?:the\s+)?time|undo|revert|remove|invite|send\s+(?:the\s+)?invite|give\b[^.!?]{0,40}\b(?:edit|view|collaborator)\s+access)\b/i;
const QUESTION_START_RE = /^(?:what|where|when|which|who|how|can|could|would|should|will|do|does|is|are)\b/i;
const LODGING_RE = /\b(?:hotel|hotels|resort|resorts|lodging|stay|check-?in|check-?out|room|inn|suites?)\b/i;
const TIME_RE = /\b(?:time|times|clock|\d{1,2}(?::\d{2})?\s*[ap]\.?m\.?|morning|afternoon|evening|earlier|later)\b/i;
const INVITE_RE = /\b(?:invite|invites|collaborator|edit\s+access|view\s+access|share|sharing)\b/i;
const ACK_ONLY_RE = /^(?:thanks?|thank\s+you|ok|okay|sounds?\s+good|looks?\s+good|great|awesome|perfect|got\s+it|cool|nice)[.!?\s]*$/i;

function clip(value, max = 280) {
  const clean = String(value || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

function safeId(prefix, raw) {
  const cleaned = String(raw || '').replace(/[^a-zA-Z0-9._-]/g, '-').replace(/^-+/, '');
  const candidate = `${prefix}-${cleaned}`;
  if (VALID_ID_RE.test(candidate)) return candidate;
  return `${prefix}-${digestTripState(String(raw || '')).slice(0, 24)}`;
}

function validRefs(refs) {
  return [...new Set((Array.isArray(refs) ? refs : []).filter((id) => typeof id === 'string' && VALID_ID_RE.test(id)))];
}

function normalizeAskKey(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function refsForText(text, saved) {
  const lower = String(text || '').toLowerCase();
  const refs = [];
  for (const [id, item] of Object.entries(saved?.items || {})) {
    const title = String(item?.title || '').trim().toLowerCase();
    if (title.length >= 3 && lower.includes(title)) refs.push(id);
  }
  for (const [id, day] of Object.entries(saved?.days || {})) {
    if (day?.date && lower.includes(day.date.toLowerCase())) refs.push(id);
  }
  for (const [id, invite] of Object.entries(saved?.invites || {})) {
    const name = String(invite?.name || '').trim().toLowerCase();
    if (name.length >= 2 && lower.includes(name)) refs.push(id);
  }
  return validRefs(refs).slice(0, 6);
}

function extractTurnAsks(text, saved) {
  const raw = String(text || '').trim();
  if (!raw || ACK_ONLY_RE.test(raw)) return [];
  const sentences = raw.split(/(?<=[.!?])\s+|\n+/).map((part) => part.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const found = [];
  const seen = new Set();
  for (const sentence of sentences) {
    if (sentence.length < 6 || ACK_ONLY_RE.test(sentence)) continue;
    const isQuestion = sentence.includes('?') || QUESTION_START_RE.test(sentence);
    const isSearch = SEARCH_ASK_RE.test(sentence);
    const isAction = ACTION_ASK_RE.test(sentence);
    if (!isQuestion && !isSearch && !isAction) continue;
    const key = normalizeAskKey(sentence);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    found.push({
      id: `ask-turn-${digestTripState(key).slice(0, 24)}`,
      text: clip(sentence, 280),
      refs: refsForText(sentence, saved),
      actionable: isSearch || isAction,
      isSearch,
      isAction,
    });
    if (found.length >= 3) break;
  }
  return found;
}

function askSatisfiedByTurn(ask, { saved, lastActions, toolStatus }) {
  const ops = new Set((Array.isArray(lastActions) ? lastActions : []).map((row) => row?.op).filter(Boolean));
  const actionRefs = new Set((Array.isArray(lastActions) ? lastActions : []).flatMap((row) => row?.refs || []));
  const searchFound = (Array.isArray(toolStatus) ? toolStatus : []).some((row) => row?.op === 'search_places' && row.result === 'found');
  if (ask.refs?.some((ref) => actionRefs.has(ref))) return 'Verified via trip action.';
  if (SEARCH_ASK_RE.test(ask.text) && searchFound) return 'Verified search options returned.';
  if (LODGING_RE.test(ask.text) && ops.has('set_stay')) return 'Lodging saved on the itinerary.';
  if (TIME_RE.test(ask.text) && (ops.has('set_time') || ops.has('place_on_day'))) return 'Updated schedule timing.';
  if (INVITE_RE.test(ask.text) && (ops.has('hold_invite') || ops.has('invite_collaborator'))) return 'Updated collaborator invite status.';
  if (/\b(?:undo|revert)\b/i.test(ask.text) && ops.has('undo')) return 'Reverted the requested edit.';
  if (/\b(?:remove|delete|drop|take\s+off|take\s+out|clear|unassign|cut|omit|exclude|skip|cancel|get\s+rid)\b/i.test(ask.text) && ops.has('remove_item')) return 'Removed the requested item from the itinerary.';
  if (ops.has('save_plan') && ACTION_ASK_RE.test(ask.text)) return 'Applied requested plan update.';
  return null;
}

function hasAssignedHotel(saved) {
  if (Object.keys(saved?.lodging || {}).length > 0) return true;
  return Object.values(saved?.days || {}).some((day) =>
    (day?.assigned || []).some((row) => row?.type === 'hotel' || saved?.items?.[row?.item]?.type === 'hotel'),
  );
}

function orderedDays(saved) {
  return Object.entries(saved?.days || {})
    .sort(([, a], [, b]) => String(a?.date || '').localeCompare(String(b?.date || '')));
}

export function deriveTripStateSteering({
  saved,
  capabilities,
  candidates = {},
  research = null,
  lastActions = [],
  toolStatus = [],
  previousOpenAsks = [],
  previousAnswered = [],
  text = '',
  turn = 1,
  explicitNextSteps = null,
} = {}) {
  const activeTurn = Math.max(1, Number.isInteger(turn) ? turn : 1);
  const openMap = new Map();
  const answeredList = Array.isArray(previousAnswered) ? previousAnswered.map((entry) => ({ ...entry })) : [];
  const answeredIds = new Set(answeredList.map((entry) => entry.id));
  const markDone = (ask, outcome) => {
    if (answeredIds.has(ask.id)) return;
    answeredIds.add(ask.id);
    answeredList.push({
      id: ask.id,
      text: clip(ask.text, 280),
      first_turn: Math.max(1, Number(ask.first_turn) || activeTurn),
      status: 'done',
      outcome: clip(outcome, 280),
      turn: activeTurn,
      refs: validRefs(ask.refs),
    });
  };

  const unassignedSet = new Set(Array.isArray(saved?.unassigned) ? saved.unassigned : []);
  const invites = saved?.invites && typeof saved.invites === 'object' ? saved.invites : {};
  const hotelSet = hasAssignedHotel(saved);
  const gapSet = new Set(Array.isArray(research?.gaps) ? research.gaps : []);

  for (const prev of Array.isArray(previousOpenAsks) ? previousOpenAsks : []) {
    if (!prev || typeof prev.id !== 'string' || !VALID_ID_RE.test(prev.id)) continue;
    if (prev.id.startsWith('ask-place-')) {
      const ref = prev.refs?.[0];
      if (!ref || !saved?.items?.[ref] || !unassignedSet.has(ref)) {
        markDone(prev, 'Placed on the itinerary.');
        continue;
      }
    } else if (prev.id.startsWith('ask-invite-')) {
      const ref = prev.refs?.[0];
      if (!ref || invites[ref]?.status !== 'held') {
        markDone(prev, 'Invite status updated.');
        continue;
      }
    } else if (prev.id === 'ask-lodging') {
      if (hotelSet) {
        markDone(prev, 'Lodging saved on the itinerary.');
        continue;
      }
    } else if (prev.id.startsWith('ask-gap-')) {
      if (!gapSet.has(prev.text)) {
        markDone(prev, 'Research gap resolved.');
        continue;
      }
    } else {
      const actionOutcome = askSatisfiedByTurn(prev, { saved, lastActions, toolStatus });
      if (actionOutcome) {
        markDone(prev, actionOutcome);
        continue;
      }
      const isActionable = SEARCH_ASK_RE.test(prev.text) || ACTION_ASK_RE.test(prev.text);
      if (!isActionable && Number(prev.turn) < activeTurn && String(text || '').trim()) {
        markDone(prev, 'Addressed in prior turn.');
        continue;
      }
    }
    openMap.set(prev.id, {
      id: prev.id,
      text: clip(prev.text, 280),
      first_turn: Math.max(1, Number(prev.first_turn) || activeTurn),
      status: prev.status === 'needs_info' ? 'needs_info' : 'open',
      outcome: null,
      turn: Math.max(1, Number(prev.turn) || activeTurn),
      refs: validRefs(prev.refs),
    });
  }

  for (const extracted of extractTurnAsks(text, saved)) {
    const satisfied = askSatisfiedByTurn(extracted, { saved, lastActions, toolStatus });
    if (satisfied) {
      openMap.delete(extracted.id);
      markDone({ ...extracted, first_turn: activeTurn }, satisfied);
      continue;
    }
    const existing = openMap.get(extracted.id);
    openMap.set(extracted.id, {
      id: extracted.id,
      text: extracted.text,
      first_turn: existing?.first_turn ?? activeTurn,
      status: 'open',
      outcome: null,
      turn: activeTurn,
      refs: validRefs([...(existing?.refs || []), ...extracted.refs]),
    });
  }

  for (const itemId of [...unassignedSet].slice(0, 3)) {
    const title = saved?.items?.[itemId]?.title;
    if (!title) continue;
    const id = safeId('ask-place', itemId);
    const existing = openMap.get(id);
    openMap.set(id, {
      id,
      text: clip(`Choose a day and time for ${title}.`, 280),
      first_turn: existing?.first_turn ?? activeTurn,
      status: 'needs_info',
      outcome: null,
      turn: existing?.turn ?? activeTurn,
      refs: validRefs([itemId]),
    });
  }

  for (const [inviteId, invite] of Object.entries(invites)) {
    if (invite?.status !== 'held') continue;
    const id = safeId('ask-invite', inviteId);
    const existing = openMap.get(id);
    const who = invite.name || 'the collaborator';
    openMap.set(id, {
      id,
      text: clip(`Confirm whether to send the ${invite.access} invite to ${who}.`, 280),
      first_turn: existing?.first_turn ?? activeTurn,
      status: 'needs_info',
      outcome: null,
      turn: existing?.turn ?? activeTurn,
      refs: validRefs([inviteId]),
    });
  }

  const days = orderedDays(saved);
  const destination = String(saved?.trip?.destination || '').trim();
  if (saved?.read === 'current' && days.length >= 2 && !hotelSet && destination) {
    const existing = openMap.get('ask-lodging');
    openMap.set('ask-lodging', {
      id: 'ask-lodging',
      text: clip(`Choose lodging with check-in and check-out for ${destination}.`, 280),
      first_turn: existing?.first_turn ?? activeTurn,
      status: 'needs_info',
      outcome: null,
      turn: existing?.turn ?? activeTurn,
      refs: [],
    });
  }

  const open_asks = [...openMap.values()].slice(0, 8);
  const answered = answeredList.slice(-24);

  if (Array.isArray(explicitNextSteps) && explicitNextSteps.length > 0 && explicitNextSteps.length <= 3) {
    return { open_asks, answered, next_steps: explicitNextSteps };
  }

  const next_steps = [];
  const pushStep = (step) => {
    if (next_steps.length >= 3) return;
    if (next_steps.some((existing) => existing.kind === step.kind && existing.task === step.task)) return;
    next_steps.push({
      kind: step.kind,
      task: clip(step.task, 280),
      refs: validRefs(step.refs).slice(0, 8),
      ...(Array.isArray(step.missing_inputs) && step.missing_inputs.length ? { missing_inputs: step.missing_inputs } : {}),
    });
  };

  const canSearch = capabilities?.actions?.search_places?.enabled === true;
  const currentTurnAsks = open_asks.filter((ask) => ask.id.startsWith('ask-turn-') && ask.turn === activeTurn);
  for (const ask of currentTurnAsks) {
    if (SEARCH_ASK_RE.test(ask.text) && canSearch) {
      pushStep({ kind: 'act', task: `Search verified place options for: ${ask.text}`, refs: ask.refs });
    } else if (ACTION_ASK_RE.test(ask.text)) {
      pushStep({ kind: 'act', task: `Apply or clarify customer request: ${ask.text}`, refs: ask.refs });
    } else {
      pushStep({ kind: 'answer', task: `Answer customer question: ${ask.text}`, refs: ask.refs });
    }
  }

  const carryOverAsks = open_asks.filter((ask) => ask.id.startsWith('ask-turn-') && ask.turn < activeTurn);
  for (const ask of carryOverAsks) {
    pushStep({ kind: 'propose', task: `Follow up on open request: ${ask.text}`, refs: ask.refs });
  }

  if (unassignedSet.size > 0) {
    const ids = [...unassignedSet].slice(0, 4);
    const titles = ids.map((id) => saved?.items?.[id]?.title).filter(Boolean).join(', ');
    pushStep({
      kind: 'act',
      task: `Place unassigned saved items (${titles || ids.length}) onto trip days.`,
      refs: ids,
    });
  }

  const candEntries = Object.entries(candidates && typeof candidates === 'object' ? candidates : {});
  if (days.length >= 2 && !hotelSet) {
    const hotelCands = candEntries.filter(([, cand]) => cand?.type === 'hotel').slice(0, 3);
    if (hotelCands.length) {
      const names = hotelCands.map(([, cand]) => cand.title).join(', ');
      pushStep({
        kind: 'propose',
        task: `Recommend verified lodging (${names}) and confirm check-in and check-out.`,
        refs: hotelCands.map(([id]) => id),
      });
    } else if (canSearch && destination) {
      pushStep({
        kind: 'act',
        task: `Search for verified lodging options in ${destination} or ask for hotel preferences.`,
        refs: [],
      });
    } else {
      pushStep({
        kind: 'ask',
        task: `Ask about lodging preferences or a hotel name${destination ? ` in ${destination}` : ''}.`,
        refs: [],
      });
    }
  }

  const emptyDays = days.filter(([, day]) => !(day?.assigned || []).length);
  if (emptyDays.length > 0) {
    const dates = emptyDays.slice(0, 3).map(([, day]) => day.date).join(', ');
    pushStep({
      kind: 'propose',
      task: `Fill open itinerary days (${dates}) with verified activities and meals.`,
      refs: emptyDays.slice(0, 4).map(([id]) => id),
    });
  }

  const placeholderOnlyDays = days.filter(([, day]) => {
    const rows = day?.assigned || [];
    return rows.length > 0 && rows.every((row) => Object.hasOwn(proactivePlanBlocks, saved?.items?.[row.item]?.title || ''));
  });
  if (placeholderOnlyDays.length > 0) {
    const dates = placeholderOnlyDays.slice(0, 3).map(([, day]) => day.date).join(', ');
    pushStep({
      kind: 'propose',
      task: `Suggest concrete parks, activities, or dining to replace flexible placeholders on ${dates}.`,
      refs: placeholderOnlyDays.slice(0, 4).map(([id]) => id),
    });
  }

  const heldInvites = Object.entries(invites).filter(([, row]) => row?.status === 'held');
  if (heldInvites.length > 0) {
    const names = heldInvites.map(([, row]) => row.name).filter(Boolean).join(', ') || 'your collaborator';
    pushStep({
      kind: 'ask',
      task: `Confirm with the owner if and when to send the held invite for ${names}.`,
      refs: heldInvites.slice(0, 3).map(([id]) => id),
    });
  }

  const savedTitles = new Set(Object.values(saved?.items || {}).map((item) => String(item?.title || '').toLowerCase()));
  const freshCands = candEntries.filter(([, cand]) => cand?.type !== 'hotel' && !savedTitles.has(String(cand?.title || '').toLowerCase())).slice(0, 3);
  if (freshCands.length > 0) {
    const names = freshCands.map(([, cand]) => cand.title).join(', ');
    pushStep({
      kind: 'propose',
      task: `Offer verified options (${names}) to round out the itinerary.`,
      refs: freshCands.map(([id]) => id),
    });
  }

  const untimedOrProposed = days.flatMap(([, day]) => (day?.assigned || []).filter((row) => !row.time || row.proposed_by === 'system'));
  if (untimedOrProposed.length > 0) {
    pushStep({
      kind: 'ask',
      task: `Confirm preferred times or adjustments for scheduled stops${destination ? ` in ${destination}` : ''}.`,
      refs: untimedOrProposed.slice(0, 4).map((row) => row.id),
    });
  }

  if (!next_steps.length) {
    if (destination && days.length > 0) {
      pushStep({
        kind: 'ask',
        task: `Review the ${destination} itinerary for timing tweaks, dining picks, or sharing options.`,
        refs: [],
      });
    } else {
      pushStep({
        kind: 'ask',
        task: 'Ask for destination, dates, travelers, and interests to start building the itinerary.',
        refs: [],
      });
    }
  }

  return { open_asks, answered, next_steps };
}
