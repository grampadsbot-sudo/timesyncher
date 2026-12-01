import { parseTimeToHHMM } from './chat-itinerary-edit-day.mjs';
import { digestTripState, tripItemKinds } from './trip-state-action-site.mjs';
import { isTripThingName, normalizeTripThingName, tripThingNameInText } from './trip-thing-name-shape.mjs';

const argumentsByAction = {
  add_named_item: ['type', 'label', 'evidence', 'details', 'day', 'role', 'time', 'time_evidence'],
  add_from_search: ['candidate', 'day', 'role', 'replace_hotel', 'time', 'time_evidence'],
  place_on_day: ['item', 'day', 'role', 'time', 'time_evidence', 'before', 'move', 'occurrence'],
  remove_item: ['item', 'day', 'occurrence'],
  set_time: ['item', 'day', 'role', 'time', 'time_evidence', 'move'],
  set_stay: ['hotel', 'check_in', 'check_out', 'check_in_time', 'check_out_time', 'check_in_evidence', 'check_out_evidence'],
  hold_invite: ['name', 'access'],
  invite_collaborator: ['name', 'email', 'access', 'send_request'],
  search_places: ['area', 'category', 'criteria'],
  undo: ['edit_id'],
  save_plan: ['operations', 'authority'],
};

const WORD_TOKEN_RE = /[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}\p{N}]+)*/gu;
const ARTICLES = new Set(['a', 'an', 'the']);
const TITLE_LINKERS = new Set(['a', 'an', 'the', 'of', 'and', 'at', 'by', 'for', 'from', 'in', 'on', 'to', 'with', 'de', 'la', 'del', 'el', 'los', 'las']);
const LEADING_FRAGMENT_WORDS = new Set([
  'and', 'or', 'but', 'so', 'because', 'if', 'when', 'while', 'unless', 'though',
  'although', 'since', 'until', 'then', 'also', 'plus', 'except', 'instead', 'otherwise', 'however',
  'with', 'without', 'for', 'from', 'to', 'into', 'onto', 'in', 'on', 'at', 'by', 'about',
  'after', 'before', 'during', 'between', 'near', 'around', 'over', 'under', 'through', 'across', 'toward', 'towards',
  'any', 'some', 'other', 'another', 'more', 'less', 'most', 'all', 'every', 'either', 'neither', 'such',
  'what', 'which', 'who', 'whom', 'whose', 'where', 'how', 'why',
  'hi', 'hey', 'hello', 'ok', 'okay', 'yes', 'yeah', 'yep', 'yup', 'sure', 'thanks', 'thank', 'please', 'sorry',
  'actually', 'maybe', 'probably', 'possibly', 'definitely', 'just', 'really', 'basically', 'honestly',
  'wait', 'hmm', 'well', 'keep', 'keeping', 'make', 'making', 'add', 'adding', 'put', 'putting',
  'move', 'moving', 'change', 'changing', 'switch', 'switching', 'skip', 'skipping', 'remove', 'removing',
  'drop', 'dropping', 'swap', 'swapping', 'check', 'checking', 'find', 'finding', 'look', 'looking',
  'want', 'wanting', 'need', 'needing', 'prefer', 'preferring', 'try', 'trying', 'plan', 'planning',
  'tell', 'show', 'give', 'let', 'lets', 'send', 'invite', 'share', 'save', 'lock', 'confirm',
  'repeat', 'use', 'apply', 'avoid', 'avoiding', 'limit', 'limiting', 'remember', 'note', 'notes',
  'hold', 'holding', 'pause', 'stop', 'cancel', 'leave', 'exclude', 'omit', 'delete', 'forget', 'nix',
]);
const BARE_META_NOUNS = new Set([
  'note', 'notes', 'plan', 'plans', 'trip', 'trips', 'vacation', 'vacations', 'itinerary',
  'schedule', 'schedules', 'budget', 'details', 'detail', 'summary', 'change', 'changes',
  'option', 'options', 'idea', 'ideas', 'update', 'updates', 'question', 'questions',
  'access', 'invite', 'invites', 'collaborator', 'collaborators', 'permission', 'permissions',
  'account', 'email', 'emails', 'link', 'links', 'pdf', 'keepsake', 'book', 'list', 'lists',
  'item', 'items', 'thing', 'things', 'stuff', 'day', 'days', 'date', 'dates', 'time', 'times',
  'hour', 'hours', 'price', 'pricing', 'cost', 'costs', 'fee', 'fees', 'seat', 'seats',
  'coupon', 'promo', 'test', 'testing', 'harness', 'tbd', 'none', 'nothing', 'anything',
  'something', 'everything',
]);
const INTERNAL_SLUG_RE = /^(?:shell|intake|trip|place|item)-[a-z0-9-]+$/i;
const LEADING_MARKUP_RE = /^(?:[-*•>#]|\d+[.)]\s)/;
const INLINE_GARBAGE_RE = /\*\*|__|`|https?:\/\/|\/shared\/|@|\.{3}|\u2026|\|/i;
const TRAILING_PUNCT_RE = /[,;:\-\u2013\u2014]\s*$/;
const TRAILING_FUNCTION_WORD_RE = /\b(?:and|or|but|with|without|for|to|in|on|at|of|the|a|an|if|so|that|which|from|about|into|onto|because|while|when|than|as)\s*$/i;
const CLAUSE_CONTRACTION_RE = /\b(?:i|we|you|they|he|she|it|that|what|there|here|who|let)(?:'|’)(?:m|re|ve|d|ll|s)\b|\b(?:don|doesn|didn|won|wouldn|can|couldn|shouldn|isn|aren|wasn|weren|hasn|haven|hadn)(?:'|’)t\b/i;
const INDEFINITE_OR_META_WORD_RE = /\b(?:anything|something|everything|nothing|anyone|someone|everyone|nobody|whatever|whenever|wherever|harness)\b/i;
const META_CONVERSATION_RE = /\$\s*\d|\b(?:per\s+(?:year|night|person|day|seat)|budget|mid-?range|low-?cost|affordable|expensive|coupon|promo\s+code|household\s+plan|unlimited\s+vacations|collaborat\w*|edit\s+access|view\s+access|email\s+invite|website\s+edit\w*|keepsake|itinerary|travel\s+summary|app\s+steps|account\s+holder|seat\s+price|the\s+plan|the\s+trip|the\s+schedule|trip\s+notes|change\s+anything|while\s+that(?:'|’)s\s+open)\b/i;
const PARTY_COMPOSITION_RE = /\b(?:\d+\s+(?:adults?|kids?|children|teens?|people|travelers?|guests?|days?|nights?|parents?)|ages?\s+\d+|twins?\s+age|family\s+of\s+\d+|my\s+(?:wife|husband|spouse|partner|kids?|children|son|daughter|family|mom|dad|sister|brother|friend))\b/i;
const BARE_TIME_LABEL_RE = /^(?:day\s*\d+|(?:mon|tues?|wed(?:nes)?|thur?s?|fri|sat(?:ur)?|sun)(?:day)?|morning|afternoon|evening|night|tonight|tomorrow|today|first\s+day|last\s+day|arrival\s+day|departure\s+day|early\s+entry|early\s+bedtime|midday|later)$/i;
const SPELLED_LARGE_NUMBER_RE = /\b(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion)\b/i;
const KEYBOARD_MASH_RE = /\b(?:asdf\w*|qwerty\w*|zxcv\w*|hjkl\w*|foo\s*bar|lorem\s+ipsum)\b|(.)\1{3,}/i;
const TRAVEL_VENUE_CUE_RE = /\b(?:hotel|hotels|inn|inns|resort|resorts|lodge|lodges|motel|suite|suites|stay|villa|cabin|hostel|camp|campground|airbnb|bnb|park|parks|garden|gardens|museum|museums|aquarium|zoo|beach|beaches|pier|lighthouse|trail|trails|hike|hiking|walk|walking|stroll|tour|tours|cruise|cruises|ferry|boat|boating|sail|sailing|island|bay|lake|river|falls|waterfall|canyon|mountain|overlook|observatory|center|centre|hall|theater|theatre|cinema|stage|arena|stadium|pool|spa|golf|surf|surfing|snorkel|snorkeling|kayak|kayaking|paddleboard|ride|rides|coaster|kingdom|world|studios|springs|village|square|plaza|market|mall|shop|shops|shopping|store|stores|outlet|boutique|bakery|cafe|coffee|diner|grill|kitchen|bistro|tavern|pub|bar|bars|lounge|brewery|winery|restaurant|restaurants|steakhouse|pizzeria|pizza|sushi|tacos|bbq|barbecue|seafood|breakfast|brunch|lunch|dinner|meal|meals|food|ice\s+cream|gelato|flight|flights|airline|airport|shuttle|train|rail|bus|tram|taxi|transfer|car|rental|transport|parking|show|shows|concert|concerts|parade|fireworks|festival|exhibit|gallery|castle|palace|temple|church|cathedral|chapel|bridge|tower|monument|memorial|fort|mission|ranch|farm|orchard|vineyard|sanctuary|preserve|reserve|forest|woods|cove|harbor|harbour|marina|wharf|boardwalk|promenade|waterfront|downtown|district|quarter|street|avenue|road|boulevard|drive|way|club|house|room|court|terrace|pavilion|station|terminal|port|dock|landing|point|cape|cliff|bluff|peak|summit|valley|creek|waterpark|arcade|bowling|safari|picnic|swim|swimming|rest|nap|downtime|break|backup)\b/i;
const PRECEDING_NEGATION_RE = /\b(?:don(?:'|’)t|do\s+not|doesn(?:'|’)t|does\s+not|didn(?:'|’)t|did\s+not|won(?:'|’)t|will\s+not|wouldn(?:'|’)t|would\s+not|can(?:'|’)t|cannot|couldn(?:'|’)t|shouldn(?:'|’)t|isn(?:'|’)t|aren(?:'|’)t|no|not|never|without|neither|nor|skip|skipping|avoid|avoiding|exclude|excluding|omit|omitting|drop|dropping|remove|removing|delete|deleting|cancel|canceling|cancelling|hold\s+off(?:\s+on)?|pass\s+on|leave\s+out|stay\s+away\s+from|never\s+mind(?:\s+about)?|forget(?:\s+about)?|nix)\b/i;
const TRAILING_NEGATION_RE = /^\s*(?:is\s+not|isn(?:'|’)t|are\s+not|aren(?:'|’)t|not\s+(?:needed|wanted|necessary|included|for\s+us)|no\s+thanks|skip\b|off\s+the\s+table)\b/i;
const CLAUSE_RESET_RE = /(?:[.!?;\n:]|\b(?:but|instead|however|rather)\b|,\s*(?:and\s+)?(?:please\s+)?(?:add|save|include|put|keep|visit|schedule|book|plan)\b)/gi;

function unwrapQuotes(value) {
  const trimmed = String(value || '').normalize('NFKC').trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'") || (first === '“' && last === '”') || (first === '‘' && last === '’')) {
      return trimmed.slice(1, -1).trim();
    }
  }
  return trimmed;
}

export function isValidTripStateItemLabel(rawLabel) {
  if (typeof rawLabel !== 'string' || rawLabel.length > 280) return false;
  const cleaned = unwrapQuotes(rawLabel);
  if (cleaned.length < 2 || !isTripThingName(cleaned)) return false;
  if (INTERNAL_SLUG_RE.test(cleaned) || LEADING_MARKUP_RE.test(cleaned) || INLINE_GARBAGE_RE.test(cleaned) || TRAILING_PUNCT_RE.test(cleaned)) {
    return false;
  }
  if ((cleaned.match(/\(/g) || []).length !== (cleaned.match(/\)/g) || []).length) return false;
  if (CLAUSE_CONTRACTION_RE.test(cleaned) || INDEFINITE_OR_META_WORD_RE.test(cleaned)
    || META_CONVERSATION_RE.test(cleaned) || PARTY_COMPOSITION_RE.test(cleaned)
    || BARE_TIME_LABEL_RE.test(cleaned) || TRAILING_FUNCTION_WORD_RE.test(cleaned)
    || KEYBOARD_MASH_RE.test(cleaned)) {
    return false;
  }
  const raw = cleaned.match(WORD_TOKEN_RE) || [];
  if (!raw.length) return false;
  const tokens = raw.map((word) => word.toLowerCase().replaceAll('’', "'"));
  const start = ARTICLES.has(tokens[0]) ? 1 : 0;
  const folded = cleaned.normalize('NFD').replace(/\p{M}/gu, '');
  const hasTravelCue = TRAVEL_VENUE_CUE_RE.test(folded);
  const trailingSignificant = raw.slice(start + 1).filter((word, offset) => {
    const lower = tokens[start + 1 + offset];
    return !TITLE_LINKERS.has(lower) && !/^\d+(?:st|nd|rd|th)?$/i.test(lower);
  });
  const isTitleCased = /^\p{Lu}/u.test(raw[start]) && trailingSignificant.length > 0
    && trailingSignificant.every((word) => /^\p{Lu}/u.test(word));
  const allowTitledPrepVenue = isTitleCased && hasTravelCue && TITLE_LINKERS.has(tokens[0]) && raw.length >= 3;
  if (!allowTitledPrepVenue && (LEADING_FRAGMENT_WORDS.has(tokens[0]) || (start < tokens.length && LEADING_FRAGMENT_WORDS.has(tokens[start])))) {
    return false;
  }
  if (tokens.length === 1) {
    if (BARE_META_NOUNS.has(tokens[0])) return false;
    if (!/^\p{Lu}/u.test(raw[0]) && !hasTravelCue) return false;
  }
  if (tokens.length === 2 && ARTICLES.has(tokens[0]) && BARE_META_NOUNS.has(tokens[1])) return false;
  if (!hasTravelCue && SPELLED_LARGE_NUMBER_RE.test(folded)) return false;
  if (!hasTravelCue && raw.length >= 2 && trailingSignificant.some((word) => !/^\p{Lu}/u.test(word))) return false;
  return true;
}

export function isNegatedItemMention(text, start, end) {
  if (typeof text !== 'string' || !Number.isInteger(start) || start < 0 || start > text.length) return false;
  const before = text.slice(Math.max(0, start - 140), start);
  let clauseStart = 0;
  CLAUSE_RESET_RE.lastIndex = 0;
  for (const match of before.matchAll(CLAUSE_RESET_RE)) {
    clauseStart = match.index + match[0].length;
  }
  const precedingClause = before.slice(clauseStart);
  if (PRECEDING_NEGATION_RE.test(precedingClause)) return true;
  if (Number.isInteger(end) && end >= start && end <= text.length) {
    const after = text.slice(end, Math.min(text.length, end + 45)).split(/[.!?;\n,]/)[0];
    if (TRAILING_NEGATION_RE.test(after)) return true;
  }
  return false;
}

export const validTripStateId = (value) => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(value);
export const actionFailure = (result, detail) => ({ result, detail, refs: [] });
export const proactivePlanBlocks = {
  'Settle in and get oriented': 'activity',
  'Free time to explore nearby': 'activity',
  'Pack and get ready to leave': 'activity',
};
export function validateActionArguments(op, args) {
  return args != null && typeof args === 'object' && !Array.isArray(args)
    && Object.hasOwn(argumentsByAction, op) && Object.keys(args).every((key) => argumentsByAction[op].includes(key));
}

export function authorizedActionIndex(authority, op, args, state, { after = -1, as } = {}) {
  if (authority?.source !== 'customer' && authority?.source !== 'proposal') return -1;
  if (authority.source === 'proposal' && (!validTripStateId(authority.id)
    || !['offered', 'accepted'].includes(state.proposals?.[authority.id]?.status))) return -1;
  if (!Array.isArray(authority.commands)) return -1;
  const signature = digestTripState([op, args, as]);
  return authority.commands.findIndex((command, index) => index > after
    && digestTripState([command?.op, command?.args, command?.as]) === signature);
}

export function systemPlanAllows(authority, op, saved) {
  return authority?.source === 'system_plan' && validTripStateId(authority.id)
    && (['save_plan', 'place_on_day', 'add_from_search'].includes(op)
      || (authority.planKey === authority.researchKey && validTripStateId(authority.planKey)
        && ['add_named_item', 'set_stay'].includes(op)))
    && Boolean(saved.trip.destination && saved.trip.start && saved.trip.end && Object.keys(saved.days).length);
}

function customerSpan(context, ref) {
  if (!validTripStateId(ref) || !Object.hasOwn(context.authority?.spans || {}, ref)) return null;
  const span = context.authority.spans[ref];
  const { start, end, turn } = span || {};
  const text = turn == null || turn === context.turn ? context.customerText
    : Number.isInteger(turn) && turn < context.turn
      ? context.priorTurns?.find((row) => row.turn === turn && row.role === 'customer')?.text : null;
  if (typeof text !== 'string' || !Number.isInteger(start) || !Number.isInteger(end)
    || start < 0 || end <= start || end > text.length) return null;
  return { ...span, text: text.slice(start, end).trim(), sourceText: text };
}

function sameName(label, evidence) {
  return isTripThingName(evidence) && normalizeTripThingName(label) === normalizeTripThingName(evidence);
}

const INVITE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function hasExplicitAccessGrant(context, name, access) {
  if (context.authority?.source !== 'customer' || !isTripThingName(name)) return false;
  return Object.keys(context.authority.spans || {}).some((ref) => {
    const span = customerSpan(context, ref);
    return span?.kind === 'access_grant' && (span.turn == null || span.turn === context.turn)
      && span.access === access && sameName(name, span.name) && tripThingNameInText(name, span.text);
  });
}

export function hasExplicitInviteSend(context, name, email, access) {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  if (context.authority?.source !== 'customer' || !isTripThingName(name)
    || normalizedEmail.length > 180 || !INVITE_EMAIL_RE.test(normalizedEmail)) return false;
  return Object.keys(context.authority.spans || {}).some((ref) => {
    const span = customerSpan(context, ref);
    if (!span || !['access_grant', 'invite_send'].includes(span.kind)) return false;
    if (span.turn != null && span.turn !== context.turn) return false;
    if (span.access !== access || !sameName(name, span.name) || !tripThingNameInText(name, span.text)) return false;
    const emailInSpan = span.text.toLowerCase().includes(normalizedEmail);
    const emailMatchesField = typeof span.email === 'string' && span.email.trim().toLowerCase() === normalizedEmail
      && String(span.sourceText || '').toLowerCase().includes(normalizedEmail);
    return emailInSpan || emailMatchesField;
  });
}

export function itemEvidence(context, args) {
  const { label, type } = args;
  if (!tripItemKinds.has(type) || !isTripThingName(label)) return null;
  const span = customerSpan(context, args.evidence);
  if (!span || !['place', 'plan_block'].includes(span.kind) || !sameName(label, span.text)) return null;
  if (type === 'hotel' && span.kind !== 'place') return null;
  const allowedPlanBlock = span.kind === 'plan_block' && Object.hasOwn(proactivePlanBlocks, label);
  if (!allowedPlanBlock && !isValidTripStateItemLabel(label)) return null;
  if (isNegatedItemMention(span.sourceText, span.start, span.end)) return null;
  if (context.authority.source === 'proposal'
    && !context.state.proposals[context.authority.id].lines.some((line) => line.type === type && sameName(label, line.label))) return null;
  if (type === 'flight_option') return 'comparison';
  if (span.basis === 'placeholder') return 'placeholder';
  return span.kind === 'plan_block' ? 'plan_block' : 'named';
}

const SINGLE_CLOCK_RE = /^(?:(?:[01]?\d|2[0-3]):[0-5]\d|(?:1[0-2]|0?[1-9])(?::[0-5]\d)?\s*[ap]\.?m\.?)$/i;
const CLOCK_START_SRC = '(?:(?:[01]?\\d|2[0-3]):[0-5]\\d(?:\\s*[ap]\\.?m\\.?)?|(?:1[0-2]|0?[1-9])(?:\\s*[ap]\\.?m\\.?)?)';
const CLOCK_END_SRC = '(?:(?:[01]?\\d|2[0-3]):[0-5]\\d(?:\\s*[ap]\\.?m\\.?)?|(?:1[0-2]|0?[1-9])(?::[0-5]\\d)?\\s*[ap]\\.?m\\.?|noon|midnight)';
const CLOCK_RANGE_RE = new RegExp(`^(${CLOCK_START_SRC})\\s*(?:-|–|—|\\bto\\b|\\buntil\\b|\\bthrough\\b)\\s*(${CLOCK_END_SRC})$`, 'i');

export function parseCustomerClockStart(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  if (SINGLE_CLOCK_RE.test(text)) return parseTimeToHHMM(text);
  const range = CLOCK_RANGE_RE.exec(text);
  if (!range) return null;
  const startRaw = range[1].trim();
  const endRaw = range[2].trim();
  if (/[ap]\.?m\.?/i.test(startRaw) || startRaw.includes(':')) {
    if (!/[ap]\.?m\.?/i.test(startRaw) && /p\.?m\.?/i.test(endRaw)) {
      const startHour = Number(startRaw.split(':')[0]);
      const endHour = Number(endRaw.split(':')[0]);
      if (startHour >= 1 && startHour <= 11 && endHour >= 1 && endHour <= 11 && startHour < endHour) {
        return parseTimeToHHMM(`${startRaw} pm`);
      }
    }
    return parseTimeToHHMM(startRaw);
  }
  const bareStart = Number(startRaw);
  if (!Number.isInteger(bareStart) || bareStart < 1 || bareStart > 12) return null;
  const endMeridiem = endRaw.match(/([ap])\.?m\.?/i)?.[1]?.toLowerCase() || (/^noon$/i.test(endRaw) ? 'a' : null);
  if (!endMeridiem) return null;
  if (endMeridiem === 'p') {
    const endHour = Number(endRaw.split(/[:\s]/)[0]);
    if (endHour === 12 || (Number.isInteger(endHour) && endHour < bareStart)) {
      return parseTimeToHHMM(`${bareStart} am`);
    }
    return parseTimeToHHMM(`${bareStart} pm`);
  }
  return parseTimeToHHMM(`${bareStart} am`);
}

export function validatedTime(context, value, evidence, allowProposed = false) {
  if (value == null) return value;
  if (typeof value !== 'object' || Object.keys(value).some((key) => key !== 'value' && key !== 'precision')
    || typeof value.value !== 'string' || value.value.length > 40) return undefined;
  if (value.precision === 'proposed') {
    return allowProposed && evidence == null && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value.value) ? value : undefined;
  }
  if (context.authority?.source === 'system_plan' && !context.authority.planKey) return undefined;
  const span = customerSpan(context, evidence);
  if (span?.kind !== 'time' || !span.text || (span.precision && span.precision !== value.precision)) return undefined;
  if (value.precision === 'window') {
    return isTripThingName(value.value) && !/\p{N}/u.test(span.text) && sameName(value.value, span.text) ? value : undefined;
  }
  const parsed = parseCustomerClockStart(span.text);
  return value.precision === (span.precision || 'exact')
    && ['exact', 'approximate'].includes(value.precision)
    && parsed !== null && parsed === value.value ? value : undefined;
}

export function allowsRemovedTarget(record, op, id) {
  if (op === 'undo' || op === 'remove_item') return true;
  if (op === 'save_plan' && Array.isArray(record?.children)) {
    return record.children.some((child) => (child.op === 'undo' || child.op === 'remove_item')
      && Array.isArray(child.outcome?.refs) && child.outcome.refs.includes(id));
  }
  return false;
}

export function typedItemDetails(type, details, context) {
  if (details == null && !['flight_option', 'ground_ride'].includes(type)) return {};
  if (!details || typeof details !== 'object' || Array.isArray(details)) return null;
  const stamp = { via: 'chat_action', turn: context.turn };
  const grounded = (value) => typeof value === 'string' && value.length <= 280
    && tripThingNameInText(value, context.customerText);
  if (type === 'flight_option' && Object.keys(details).every((key) => ['direction', 'carrier', 'origin', 'destination'].includes(key))) {
    const { direction, carrier = null, origin = null, destination = null } = details;
    if (['outbound', 'return', 'other'].includes(direction) && [carrier, origin, destination].every((value) => value === null || grounded(value))) {
      return { flight: { direction, carrier, origin, destination, evidence: 'customer_option', ...stamp } };
    }
  }
  if (type === 'ground_ride' && Object.keys(details).every((key) => ['mode', 'between'].includes(key))) {
    const { mode, between } = details;
    if (['ride', 'rental', 'transit', 'other'].includes(mode) && Array.isArray(between) && between.length === 2 && between.every(grounded)) {
      return { ride: { mode, between, ...stamp } };
    }
  }
  return null;
}
