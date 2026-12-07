import { pickStoredThingDescription } from '../../../../src/vacation/list-row-description.mjs';
import { mergeStoredCcabNarrativeIntoOverride } from '../../../../src/vacation/stored-ccab-narrative-merge.mjs';
import {
  isPlaceholderLogoUrl,
  resolveThingLogoDisplayUrl,
  resolveThingLogoUrl,
} from '../../../../src/vacation/thing-logo-capture.mjs';
import { productThingCategory } from '../../../../src/vacation/keepsake-product-overrides.mjs';

export const LIST_TAB_IDS = ['flights', 'hotels', 'cars', 'restaurants', 'stores', 'events'];

const DEFAULT_SORT = { key: 'name', dir: 'asc' };

function text(value) {
  return String(value ?? '').trim();
}

function overrideFor(trip, place) {
  return trip?.thingOverrides?.[`place:${place.id}`] || {};
}

function sourceRecord(place, override) {
  const meta = place.metadata && typeof place.metadata === 'object' ? place.metadata : {};
  return (
    override.sourceRecord ||
    place.sourceRecord ||
    meta.sourceRecord ||
    (place.source && typeof place.source === 'object' ? place.source : null) ||
    {}
  );
}

export function parsePrice(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value >= 0 ? value : null;
  const s = String(value).trim();
  if (!s) return null;
  const plain = s.match(/^([\d,]+(?:\.\d+)?)$/);
  if (plain) {
    const parsed = Number(plain[1].replace(/,/g, ''));
    return Number.isFinite(parsed) ? parsed : null;
  }
  const direct = Number(s.replace(/,/g, ''));
  if (Number.isFinite(direct) && direct >= 0 && /^[\d.]/.test(s.replace(/,/g, ''))) return direct;
  const match = s.match(/\$\s*([\d,]+(?:\.\d+)?)/);
  if (!match) return null;
  const matched = Number(match[1].replace(/,/g, ''));
  return Number.isFinite(matched) ? matched : null;
}

export function formatUsd(amount, currency = 'USD') {
  const code = text(currency).toUpperCase();
  const n = Number(amount);
  if (!Number.isFinite(n)) return '—';
  const body = n.toLocaleString('en-US', { maximumFractionDigits: 0 });
  if (code === 'USD' || code === '') return `$${body}`;
  return `${code} ${body}`;
}

function tripCurrency(trip) {
  return text(trip?.trip?.currency) || 'USD';
}

const EVENT_TYPE_LABELS = {
  family_event: 'Family event',
  tour: 'Tour',
  music: 'Music',
  workout: 'Workout',
  artist: 'Artist',
  theatre: 'Theatre',
  sightseeing: 'Sightseeing',
  activity: 'Activity',
  event: 'Event',
};

function humanizeTypeKey(raw) {
  const key = text(raw).toLowerCase();
  if (EVENT_TYPE_LABELS[key]) return EVENT_TYPE_LABELS[key];
  if (key.includes('_')) {
    return key
      .split('_')
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ');
  }
  if (!raw) return 'Event';
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

export function tabCategoryKey(place, trip) {
  const override = overrideFor(trip, place);
  const category = productThingCategory(place, override);
  if (category === 'flight') return 'flight';
  if (category === 'hotel') return 'hotel';
  if (category === 'restaurant' || category === 'bar') return 'restaurant';
  if (category === 'car') return 'car';
  if (category === 'store') return 'store';
  return 'event';
}

export function placesForCategoryTab(trip, tab) {
  const places = trip?.places || [];
  if (tab === 'flights') return places.filter((p) => tabCategoryKey(p, trip) === 'flight');
  if (tab === 'hotels') return places.filter((p) => tabCategoryKey(p, trip) === 'hotel');
  if (tab === 'cars') return places.filter((p) => tabCategoryKey(p, trip) === 'car');
  if (tab === 'restaurants') return places.filter((p) => tabCategoryKey(p, trip) === 'restaurant');
  if (tab === 'stores') return places.filter((p) => tabCategoryKey(p, trip) === 'store');
  if (tab === 'events') {
    return places.filter((p) => {
      const k = tabCategoryKey(p, trip);
      return k === 'event';
    });
  }
  return places;
}

export function placeName(place) {
  return text(place.name || place.title || 'Untitled');
}

function neighborhood(place, override, source) {
  return text(
    override.neighborhood ||
      source.neighborhood ||
      place.neighborhood ||
      place.metadata?.neighborhood,
  );
}

function tagList(place, override, source) {
  const raw =
    override.restaurantTags ||
    override.storeTags ||
    override.tags ||
    source.tags ||
    source.restaurantTags ||
    source.storeTags ||
    place.metadata?.tags;
  if (Array.isArray(raw)) return raw.map((t) => text(t)).filter(Boolean);
  if (typeof raw === 'string') {
    return raw
      .split(/[,;|]/)
      .map((t) => text(t))
      .filter(Boolean);
  }
  return [];
}

function restTypeLabel(place, override) {
  const raw = text(
    override.presentationType ||
      override.eventType ||
      override.categoryLabel ||
      place.category_name ||
      place.category?.name ||
      override.category,
  );
  return humanizeTypeKey(raw);
}

function placeMatchesTypeFilter(place, trip, tab, typeFilter) {
  const selected = text(typeFilter);
  if (!selected || selected === 'All types') return true;
  const override = overrideFor(trip, place);
  if (tab === 'events') return restTypeLabel(place, override) === selected;
  const source = sourceRecord(place, override);
  return tagList(place, override, source).includes(selected);
}

function placeMatchesAreaFilter(place, trip, areaFilter) {
  const selected = text(areaFilter);
  if (!selected || selected === 'All areas') return true;
  const override = overrideFor(trip, place);
  const source = sourceRecord(place, override);
  return neighborhood(place, override, source) === selected;
}

export function areaChipsForTab(places, trip, tab, filters = {}) {
  const chips = ['All areas'];
  const seen = new Set();
  for (const place of places) {
    if (!placeMatchesTypeFilter(place, trip, tab, filters.type)) continue;
    const override = overrideFor(trip, place);
    const source = sourceRecord(place, override);
    const area = neighborhood(place, override, source);
    if (area && !seen.has(area)) {
      seen.add(area);
      chips.push(area);
    }
  }
  return chips;
}

export function typeChipsForTab(places, trip, tab, filters = {}) {
  if (tab === 'restaurants' || tab === 'stores' || tab === 'events') {
    const chips = ['All types'];
    const seen = new Set();
    for (const place of places) {
      if (!placeMatchesAreaFilter(place, trip, filters.area)) continue;
      const override = overrideFor(trip, place);
      const source = sourceRecord(place, override);
      if (tab === 'events') {
        const label = restTypeLabel(place, override);
        const dedupeKey = label.toLowerCase();
        if (label && !seen.has(dedupeKey)) {
          seen.add(dedupeKey);
          chips.push(label);
        }
        continue;
      }
      for (const tag of tagList(place, override, source)) {
        const dedupeKey = tag.toLowerCase();
        if (!seen.has(dedupeKey)) {
          seen.add(dedupeKey);
          chips.push(tag);
        }
      }
    }
    return chips;
  }
  return [];
}

export function reconcileListFilters(filters = {}, areaChips = [], typeChips = []) {
  const area = text(filters.area);
  const type = text(filters.type);
  let nextArea = area || 'All areas';
  let nextType = type || 'All types';
  if (nextArea !== 'All areas' && !areaChips.includes(nextArea)) nextArea = 'All areas';
  if (nextType !== 'All types' && !typeChips.includes(nextType)) nextType = 'All types';
  return { area: nextArea, type: nextType };
}

export function filterPlaces(places, trip, tab, filters = {}) {
  const area = text(filters.area);
  const type = text(filters.type);
  return places.filter((place) => {
    const override = overrideFor(trip, place);
    const source = sourceRecord(place, override);
    if (area && area !== 'All areas') {
      const nb = neighborhood(place, override, source);
      if (nb !== area) return false;
    }
    if (type && type !== 'All types') {
      if (tab === 'events') {
        if (restTypeLabel(place, override) !== type) return false;
      } else {
        const tags = tagList(place, override, source);
        if (!tags.includes(type)) return false;
      }
    }
    return true;
  });
}

export function numericPrice(place, trip) {
  const override = overrideFor(trip, place);
  const source = sourceRecord(place, override);
  return (
    parsePrice(override.price) ??
    parsePrice(place.price) ??
    parsePrice(source.price) ??
    parsePrice(source.totalPrice)
  );
}

export function sortPlaces(places, trip, sort = DEFAULT_SORT) {
  const key = sort?.key === 'price' ? 'price' : 'name';
  const dir = sort?.dir === 'desc' ? 'desc' : 'asc';
  const sign = dir === 'asc' ? 1 : -1;
  const rows = [...places];
  rows.sort((a, b) => {
    if (key === 'price') {
      const pa = numericPrice(a, trip);
      const pb = numericPrice(b, trip);
      const aMissing = pa == null;
      const bMissing = pb == null;
      if (aMissing && bMissing) {
        return sign * placeName(a).localeCompare(placeName(b), undefined, { numeric: true, sensitivity: 'base' });
      }
      if (aMissing) return 1;
      if (bMissing) return -1;
      if (pa !== pb) return sign * (pa - pb);
      return sign * placeName(a).localeCompare(placeName(b), undefined, { numeric: true, sensitivity: 'base' });
    }
    return sign * placeName(a).localeCompare(placeName(b), undefined, { numeric: true, sensitivity: 'base' });
  });
  return rows;
}

export function emptyStateMessage(tab, { categoryCount, filterActive }) {
  if (categoryCount === 0) return 'No items in this category yet.';
  if (!filterActive) return 'No items in this category yet.';
  if (tab === 'restaurants') return 'No restaurants match those tags.';
  if (tab === 'stores') return 'No stores match those tags.';
  return 'No items match this filter.';
}

function fareDirectionLabel(override = {}) {
  const raw = text(override.fareDirection || override.tripType || override.pricingType).toLowerCase();
  if (raw.includes('round')) return 'round trip';
  if (raw.includes('one')) return 'one-way';
  return '';
}

export function flightPriceDisplay(place, trip) {
  const override = overrideFor(trip, place);
  const price = numericPrice(place, trip);
  if (price == null) return '';
  const fare = fareDirectionLabel(override);
  const amt = formatUsd(price, tripCurrency(trip));
  return fare ? `${amt} ${fare}` : amt;
}

export function flightSchedule(place, trip) {
  const override = overrideFor(trip, place);
  const source = sourceRecord(place, override);
  const depart = text(
    override.departureTime ||
      override.departTime ||
      source.departureTime ||
      source.departTime,
  );
  const arrive = text(
    override.arrivalTime || override.arriveTime || source.arrivalTime || source.arriveTime,
  );
  return { depart, arrive };
}

export function hotelPriceDisplay(place, trip) {
  const price = numericPrice(place, trip);
  return price == null ? '' : formatUsd(price, tripCurrency(trip));
}

export function carPriceDisplay(place, trip) {
  const price = numericPrice(place, trip);
  return price == null ? '' : formatUsd(price, tripCurrency(trip));
}

export function carSubtitle(place, trip) {
  const override = overrideFor(trip, place);
  const source = sourceRecord(place, override);
  return text(
    override.carType ||
      override.vehicleClass ||
      source.carType ||
      source.vehicleClass ||
      override.rentalCompany ||
      source.rentalCompany,
  );
}

export function listRowSubstanceDescription(place, trip) {
  const override = overrideFor(trip, place);
  const source = sourceRecord(place, override);
  return pickStoredThingDescription({ override, source, place });
}

export function rowSummary(place, trip) {
  return listRowSubstanceDescription(place, trip);
}

export function logoUrlForPlace(place, trip) {
  const mergedOverride = mergeStoredCcabNarrativeIntoOverride(place, {
    ...(overrideFor(trip, place) || {}),
  });
  const resolved = text(resolveThingLogoDisplayUrl(place, mergedOverride));
  if (resolved && !isPlaceholderLogoUrl(resolved)) return resolved;
  const fromResolver = text(resolveThingLogoUrl(place, mergedOverride));
  if (fromResolver && !isPlaceholderLogoUrl(fromResolver)) return fromResolver;
  const source = sourceRecord(place, mergedOverride);
  const explicit = text(
    mergedOverride.logoUrl
      || mergedOverride.iconUrl
      || place.logoUrl
      || place.captured_logo_url
      || source.logoUrl
      || source.logo
      || source.favicon,
  );
  if (explicit && !isPlaceholderLogoUrl(explicit)) return explicit;
  return '';
}

export function hotelFirstRowNote(place, trip, isFirstHotel) {
  if (!isFirstHotel) return '';
  const override = overrideFor(trip, place);
  return text(override.hotelNote || override.hotel_note || override.itineraryNote);
}

export function sortIndicator(activeKey, activeDir, key) {
  if (activeKey !== key) return '';
  return activeDir === 'asc' ? ' ↑' : ' ↓';
}
