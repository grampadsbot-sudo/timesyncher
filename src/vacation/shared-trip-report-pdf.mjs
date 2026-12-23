import { applyProductKeepsakeOverrides, keepsakeListBuckets, resolveThingCoords } from './keepsake-product-overrides.mjs';
import { renderMinimalTextPdf } from './minimal-text-pdf.mjs';
import { isTripThingName, normalizeTripThingName } from './trip-thing-name-shape.mjs';
import {
  containsGroundingRedirect,
  isGroundingRedirectUrl,
  publicSourceUrl,
  stripGroundingRedirectLinks,
} from '../../lib/shared/grounding-url.js';

const VERIFIED_PLACE_SOURCES = new Set([
  'prior_db',
  'osm',
  'vk-search',
  'tavily',
  'mcp_import',
  'mcp_update',
  'booking',
]);

const LEADING_FRAGMENT_WORDS = new Set([
  'and', 'or', 'but', 'so', 'because', 'if', 'when', 'while', 'unless', 'though',
  'although', 'since', 'until', 'then', 'also', 'plus', 'except', 'instead', 'otherwise', 'however',
  'with', 'without', 'for', 'from', 'to', 'into', 'onto', 'in', 'on', 'at', 'by', 'about',
  'after', 'before', 'during', 'between', 'near', 'around', 'over', 'under', 'through', 'across', 'toward', 'towards',
  'hi', 'hey', 'hello', 'ok', 'okay', 'yes', 'yeah', 'yep', 'yup', 'sure', 'thanks', 'thank', 'please', 'sorry',
  'actually', 'maybe', 'probably', 'possibly', 'definitely', 'just', 'really', 'basically', 'honestly',
  'wait', 'hmm', 'well', 'great', 'awesome', 'perfect', 'sounds', 'got', 'fine', 'alright', 'cool', 'nice',
  'keep', 'keeping', 'make', 'making', 'add', 'adding', 'put', 'putting', 'move', 'moving',
  'change', 'changing', 'switch', 'switching', 'skip', 'skipping', 'remove', 'removing', 'drop', 'dropping',
  'swap', 'swapping', 'book', 'booking', 'check', 'checking', 'grab', 'grabbing', 'pick', 'picking',
  'find', 'finding', 'look', 'looking', 'want', 'wanting', 'need', 'needing', 'prefer', 'preferring',
  'try', 'trying', 'plan', 'planning', 'tell', 'show', 'give', 'let', 'lets', 'send', 'invite', 'share',
  'save', 'lock', 'confirm', 'repeat', 'use', 'apply', 'rest', 'resting', 'arrive', 'arriving',
  'leave', 'leaving', 'head', 'heading', 'stay', 'staying', 'avoid', 'avoiding', 'limit', 'limiting',
  'watch', 'watching', 'remember', 'note',
]);

const INTERNAL_SLUG_RE = /^(?:shell|intake|trip|place|item)-[a-z0-9-]+$/i;
const LEADING_MARKUP_RE = /^(?:[-*•>#"'\u2018\u2019\u201c\u201d(\[{]|\d+[.)]\s)/;
const INLINE_GARBAGE_RE = /\*\*|__|`|https?:\/\/|\/shared\/|@|\.{3}|\u2026|\|/i;
const TRAILING_PUNCT_RE = /[,;:\-\u2013\u2014]\s*$/;
const TRAILING_FUNCTION_WORD_RE = /\b(?:and|or|but|with|without|for|to|in|on|at|of|the|a|an|if|so|that|which|from|about|into|onto|because|while|when)\s*$/i;
const BARE_TIME_LABEL_RE = /^(?:day\s*\d+|(?:mon|tues?|wed(?:nes)?|thur?s?|fri|sat(?:ur)?|sun)(?:day)?|morning|afternoon|evening|night|tonight|tomorrow|today|first\s+day|last\s+day|arrival\s+day|departure\s+day|early\s+entry|early\s+bedtime|midday|later)$/i;
const MONTH_LONG_NAMES = Array.from({ length: 12 }, (_, idx) => (
  new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'UTC' })
    .format(new Date(Date.UTC(0, idx, 1)))
    .toLowerCase()
));
const META_CONVERSATION_RE = /\$\s*\d|\b(?:per\s+(?:year|night|person|day|seat)|budget|mid-?range|low-?cost|affordable|expensive|coupon|promo\s+code|household\s+plan|unlimited\s+vacations|collaborat\w*|edit\s+access|view\s+access|email\s+invite|website\s+edit\w*|keepsake|itinerary|app\s+steps|account\s+holder|seat\s+price)\b/i;
const PARTY_COMPOSITION_RE = /\b(?:\d+\s+(?:adults?|kids?|children|teens?|people|travelers?|guests?|days?|nights?)|ages?\s+\d+|twins?\s+age|family\s+of\s+\d+|my\s+(?:wife|husband|kids?|family|mom|dad|partner|friend))\b/i;
const LOWER_PRONOUN_RE = /\b(?:my|our|your|their|we|you|they|us|them|me|myself|ourselves|yourself)\b/;

function text(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function cleanText(value) {
  return text(stripGroundingRedirectLinks(value));
}

function cleanWebsiteField(...candidates) {
  for (const candidate of candidates) {
    const raw = text(candidate);
    if (!raw || isGroundingRedirectUrl(raw) || containsGroundingRedirect(raw)) continue;
    const verified = publicSourceUrl(raw);
    if (verified) return verified;
    if (!/^[a-z][a-z0-9+.-]*:/i.test(raw)) return raw;
  }
  return '';
}

function thingFields(place = {}, override = {}) {
  const source = place.sourceRecord && typeof place.sourceRecord === 'object'
    ? place.sourceRecord
    : (place.source && typeof place.source === 'object' ? place.source : {});
  const name = cleanText(place.name || place.title || override.title);
  const area = cleanText(
    override.neighborhood
    || place.neighborhood
    || source.neighborhood
    || place.area
    || place.address,
  );
  const itineraryNote = cleanText(
    override.itineraryNote
    || override.itinerary_note
    || place.itineraryNote
    || place.itinerary_note
    || source.itineraryNote
    || source.itinerary_note,
  );
  const summary = cleanText(override.summary || place.summary || source.summary);
  const note = itineraryNote || summary;
  const address = cleanText(place.address || source.address || override.address);
  const phone = cleanText(place.phone || source.phone || override.phone);
  const website = cleanWebsiteField(
    override.website,
    override.url,
    place.website,
    place.url,
    source.website,
    source.url,
  );
  const rating = cleanText(
    place.googleRating
    || place.rating
    || source.googleRating
    || source.rating
    || override.googleRating,
  );
  return { name, area, note, address, phone, website, rating };
}

function formatThingBlock(place = {}, override = {}) {
  const row = thingFields(place, override);
  if (!row.name) return [];
  const lines = [row.name];
  if (row.area) lines.push(`Area: ${row.area}`);
  if (row.note) lines.push(row.note);
  if (row.address) lines.push(`Address: ${row.address}`);
  if (row.phone) lines.push(`Phone: ${row.phone}`);
  if (row.website) lines.push(`Website: ${row.website}`);
  if (row.rating) lines.push(`Rating: ${row.rating}`);
  lines.push('');
  return lines;
}

const SHARED_LIST_REPORT_SLUGS = new Set([
  'restaurants',
  'stores',
  'rest',
  'complete-list',
]);

export function normalizeSharedListReportSlug(name = '') {
  const cleaned = String(name || '').replace(/\.pdf$/i, '').trim().toLowerCase();
  if (cleaned === 'complete-list' || cleaned === 'complete_list') return 'complete-list';
  if (cleaned === 'restaurants' || cleaned === 'restaurant') return 'restaurants';
  if (cleaned === 'stores' || cleaned === 'store') return 'stores';
  if (cleaned === 'rest' || cleaned === 'the-rest') return 'rest';
  return cleaned;
}

export function isSharedListReportSlug(name = '') {
  return SHARED_LIST_REPORT_SLUGS.has(normalizeSharedListReportSlug(name));
}

function tripHeading(shared = {}) {
  const trip = shared.trip && typeof shared.trip === 'object' ? shared.trip : {};
  const title = cleanText(trip.title || trip.name || 'Vacation');
  const start = text(trip.start_date || trip.startDate);
  const end = text(trip.end_date || trip.endDate);
  const dates = start && end ? `${start} – ${end}` : (start || end || '');
  return dates ? `${title} (${dates})` : title;
}

function assignedPlaceIds(shared = {}) {
  const ids = new Set();
  const assignments = shared.assignments && typeof shared.assignments === 'object' ? shared.assignments : {};
  for (const list of Object.values(assignments)) {
    for (const entry of Array.isArray(list) ? list : []) {
      const id = entry?.place_id ?? entry?.place?.id;
      if (id != null && String(id).trim()) ids.add(String(id));
    }
  }
  return ids;
}

function sourceTag(place = {}, override = {}) {
  const candidates = [
    typeof place.source === 'string' ? place.source : place.source?.source,
    typeof override.source === 'string' ? override.source : override.source?.source,
    place.sourceRecord?.source,
    override.sourceRecord?.source,
  ];
  return candidates.map((value) => text(value).toLowerCase()).find(Boolean) || '';
}

function hasStructuredPlaceMetadata(place = {}, override = {}) {
  if (resolveThingCoords(place, override)) return true;
  if (text(place.sourceRef?.id || override.sourceRef?.id)) return true;
  if (VERIFIED_PLACE_SOURCES.has(sourceTag(place, override))) return true;
  const fields = thingFields(place, override);
  return Boolean(fields.address || fields.phone || fields.website || fields.rating);
}

function isBareMonthDay(name) {
  const m = name.match(/^([a-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?$/i);
  if (!m) return false;
  const monthToken = m[1].toLowerCase();
  const dayNum = Number(m[2]);
  if (dayNum < 1 || dayNum > 31 || monthToken.length < 3) return false;
  return MONTH_LONG_NAMES.some((full) => full === monthToken || (monthToken.length <= 4 && full.startsWith(monthToken)));
}

function isUnassignedChatFragment(rawName) {
  const name = text(rawName);
  if (!name || name.length < 2) return true;
  if (INTERNAL_SLUG_RE.test(name)) return true;
  if (LEADING_MARKUP_RE.test(name) || INLINE_GARBAGE_RE.test(name) || TRAILING_PUNCT_RE.test(name)) return true;
  if ((name.match(/\(/g) || []).length !== (name.match(/\)/g) || []).length) return true;
  if (!isTripThingName(name)) return true;
  if (TRAILING_FUNCTION_WORD_RE.test(name)) return true;
  if (BARE_TIME_LABEL_RE.test(name) || isBareMonthDay(name) || META_CONVERSATION_RE.test(name) || PARTY_COMPOSITION_RE.test(name)) return true;
  if (LOWER_PRONOUN_RE.test(name)) return true;
  const words = name.split(/\s+/).filter(Boolean);
  const firstWord = words[0].toLowerCase().replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
  if (LEADING_FRAGMENT_WORDS.has(firstWord)) return true;
  const capitalized = words.filter((word) => /^\p{Lu}/u.test(word)).length;
  if (words.length > 5 && capitalized === 0) return true;
  if (words.length > 7 && capitalized < 2) return true;
  return false;
}

export function isKeepsakeReportPlace(row = {}, { assignedIds = new Set() } = {}) {
  const place = row?.place && typeof row.place === 'object' ? row.place : row;
  const override = row?.override && typeof row.override === 'object' ? row.override : {};
  const name = text(place?.name || place?.title || override?.title);
  if (!name) return false;
  const isAssigned = (place?.id != null && assignedIds.has(String(place.id)))
    || (Array.isArray(override.dayIds) && override.dayIds.length > 0);
  if (isAssigned) return true;
  if (INTERNAL_SLUG_RE.test(name)) return false;
  if (hasStructuredPlaceMetadata(place, override)) {
    return !INLINE_GARBAGE_RE.test(name) && isTripThingName(name);
  }
  return !isUnassignedChatFragment(name);
}

function filterKeepsakeReportRows(rows = [], prepared = {}) {
  const assignedIds = assignedPlaceIds(prepared);
  const kept = rows.filter((row) => isKeepsakeReportPlace(row, { assignedIds }));
  const assignedKeys = new Set();
  for (const row of kept) {
    const place = row.place || {};
    const override = row.override || {};
    const isAssigned = (place.id != null && assignedIds.has(String(place.id)))
      || (Array.isArray(override.dayIds) && override.dayIds.length > 0);
    if (!isAssigned) continue;
    const key = normalizeTripThingName(text(place.name || place.title || override.title));
    if (key) assignedKeys.add(key);
  }
  const seenUnassigned = new Set();
  return kept.filter((row) => {
    const place = row.place || {};
    const override = row.override || {};
    const isAssigned = (place.id != null && assignedIds.has(String(place.id)))
      || (Array.isArray(override.dayIds) && override.dayIds.length > 0);
    if (isAssigned) return true;
    const key = normalizeTripThingName(text(place.name || place.title || override.title));
    if (!key) return false;
    if (assignedKeys.has(key) || seenUnassigned.has(key)) return false;
    seenUnassigned.add(key);
    return true;
  });
}

function rowsForSlug(shared = {}, slug = '') {
  const prepared = applyProductKeepsakeOverrides(shared);
  const buckets = keepsakeListBuckets(prepared);
  let rows = [];
  if (slug === 'restaurants') rows = buckets.Restaurants;
  else if (slug === 'stores') rows = buckets.Stores;
  else if (slug === 'rest') rows = buckets['Shows, Tours and the Rest'];
  else if (slug === 'complete-list') {
    rows = [
      ...buckets.Restaurants,
      ...buckets.Stores,
      ...buckets['Shows, Tours and the Rest'],
      ...buckets.Hotels,
    ];
  }
  return filterKeepsakeReportRows(rows, prepared);
}

function dailyRows(shared = {}, dayNumber = 1) {
  const prepared = applyProductKeepsakeOverrides(shared);
  const days = Array.isArray(prepared.days) ? prepared.days : [];
  const day = days.find((row) => Number(row.day_number) === Number(dayNumber))
    || days[Number(dayNumber) - 1];
  if (!day) return [];
  const rows = prepared.assignments?.[String(day.id)] || prepared.assignments?.[day.id] || [];
  return (Array.isArray(rows) ? rows : []).map((assignment) => {
    const place = assignment.place || {};
    const override = prepared.thingOverrides?.[`place:${place.id}`] || {};
    const time = text(
      assignment.start_time
      || assignment.time
      || place.place_time
      || place.time,
    ) || 'TBD';
    return { place, override, time };
  });
}

export function renderSharedTripReportPdf(shared = {}, { report = '', dayNumber = 0 } = {}) {
  const slug = normalizeSharedListReportSlug(report);
  const titleParts = [tripHeading(shared)];
  const lines = [];

  if (slug === 'daily' || Number(dayNumber) > 0) {
    const day = Number(dayNumber) || 1;
    titleParts.push(`Day ${day} printout`);
    const items = dailyRows(shared, day);
    for (const item of items) {
      lines.push(`${item.time} — ${cleanText(item.place.name || item.place.title)}`);
      lines.push(...formatThingBlock(item.place, item.override).slice(1));
    }
    if (!items.length) lines.push('No timed items for this day.');
  } else if (isSharedListReportSlug(slug)) {
    const label = slug === 'restaurants'
      ? 'Restaurants'
      : slug === 'stores'
        ? 'Stores'
        : slug === 'rest'
          ? 'The Rest'
          : 'Complete List';
    titleParts.push(label);
    const items = rowsForSlug(shared, slug);
    for (const item of items) {
      lines.push(...formatThingBlock(item.place, item.override));
    }
    if (!items.length) lines.push('No items in this section.');
  } else {
    return null;
  }

  return renderMinimalTextPdf({ title: titleParts.join(' — '), lines });
}

export function placeNamesForReport(shared = {}, { report = '', dayNumber = 0 } = {}) {
  const slug = normalizeSharedListReportSlug(report);
  if (slug === 'daily' || Number(dayNumber) > 0) {
    return dailyRows(shared, Number(dayNumber) || 1)
      .map((item) => cleanText(item.place.name || item.place.title))
      .filter(Boolean);
  }
  if (!isSharedListReportSlug(slug)) return [];
  return rowsForSlug(shared, slug)
    .map((item) => cleanText(item.place.name || item.place.title))
    .filter(Boolean);
}
