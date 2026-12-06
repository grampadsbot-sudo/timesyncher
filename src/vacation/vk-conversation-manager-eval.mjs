import { clipText, isExplicitStopPhrase, isPureStopPhrase } from '../../lib/shared/conversation-manager/index.js';
import { parseRevisionState } from './vk-travel-summary.mjs';

const FLEXIBLE_RE = /\b(?:flexible|doesn['’]?t\s+matter|don['’]?t\s+(?:care|mind)|surprise\s+(?:me|us)|up\s+to\s+you|no\s+(?:preference|preferences|restrictions|allergies)|whatever\s+works|open\s+to\s+anything|anything\s+goes|either\s+way|dealer['’]?s\s+choice)\b/i;
const DATE_OR_LENGTH_RE = /\b(?:\d{4}-\d{2}-\d{2}|\d+\s*(?:-|\s)?\s*(?:day|days|night|nights|week|weeks)|(?:spring|summer|fall|autumn|winter)\s+20\d{2}|weekend\s+(?:trip|vacation|getaway))\b/i;
const MONTH_DAY_CANDIDATE_RE = /\b([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/gi;
const PARTY_RE = /\b(?:solo|just\s+me|by\s+myself|couple|husband|wife|partner|spouse|family|kids?|children|toddler|baby|teen|teens|adults?|friends?|group\s+of\s+\d+|\d+\s+(?:adults?|people|travelers?|kids?|children)|wheelchair|mobility|accessible|accessibility|stroller|anniversary|honeymoon|birthday)\b/i;
const MUST_DO_VIBE_RE = /\b(?:must[\s-]?do|want\s+to\s+(?:see|do|visit|try)|love\s+(?:museums?|hiking|beaches?|art|history|parks?|nature|shopping|music|theme\s+parks?)|skip|not\s+for\s+us|avoid|no\s+(?:museums?|crowds?|nightlife|bars?|hiking)|vibe|interested\s+in|bucket\s+list)\b/i;
const PACE_RE = /\b(?:relaxed|laid[\s-]?back|slow\s+mornings?|early\s+starts?|packed|fast[\s-]?paced|downtime|pool\s+break|afternoon\s+break|nap|leisurely|easygoing|not\s+too\s+rushed|busy\s+days?|chill|low[\s-]?key|pace)\b/i;
const LODGING_RE = /\b(?:hotel|resort|airbnb|vrbo|lodge|inn|hostel|staying\s+(?:at|in|near)|booked\s+(?:our|a|the)?\s*(?:hotel|resort|room|stay|airbnb)|need\s+(?:a\s+)?(?:hotel|lodging|place\s+to\s+stay|options)|neighborhood|downtown|walkable\s+area|beachfront|boutique\s+hotel)\b/i;
const FOOD_RE = /\b(?:food|dining|dinner|lunch|breakfast|brunch|restaurant|restaurants|cuisine|seafood|italian|sushi|tacos?|street\s+food|fine\s+dining|casual\s+dining|vegetarian|vegan|gluten[\s-]?free|dairy[\s-]?free|kosher|halal|nut\s+allergy|allergy|allergies|dietary|picky\s+eater|foodie|coffee|cafe|winery|wine)\b/i;
const BUDGET_TRANSPORT_RE = /\b(?:budget|mid[\s-]?range|luxury|splurge|affordable|cheap|moderate|comfort\s+tier|\$\d+|under\s+\$?\d+|rental\s+car|rent(?:ing)?\s+a\s+car|driving|drive\s+there|public\s+transit|subway|metro|train|bus|walk(?:ing|able)|rideshare|uber|lyft|taxi|shuttle|ferry)\b/i;
const FREE_DAY_RE = /\b(?:free\s+day|open\s+day|rest\s+day|unscheduled\s+day|keep\s+(?:day\s+\d+|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\w+\s+\d{1,2})\s+(?:open|free)|leave\s+(?:day\s+\d+|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\s+(?:open|free)|nothing\s+planned\s+on)\b/i;
const RESERVATION_NEED_RE = /\b(?:reservation|reservations|book\s+ahead|timed\s+entry|tickets?\s+needed|advance\s+booking|booking\s+window)\b/i;
const GRIPE_PATTERNS = [
  { re: /\b(?:already\s+told\s+you|i\s+said\s+that|as\s+i\s+(?:already\s+)?said|you\s+keep\s+asking|stop\s+asking|stop\s+repeating)\b/i, label: 'Felt repeated questions or ignored stated facts' },
  { re: /\b(?:that['’]?s\s+(?:wrong|incorrect|not\s+right)|not\s+what\s+i\s+(?:asked|said|wanted)|you\s+(?:forgot|missed|ignored))\b/i, label: 'Flagged an inaccuracy or missed request' },
  { re: /\b(?:frustrated|annoying|annoyed|confusing|confused|too\s+many\s+questions|feels?\s+like\s+a\s+form)\b/i, label: 'Expressed frustration with the flow' },
];
const POSITIVE_RE = /\b(?:thanks?|thank\s+you|awesome|great|perfect|love\s+(?:it|that|this)|sounds\s+good|looks\s+great|helpful|excited)\b/i;
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
function buildMonthNames() {
  const longFmt = new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'UTC' });
  const shortFmt = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' });
  const refYear = new Date().getUTCFullYear();
  return Array.from({ length: 12 }, (_, monthIndex) => {
    const sample = new Date(Date.UTC(refYear, monthIndex, 1));
    const full = longFmt.format(sample).toLowerCase();
    const abbr = shortFmt.format(sample).toLowerCase();
    const variants = [full];
    if (full.startsWith(`${abbr}t`)) variants.push(`${abbr}t`);
    if (!variants.includes(abbr)) variants.push(abbr);
    return variants;
  });
}
const MONTH_NAMES = buildMonthNames();
const MONTH_WORD_SET = new Set(MONTH_NAMES.flat());

function hasDateOrLengthMention(text) {
  const s = String(text || '');
  if (DATE_OR_LENGTH_RE.test(s)) return true;
  MONTH_DAY_CANDIDATE_RE.lastIndex = 0;
  let match = MONTH_DAY_CANDIDATE_RE.exec(s);
  while (match) {
    const day = Number(match[2]);
    if (MONTH_WORD_SET.has(match[1].toLowerCase()) && day >= 1 && day <= 31) return true;
    match = MONTH_DAY_CANDIDATE_RE.exec(s);
  }
  return false;
}

function isoDateOnly(value) {
  if (!value) return '';
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  const match = String(value).match(/\d{4}-\d{2}-\d{2}/);
  return match ? match[0] : '';
}

function enumerateIsoDays(startIso, endIso) {
  if (!startIso) return [];
  const start = new Date(`${startIso}T00:00:00Z`);
  const end = new Date(`${endIso || startIso}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) return [];
  const out = [];
  for (let cur = start; cur <= end && out.length < 31; cur = new Date(cur.getTime() + 86400000)) {
    out.push(cur.toISOString().slice(0, 10));
  }
  return out;
}

function parseMinutesFromIsoOrTime(value) {
  if (!value) return null;
  const raw = String(value).trim();
  const hhmm = raw.match(/(?:T|\b)(\d{1,2}):(\d{2})(?:\s*(am|pm))?\b/i);
  if (!hhmm) return null;
  let hours = Number(hhmm[1]);
  const mins = Number(hhmm[2]);
  const meridiem = String(hhmm[3] || '').toLowerCase();
  if (meridiem === 'pm' && hours < 12) hours += 12;
  if (meridiem === 'am' && hours === 12) hours = 0;
  if (!Number.isFinite(hours) || !Number.isFinite(mins) || hours < 0 || hours > 23 || mins < 0 || mins > 59) return null;
  return hours * 60 + mins;
}

function formatMinutes(minutes) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function itemStartDate(item) {
  const fromStart = isoDateOnly(item?.starts_at ?? item?.startsAt);
  if (fromStart) return fromStart;
  const meta = item?.metadata && typeof item.metadata === 'object' ? item.metadata : {};
  return isoDateOnly(meta.dayDate || meta.date || meta.whenLabel || meta.customerWhen || '');
}

function itemTimeWindow(item) {
  const startVal = item?.starts_at ?? item?.startsAt ?? item?.time?.value ?? item?.metadata?.startTime ?? item?.metadata?.whenLabel ?? '';
  const startMin = parseMinutesFromIsoOrTime(startVal);
  if (startMin == null) return null;
  const endVal = item?.ends_at ?? item?.endsAt ?? item?.metadata?.endTime ?? '';
  const endMin = parseMinutesFromIsoOrTime(endVal);
  const duration = Number(item?.duration_minutes ?? item?.metadata?.durationMinutes);
  const resolvedEnd = endMin != null && endMin > startMin
    ? endMin
    : startMin + (Number.isFinite(duration) && duration > 0 ? Math.min(duration, 480) : 60);
  return { startMin, endMin: resolvedEnd, label: formatMinutes(startMin) };
}

function itemIsUnscheduled(item) {
  if (!item || typeof item !== 'object') return false;
  if (Object.hasOwn(item, 'starts_at')) {
    if (item.starts_at != null && String(item.starts_at).trim() !== '') return false;
    const meta = item.metadata && typeof item.metadata === 'object' ? item.metadata : {};
    if (meta.scheduled === true || meta.dayId || meta.day_id || isoDateOnly(meta.whenLabel || meta.customerWhen)) return false;
    return true;
  }
  const meta = item.metadata && typeof item.metadata === 'object' ? item.metadata : {};
  const hasWhen = Boolean(item.startsAt || item.dayId || item.day_id || meta.whenLabel || meta.customerWhen || meta.dayId);
  return !hasWhen;
}

function detectIntentionalFreeDays(allCustomerText, dayDates) {
  const freeDays = new Set();
  const text = String(allCustomerText || '');
  if (!FREE_DAY_RE.test(text)) return freeDays;
  const lower = text.toLowerCase();
  dayDates.forEach((date, index) => {
    const dt = new Date(`${date}T00:00:00Z`);
    const weekday = Number.isNaN(dt.getTime()) ? '' : WEEKDAYS[dt.getUTCDay()];
    const monthNames = Number.isNaN(dt.getTime()) ? [] : (MONTH_NAMES[dt.getUTCMonth()] || []);
    const dayOfMonth = Number.isNaN(dt.getTime()) ? 0 : dt.getUTCDate();
    const monthDayPat = monthNames.length && dayOfMonth
      ? `(?:${monthNames.join('|')})\\.?\\s+${dayOfMonth}(?:st|nd|rd|th)?\\b`
      : '';
    const dayNum = index + 1;
    const mentionsDay = (weekday && new RegExp(`(?:free|open|rest|relax)[^.\\n]{0,40}\\b${weekday}\\b|\\b${weekday}\\b[^.\\n]{0,40}(?:free|open|rest|nothing)`, 'i').test(lower))
      || (monthDayPat && new RegExp(`(?:free|open|rest|relax)[^.\\n]{0,40}\\b${monthDayPat}|\\b${monthDayPat}[^.\\n]{0,40}(?:free|open|rest|nothing)`, 'i').test(lower))
      || new RegExp(`(?:free|open|rest)[^.\\n]{0,30}\\bday\\s+${dayNum}\\b|\\bday\\s+${dayNum}\\b[^.\\n]{0,30}(?:free|open|rest)`, 'i').test(lower)
      || (date && lower.includes(date) && FREE_DAY_RE.test(lower));
    if (mentionsDay) freeDays.add(date);
  });
  if (!freeDays.size && /\b(?:one|a)\s+(?:free|open|rest)\s+day\b/i.test(lower) && dayDates.length >= 2) {
    freeDays.add('__one_free_day_allowed__');
  }
  return freeDays;
}

function collectItineraryGaps({ trip, tripState, savedItems, allCustomerText }) {
  const saved = tripState?.saved && typeof tripState.saved === 'object' ? tripState.saved : null;
  const stateItems = saved?.items && typeof saved.items === 'object' ? saved.items : {};
  const stateDaysMap = saved?.days && typeof saved.days === 'object' ? saved.days : {};
  const rows = Array.isArray(savedItems) ? savedItems : [];

  const startIso = isoDateOnly(saved?.trip?.start || trip?.start_date || trip?.startDate);
  const endIso = isoDateOnly(saved?.trip?.end || trip?.end_date || trip?.endDate);
  const daySchedule = new Map();

  for (const date of enumerateIsoDays(startIso, endIso)) {
    daySchedule.set(date, []);
  }

  for (const [dayId, day] of Object.entries(stateDaysMap)) {
    const key = isoDateOnly(day?.date) || dayId;
    if (!daySchedule.has(key)) daySchedule.set(key, []);
    for (const row of Array.isArray(day?.assigned) ? day.assigned : []) {
      const title = String(stateItems[row.item]?.title || row.title || row.item || 'Saved item').trim();
      const window = itemTimeWindow(row);
      daySchedule.get(key).push({
        id: row.id || row.item || title,
        title,
        window,
        needsReservation: Boolean(stateItems[row.item]?.needs_reservation || row.needs_reservation),
      });
    }
  }

  const unscheduledItems = [];
  const seenUnscheduled = new Set();
  for (const id of Array.isArray(saved?.unassigned) ? saved.unassigned : []) {
    const title = String(stateItems[id]?.title || id).trim();
    if (!title || seenUnscheduled.has(title.toLowerCase())) continue;
    seenUnscheduled.add(title.toLowerCase());
    unscheduledItems.push({ id: String(id), title });
  }

  const missingBookingWindows = [];
  for (const item of rows) {
    if (!item || typeof item !== 'object') continue;
    const title = String(item.title || item.name || item.id || '').trim();
    if (!title) continue;
    const meta = item.metadata && typeof item.metadata === 'object' ? item.metadata : {};
    if (itemIsUnscheduled(item)) {
      if (!seenUnscheduled.has(title.toLowerCase())) {
        seenUnscheduled.add(title.toLowerCase());
        unscheduledItems.push({ id: String(item.id || title), title });
      }
    } else {
      const dayKey = itemStartDate(item);
      if (dayKey) {
        if (!daySchedule.has(dayKey)) daySchedule.set(dayKey, []);
        const existing = daySchedule.get(dayKey);
        if (!existing.some((entry) => entry.title.toLowerCase() === title.toLowerCase())) {
          existing.push({ id: String(item.id || title), title, window: itemTimeWindow(item), needsReservation: Boolean(meta.needsReservation || meta.requiresBooking) });
        }
      }
    }
    const needsBooking = Boolean(meta.needsReservation || meta.requiresBooking || meta.bookingWindowMissing);
    const hasBooking = Boolean(meta.reservationConfirmed || meta.bookingWindow || meta.bookedAt);
    if (needsBooking && !hasBooking) {
      missingBookingWindows.push({ id: String(item.id || title), title });
    }
  }

  const orderedDates = [...daySchedule.keys()].sort();
  const freeDays = detectIntentionalFreeDays(allCustomerText, orderedDates);
  const blankDays = [];
  const overlappingConflicts = [];
  const overloadedDays = [];
  let freeDayAllowanceUsed = false;

  for (const dayKey of orderedDates) {
    const entries = daySchedule.get(dayKey) || [];
    if (entries.length === 0) {
      if (freeDays.has(dayKey)) continue;
      if (freeDays.has('__one_free_day_allowed__') && !freeDayAllowanceUsed) {
        freeDayAllowanceUsed = true;
        continue;
      }
      blankDays.push(dayKey);
      continue;
    }
    if (entries.length > 6) {
      overloadedDays.push({ day: dayKey, count: entries.length });
    }
    const timed = entries.filter((entry) => entry.window).sort((a, b) => a.window.startMin - b.window.startMin);
    for (let i = 0; i < timed.length; i += 1) {
      for (let j = i + 1; j < timed.length; j += 1) {
        const a = timed[i];
        const b = timed[j];
        if (b.window.startMin < a.window.endMin) {
          overlappingConflicts.push({
            day: dayKey,
            time: `${a.window.label} / ${b.window.label}`,
            items: [a.title, b.title],
          });
        }
      }
    }
  }

  const hasSavedItinerary = orderedDates.some((d) => (daySchedule.get(d) || []).length > 0) || unscheduledItems.length > 0;
  return {
    totalDays: orderedDates.length,
    orderedDates,
    blankDays,
    overloadedDays,
    unscheduledItems,
    overlappingConflicts,
    missingBookingWindows,
    hasSavedItinerary,
    reservationAskMentioned: RESERVATION_NEED_RE.test(allCustomerText),
  };
}

function matchGoalsForText(text) {
  const s = String(text || '');
  const matched = new Set();
  if (!s.trim()) return matched;
  if (hasDateOrLengthMention(s)) matched.add('dates_and_length');
  if (PARTY_RE.test(s)) matched.add('travelers_and_party');
  if (MUST_DO_VIBE_RE.test(s)) matched.add('must_dos_and_vibe');
  if (PACE_RE.test(s)) matched.add('pace_and_rhythm');
  if (LODGING_RE.test(s)) matched.add('stay_and_neighborhood');
  if (FOOD_RE.test(s)) matched.add('food_and_diet');
  if (BUDGET_TRANSPORT_RE.test(s)) matched.add('budget_and_transport');
  if (FREE_DAY_RE.test(s) || /\b(?:day\s+\d+|itinerary|schedule|blank\s+day|fill\s+in)\b/i.test(s)) matched.add('day_by_day_coverage');
  if (RESERVATION_NEED_RE.test(s) || /\b(?:unscheduled|overlap|conflict|move\s+to|reschedule|time\s+slot)\b/i.test(s)) matched.add('unscheduled_and_conflicts');
  if (/\b(?:going\s+to|heading\s+to|trip\s+to|vacation\s+(?:in|to)|visiting|flying\s+(?:into|to)|arriving\s+(?:in|at)|destination)\b/i.test(s)) {
    matched.add('destination_and_anchor');
  }
  return matched;
}

function detectCustomerSentimentAndGripes(customerTurn, stopRequested) {
  const text = String(customerTurn || '').trim();
  const gripes = [];
  for (const item of GRIPE_PATTERNS) {
    if (item.re.test(text)) gripes.push(item.label);
  }
  if (gripes.length >= 2) {
    return { gripes, sentiment: { label: 'frustrated', score: 7, note: gripes.join('; ') } };
  }
  if (gripes.length === 1) {
    return { gripes, sentiment: { label: 'mildly_frustrated', score: 4, note: gripes[0] } };
  }
  if (stopRequested) {
    return { gripes, sentiment: { label: 'neutral', score: 2, note: 'Traveler signaled ready to wrap up' } };
  }
  if (POSITIVE_RE.test(text)) {
    return { gripes, sentiment: { label: 'positive', score: 1, note: 'Engaged and positive tone' } };
  }
  return { gripes, sentiment: { label: 'neutral', score: 2, note: 'Steady planning tone' } };
}

export function extractVkTravelerSignals({
  trip = null,
  tripStateRevision = null,
  savedItems = [],
  priorTurns = [],
  customerTurn = '',
} = {}) {
  const tripState = parseRevisionState(tripStateRevision) || (tripStateRevision?.saved ? tripStateRevision : null);
  const priorCustomerTexts = (Array.isArray(priorTurns) ? priorTurns : [])
    .filter((turn) => turn && (turn.role === 'customer' || turn.speaker === 'customer' || turn.direction === 'inbound'))
    .map((turn) => String(turn.text ?? turn.body ?? '').trim())
    .filter(Boolean);
  const currentText = String(customerTurn || '').trim();
  const allCustomerTexts = currentText ? [...priorCustomerTexts, currentText] : priorCustomerTexts;
  const allCustomerText = allCustomerTexts.join('\n');
  const priorAppText = (Array.isArray(priorTurns) ? priorTurns : [])
    .filter((turn) => turn && (turn.role === 'app' || turn.speaker === 'app'))
    .map((turn) => String(turn.text ?? turn.body ?? '').trim())
    .slice(-1)[0] || '';

  const saved = tripState?.saved && typeof tripState.saved === 'object' ? tripState.saved : {};
  const disclosedList = Object.values(tripState?.disclosed && typeof tripState.disclosed === 'object' ? tripState.disclosed : {});
  const disclosedByKind = (kind) => disclosedList
    .filter((fact) => String(fact?.kind || '').toLowerCase() === kind && String(fact?.value || '').trim())
    .map((fact) => String(fact.value).trim());

  const destination = String(saved.trip?.destination || trip?.destination || disclosedByKind('destination')[0] || '').trim();
  const startDate = isoDateOnly(saved.trip?.start || trip?.start_date || trip?.startDate);
  const endDate = isoDateOnly(saved.trip?.end || trip?.end_date || trip?.endDate);
  const dateMention = hasDateOrLengthMention(allCustomerText) || disclosedByKind('dates').length > 0;
  const hasDates = Boolean(startDate || endDate || dateMention);

  const travelersMap = saved.travelers && typeof saved.travelers === 'object' ? Object.values(saved.travelers) : [];
  const dialogParty = trip?.metadata?.dialogParty && typeof trip.metadata.dialogParty === 'object' ? trip.metadata.dialogParty : null;
  const partyNames = [
    ...travelersMap.map((t) => String(t?.name || t?.relation || '').trim()),
    ...(Array.isArray(dialogParty?.collaborators) ? dialogParty.collaborators.map((c) => String(c?.name || '').trim()) : []),
    ...(Array.isArray(dialogParty?.preference_subjects) ? dialogParty.preference_subjects.map((c) => String(c?.name || '').trim()) : []),
    ...disclosedByKind('party'),
  ].filter(Boolean);
  const hasParty = partyNames.length > 0 || PARTY_RE.test(allCustomerText);

  const itemsList = Array.isArray(savedItems) ? savedItems : [];
  const stateItemsList = Object.values(saved.items && typeof saved.items === 'object' ? saved.items : {});
  const hasLodging = Object.keys(saved.lodging || {}).length > 0
    || itemsList.some((item) => /lodg|hotel|resort|stay/i.test(String(item?.category || '')))
    || LODGING_RE.test(allCustomerText)
    || disclosedByKind('lodging').length > 0;
  const hasFood = itemsList.some((item) => /food|din|restaurant|cafe|bar/i.test(String(item?.category || '')))
    || FOOD_RE.test(allCustomerText)
    || disclosedByKind('food').length > 0
    || disclosedByKind('diet').length > 0;
  const hasBudgetTransport = Object.keys(saved.ground || {}).length > 0
    || Object.keys(saved.flights || {}).length > 0
    || itemsList.some((item) => /transport|flight|car|train/i.test(String(item?.category || '')))
    || BUDGET_TRANSPORT_RE.test(allCustomerText)
    || disclosedByKind('transport').length > 0
    || disclosedByKind('budget').length > 0;

  const currentFlexible = FLEXIBLE_RE.test(currentText);
  const anyFlexible = FLEXIBLE_RE.test(allCustomerText);
  const hasMustDos = MUST_DO_VIBE_RE.test(allCustomerText)
    || itemsList.length > 0
    || stateItemsList.length > 0
    || disclosedByKind('preferences').length > 0
    || (anyFlexible && /\b(?:activities|must[\s-]?do|vibe|do|see|anything|surprise)\b/i.test(allCustomerText));
  const hasPace = PACE_RE.test(allCustomerText)
    || disclosedByKind('pace').length > 0
    || (currentFlexible && /\b(?:pace|rhythm|packed|relaxed|morning|downtime)\b/i.test(priorAppText))
    || (anyFlexible && /\b(?:pace|rhythm|relaxed|packed)\b/i.test(allCustomerText));

  const flexibleFor = (goalId) => {
    if (!currentFlexible) return false;
    if (goalId === 'must_dos_and_vibe') return /\b(?:must|vibe|activit|interest|skip|do|see)\b/i.test(priorAppText) || /surprise\s+(?:me|us)/i.test(currentText);
    if (goalId === 'pace_and_rhythm') return /\b(?:pace|rhythm|relaxed|packed|morning|downtime)\b/i.test(priorAppText);
    if (goalId === 'stay_and_neighborhood') return /\b(?:hotel|lodging|stay|neighborhood|resort)\b/i.test(priorAppText);
    if (goalId === 'food_and_diet') return /\b(?:food|dining|diet|allerg|restaurant)\b/i.test(priorAppText);
    if (goalId === 'budget_and_transport') return /\b(?:budget|transport|car|transit|walk|getting\s+around)\b/i.test(priorAppText);
    return false;
  };

  const gaps = collectItineraryGaps({ trip, tripState, savedItems: itemsList, allCustomerText });
  const stopRequested = isExplicitStopPhrase(currentText);
  const pureStop = isPureStopPhrase(currentText);
  const currentMatches = matchGoalsForText(currentText);
  if (destination && currentText.toLowerCase().includes(destination.toLowerCase().split(',')[0].trim())) {
    currentMatches.add('destination_and_anchor');
  }
  const { gripes, sentiment } = detectCustomerSentimentAndGripes(currentText, stopRequested);

  const disclosedFacts = {};
  if (destination) disclosedFacts.destination = clipText(destination, 120);
  if (startDate || endDate) disclosedFacts.dates = [startDate, endDate].filter(Boolean).join(' to ');
  else if (dateMention) disclosedFacts.dates = 'Mentioned in chat';
  if (partyNames.length) disclosedFacts.party = clipText([...new Set(partyNames)].join(', '), 160);
  else if (PARTY_RE.test(allCustomerText)) disclosedFacts.party = 'Stated in chat';
  if (hasMustDos) disclosedFacts.must_dos = itemsList.length ? `${itemsList.length} saved item(s)` : 'Shared in chat';
  if (hasPace) disclosedFacts.pace = 'Stated in chat';
  if (hasLodging) disclosedFacts.lodging = Object.keys(saved.lodging || {}).length ? 'Lodging saved' : 'Discussed in chat';
  if (hasFood) disclosedFacts.food = 'Discussed in chat';
  if (hasBudgetTransport) disclosedFacts.budget_transport = 'Discussed in chat';

  const newlyDisclosed = [...currentMatches];
  const openAsks = Array.isArray(tripState?.open_asks)
    ? tripState.open_asks.filter((ask) => ask && ask.status !== 'answered' && ask.status !== 'closed')
    : [];

  return {
    tripState,
    destination,
    startDate,
    endDate,
    hasDestination: Boolean(destination),
    hasDates,
    hasParty,
    hasMustDos: hasMustDos || flexibleFor('must_dos_and_vibe'),
    hasPace: hasPace || flexibleFor('pace_and_rhythm'),
    hasLodging: hasLodging || flexibleFor('stay_and_neighborhood'),
    hasFood: hasFood || flexibleFor('food_and_diet'),
    hasBudgetTransport: hasBudgetTransport || flexibleFor('budget_and_transport'),
    currentFlexible,
    anyFlexible,
    stopRequested,
    pureStop,
    currentMatches,
    gaps,
    openAsks,
    disclosedFacts,
    newlyDisclosed,
    gripes,
    sentiment,
    currentText,
    allCustomerTexts,
  };
}
