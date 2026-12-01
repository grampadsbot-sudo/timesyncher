import { normalizeTripThingName } from './trip-thing-name-shape.mjs';

const BOOKING_CLAIM_RE = /\b(?:is\s+now\s+(?:booked|reserved|purchased|confirmed)|(?:are|have\s+been)\s+(?:booked|reserved|purchased)|i(?:'ve|’ve|\s+have)?\s+(?:booked|reserved|purchased|paid\s+for|charged)|we(?:'ve|’ve|\s+have)?\s+(?:booked|reserved|purchased|paid\s+for)|booking\s+(?:is\s+)?confirmed|reservation\s+(?:is\s+)?confirmed|confirmation\s+(?:number|code)\s*(?:is|:|#)?\s*[a-z0-9-]{3,}|charged\s+(?:your|the)\s+(?:card|account))\b/i;
const BOOKING_NEGATION_RE = /\b(?:not|never|cannot|can't|can’t|do\s+not|don't|don’t|does\s+not|doesn't|doesn’t|haven't|haven’t|hasn't|hasn’t|won't|won’t|without)\s+(?:actually\s+|yet\s+)?$/i;
const DOLLAR_AMOUNT_RE = /\$\s*(\d[\d,]*(?:\.\d{1,2})?)|\b(\d[\d,]*(?:\.\d{1,2})?)\s+dollars?\b/gi;
const INTERNAL_JARGON_RE = /\b(?:the\s+vacation\s+state\s+i\s+can\s+see|vacation\s+state|trip\s+state|self\s+entry|active\s+since\s+turn|the\s+record\s+i\s+can\s+see|record\s+i\s+can\s+see|last_actions|tool_status|site_revision)\b/i;
const CAPABILITY_REFUSAL_RE = /\b(?:i\s+can(?:not|'t|’t)|chat\s+can(?:not|'t|’t)|i\s+am\s+unable\s+to|i'm\s+unable\s+to|i’m\s+unable\s+to)\s+(?:save|place|add|schedule|update|move|change|remove|delete|drop|unassign|set\s+(?:the\s+)?time|search|look\s+up|invite|send\s+(?:an?\s+)?invite|undo|revert)\b/i;
const VENUE_PHRASE_RE = /\b([A-Z][a-zA-Z0-9'’.-]+(?:\s+(?:of|the|at|on|by|in|and|&|[A-Z][a-zA-Z0-9'’.-]+)){0,4}\s+(?:Hotel|Resort|Inn|Suites|Lodge|Motel|Villa|Park|Parks|Arcade|Observatory|Museum|Aquarium|Zoo|Garden|Gardens|Pier|Lighthouse|Kingdom|Studios|Springs|Diner|Cafe|Café|Bistro|Grill|Restaurant|Steakhouse|Pizzeria|Tavern|Pub|Bar|Lounge|Brewery|Theater|Theatre|Hall|Center|Centre|Tower|Market|Plaza|Square|Village|Cove|Harbor|Marina|Club|House))\b/g;

function hasBookingClaim(text) {
  const source = String(text || '');
  const match = BOOKING_CLAIM_RE.exec(source);
  if (!match) return false;
  const before = source.slice(Math.max(0, match.index - 40), match.index);
  return !BOOKING_NEGATION_RE.test(before);
}

function dollarNumbersIn(text) {
  const values = [];
  DOLLAR_AMOUNT_RE.lastIndex = 0;
  for (const match of String(text || '').matchAll(DOLLAR_AMOUNT_RE)) {
    const raw = (match[1] || match[2] || '').replaceAll(',', '');
    const num = Number(raw);
    if (Number.isFinite(num)) values.push(num);
  }
  return values;
}

function groundedDollarNumbers(state, customerTurn) {
  const numbers = new Set(dollarNumbersIn(customerTurn));
  for (const fact of state?.capabilities?.product_facts || []) {
    for (const num of dollarNumbersIn(fact?.value)) numbers.add(num);
  }
  for (const fact of Object.values(state?.disclosed || {})) {
    for (const num of dollarNumbersIn(fact?.value)) numbers.add(num);
  }
  for (const cand of Object.values(state?.candidates || {})) {
    for (const line of cand?.facts || []) {
      for (const num of dollarNumbersIn(line)) numbers.add(num);
      const reported = /\breported\s+price:\s*(\d[\d,]*(?:\.\d{1,2})?)/i.exec(String(line || ''));
      if (reported) numbers.add(Number(reported[1].replaceAll(',', '')));
    }
  }
  for (const item of Object.values(state?.saved?.items || {})) {
    for (const num of dollarNumbersIn(item?.title)) numbers.add(num);
  }
  return numbers;
}

function fabricatedPriceAmounts(text, state, customerTurn) {
  const mentioned = dollarNumbersIn(text);
  if (!mentioned.length) return [];
  const allowed = groundedDollarNumbers(state, customerTurn);
  return [...new Set(mentioned.filter((num) => !allowed.has(num)))];
}

function groundedPlacePool(state, customerTurn) {
  const corpus = [
    customerTurn,
    state?.saved?.trip?.title,
    state?.saved?.trip?.destination,
    ...Object.values(state?.saved?.items || {}).map((item) => item?.title),
    ...Object.values(state?.candidates || {}).map((cand) => cand?.title),
    ...Object.values(state?.disclosed || {}).map((fact) => fact?.value),
    ...Object.values(state?.saved?.travelers || {}).map((t) => t?.name),
    ...Object.values(state?.saved?.collaborators || {}).map((c) => c?.name),
    ...Object.values(state?.saved?.invites || {}).map((inv) => inv?.name),
    ...(state?.research?.areas || []),
  ].filter(Boolean).map((entry) => String(entry));
  const normalized = corpus.map((entry) => normalizeTripThingName(entry)).filter(Boolean);
  return { raw: corpus.join('\n').toLowerCase(), normalized };
}

function unverifiedVenueMentions(text, state, customerTurn) {
  const source = String(text || '');
  const pool = groundedPlacePool(state, customerTurn);
  const unknown = [];
  VENUE_PHRASE_RE.lastIndex = 0;
  for (const match of source.matchAll(VENUE_PHRASE_RE)) {
    const phrase = match[1].trim();
    const norm = normalizeTripThingName(phrase);
    if (!norm) continue;
    const known = pool.raw.includes(phrase.toLowerCase())
      || pool.normalized.some((entry) => entry === norm || entry.includes(norm) || norm.includes(entry));
    if (!known) unknown.push(phrase);
  }
  return [...new Set(unknown)];
}

function falselyRefusesEnabledCapability(text, state) {
  const match = CAPABILITY_REFUSAL_RE.exec(String(text || ''));
  if (!match) return false;
  const actions = state?.capabilities?.actions || {};
  const phrase = match[0].toLowerCase();
  if (/\b(?:search|look\s+up)\b/.test(phrase)) return actions.search_places?.enabled === true;
  if (/\binvite\b/.test(phrase)) return actions.invite_collaborator?.enabled === true || actions.hold_invite?.enabled === true;
  if (/\b(?:undo|revert)\b/.test(phrase)) return actions.undo?.enabled === true;
  if (/\b(?:remove|delete|drop|unassign)\b/.test(phrase)) return actions.remove_item?.enabled === true;
  if (/\bset\s+(?:the\s+)?time\b/.test(phrase)) return actions.set_time?.enabled === true || actions.place_on_day?.enabled === true;
  return actions.save_plan?.enabled === true || actions.place_on_day?.enabled === true || actions.add_named_item?.enabled === true;
}

export function classifyTripStateRewriteFailure({ draft = '', quality = null, state = null, customerTurn = '', banned = false } = {}) {
  const text = String(draft || '').trim();
  const reasons = [];
  const guidance = [];
  if (banned) {
    reasons.push('banned_text');
    guidance.push('Remove internal template markers or disallowed phrasing.');
  }
  if (quality?.unbackedChangeClaim === true) {
    reasons.push('unbacked_change_claim');
    guidance.push('Do not claim you saved, placed, moved, changed, invited, or booked anything without a matching last_actions receipt.');
  }
  if (state?.capabilities?.booking !== true && hasBookingClaim(text)) {
    reasons.push('fabricated_booking_claim');
    guidance.push('Remove booking, purchase, or confirmation claims; chat only plans and saves itinerary details.');
  }
  const unverifiedPrices = fabricatedPriceAmounts(text, state, customerTurn);
  if (unverifiedPrices.length > 0) {
    reasons.push('fabricated_price_claim');
    guidance.push(`Remove unverified dollar prices (${unverifiedPrices.map((n) => `$${n}`).join(', ')}); use only recorded product_facts, candidate facts, or customer-stated budget.`);
  }
  if (quality?.jevFocus === 'payment_wording') {
    reasons.push('payment_wording');
    guidance.push('Avoid internal seat-cost labels; explain who is covered and recorded catalog facts in plain English.');
  }
  const unknownVenues = unverifiedVenueMentions(text, state, customerTurn);
  if (quality?.jevFocus === 'unnamed_place' || unknownVenues.length > 0) {
    reasons.push('invented_place');
    guidance.push(unknownVenues.length
      ? `Remove unverified place names (${unknownVenues.join(', ')}) and mention only places from saved items, candidates, or the customer turn.`
      : 'Remove any place not present in saved items, candidates, or the customer turn.');
  }
  if (INTERNAL_JARGON_RE.test(text)) {
    reasons.push('internal_jargon');
    guidance.push('Replace internal database/state terms with ordinary plain English.');
  }
  if (falselyRefusesEnabledCapability(text, state)) {
    reasons.push('capability_refusal');
    guidance.push('Do not say chat cannot perform an enabled action; offer to do it or ask for the missing detail.');
  }
  return {
    fatal: reasons.length > 0,
    reasons: [...new Set(reasons)],
    guidance: [...new Set(guidance)],
  };
}

export function formatStructuredRewriteFailure({ draft = '', quality = null, state = null, customerTurn = '', priorError = '' } = {}) {
  const parts = [];
  if (quality?.unbackedChangeClaim === true) {
    parts.push('unbacked change claim without matching last_actions receipt');
  }
  const classified = classifyTripStateRewriteFailure({ draft, quality, state, customerTurn });
  for (const reason of classified.reasons) {
    if (reason === 'unbacked_change_claim') continue;
    parts.push(reason);
  }
  const focus = String(quality?.jevFocus || '').trim();
  if (focus && focus !== 'keep') parts.push(`jev fix_focus ${focus}`);
  const score = Number(quality?.score);
  if (Number.isFinite(score) && score <= 2) parts.push(`score ${score}`);
  if (priorError === 'rewrite_near_draft') parts.push('previous rewrite was too close to the draft; write a clearly distinct grounded reply');
  else if (priorError && !parts.includes(priorError)) parts.push(`prior_error ${priorError}`);
  if (classified.guidance.length) parts.push(`fix: ${classified.guidance.join(' ')}`);
  const nextTask = String(state?.next_steps?.[0]?.task || '').trim();
  const topAsk = String(state?.open_asks?.[0]?.text || '').trim();
  if (focus === 'misses_ask' && (topAsk || nextTask)) {
    parts.push(`advance: ${topAsk || nextTask}`);
  }
  return parts.join('; ');
}

export function buildSafeGroundedTripStateReply({ state = null, customerTurn = '' } = {}) {
  if (!state || typeof state !== 'object') return null;
  const saved = state.saved || {};
  const items = Object.values(saved.items || {}).map((item) => String(item?.title || '').trim()).filter(Boolean);
  const candidates = Object.values(state.candidates || {}).map((cand) => String(cand?.title || '').trim()).filter(Boolean);
  const lastActions = Array.isArray(state.last_actions) ? state.last_actions : [];
  const heldInvites = Object.values(saved.invites || {}).filter((inv) => inv?.status === 'held');
  const hasConcreteState = items.length > 0 || candidates.length > 0 || lastActions.length > 0 || heldInvites.length > 0;
  if (!hasConcreteState) return null;

  const destination = String(saved.trip?.destination || '').trim();
  const label = destination ? `your ${destination} vacation` : 'your vacation';
  const sentences = [];
  if (lastActions.length > 0) {
    const names = items.slice(0, 3);
    sentences.push(names.length
      ? `I updated ${label} and currently have ${names.join(', ')} saved.`
      : `I applied the verified update to ${label}.`);
  } else if (items.length > 0) {
    const listed = items.slice(0, 3).join(', ');
    sentences.push(`I haven’t made any new changes to ${label} yet; your saved itinerary currently includes ${listed}.`);
  } else if (candidates.length > 0) {
    const listed = candidates.slice(0, 3).join(', ');
    sentences.push(`I haven’t saved any changes to ${label} yet, and verified options ready to review include ${listed}.`);
  } else if (heldInvites.length > 0) {
    const names = heldInvites.map((inv) => inv.name).filter(Boolean).join(', ') || 'your family member';
    sentences.push(`No email invite has been sent yet; the invite for ${names} is still on hold until you ask me to send it.`);
  }

  const unassignedTitles = (saved.unassigned || [])
    .map((id) => saved.items?.[id]?.title)
    .filter(Boolean)
    .slice(0, 2);
  const hasLodging = Object.keys(saved.lodging || {}).length > 0
    || Object.values(saved.items || {}).some((item) => item?.type === 'hotel');
  const dayCount = Object.keys(saved.days || {}).length;
  if (unassignedTitles.length > 0) {
    sentences.push(`Which day and time would you like for ${unassignedTitles.join(' and ')}?`);
  } else if (dayCount >= 2 && !hasLodging) {
    sentences.push('Would you like me to look up hotel options or adjust any of your planned days next?');
  } else if (heldInvites.length > 0 && items.length > 0) {
    const who = heldInvites[0].name || 'your collaborator';
    sentences.push(`Would you like to adjust any days or let me know if you want to send the invite for ${who}?`);
  } else {
    sentences.push('What would you like to add, move, or check next?');
  }

  const reply = sentences.join(' ').trim();
  const check = classifyTripStateRewriteFailure({
    draft: reply,
    quality: { judged: true, score: 4, unbackedChangeClaim: false, jevFocus: 'keep' },
    state,
    customerTurn,
  });
  return check.fatal ? null : reply;
}

export function selectTripStateRewriteOutcome({
  pending,
  rewrite,
  failReason,
  draftGrounded,
  state,
  customerTurn,
  ungroundedReply,
  unbackedRewrite,
  isBanned,
}) {
  const rewritePassed = !rewrite.attempt.error;
  const rewriteCheck = rewrite.rewritten && rewrite.quality?.judged === true
    ? classifyTripStateRewriteFailure({
      draft: rewrite.rewritten, quality: rewrite.quality, state, customerTurn, banned: Boolean(isBanned(rewrite.rewritten)),
    })
    : { fatal: true, reasons: ['rewrite_unavailable'] };
  const draftCheck = pending?.draft && pending?.quality?.judged === true
    ? classifyTripStateRewriteFailure({
      draft: pending.draft, quality: pending.quality, state, customerTurn, banned: Boolean(isBanned(pending.draft)),
    })
    : { fatal: true, reasons: ['draft_unavailable'] };
  const benignRewriteShip = !rewritePassed && !draftGrounded && !rewriteCheck.fatal && Number(rewrite.quality?.score) >= 2;
  const benignDraftShip = !rewritePassed && !draftGrounded && !benignRewriteShip && !draftCheck.fatal
    && Number(pending?.quality?.score) >= 2;
  const usedFallback = !rewritePassed && !draftGrounded && !benignRewriteShip && !benignDraftShip
    && (failReason === 'rewrite_ungrounded' || failReason === unbackedRewrite);
  const groundedFallback = usedFallback ? buildSafeGroundedTripStateReply({ state, customerTurn }) : null;
  const fallbackReply = groundedFallback || ungroundedReply;
  const groundedDraft = draftGrounded || benignDraftShip ? String(pending?.draft || '').trim() : '';
  const shippedRewrite = rewritePassed || benignRewriteShip;
  const shippedText = shippedRewrite ? rewrite.rewritten : (usedFallback ? fallbackReply : groundedDraft);
  const baseShippedQuality = shippedRewrite ? rewrite.quality : pending?.quality;
  const shippedQuality = benignRewriteShip || benignDraftShip
    ? {
      ...(baseShippedQuality || { judged: true }),
      wantsRewrite: false,
      hardFlag: false,
      unbackedChangeClaim: false,
      disposition: 'keep',
      score: Math.max(3, Number(baseShippedQuality?.score) || 3),
    }
    : baseShippedQuality;
  const diagnosticFailReason = rewritePassed
    ? ''
    : benignRewriteShip
      ? `benign_rewrite_shipped:${failReason || 'rewrite_ungrounded'}`
      : benignDraftShip
        ? `benign_draft_shipped:${failReason || 'rewrite_not_shipped'}`
        : (failReason || 'rewrite_not_shipped');
  return {
    shippedRewrite,
    usedFallback,
    groundedFallback,
    shippedText,
    shippedQuality,
    diagnosticFailReason,
  };
}
