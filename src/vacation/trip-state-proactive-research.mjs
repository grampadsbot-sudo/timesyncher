import { nominatimForwardSearch, tryGeocodeLabel } from './place-search-geocode.mjs';
import { filterPlacesWithinRadius } from './place-search-radius-filter.mjs';
import { searchTavily } from './poi-search.mjs';
import { queryVkSearchPlaces } from './vk-search-place-identity.mjs';
import { buildProviderEnv } from './provider-env.mjs';
import { digestTripState } from './trip-state-action-site.mjs';
import { isTripThingName, normalizeTripThingName } from './trip-thing-name-shape.mjs';

const categories = [
  { type: 'hotel', category: 'hotel', target: 'lodging options', osmTypes: ['hotel', 'motel', 'guest_house', 'hostel', 'resort'] },
  { type: 'park', category: 'activity', target: 'parks and local attractions', osmTypes: ['park', 'garden', 'nature_reserve', 'attraction', 'museum', 'viewpoint'] },
  { type: 'restaurant', category: 'restaurant', target: 'casual local dining', osmTypes: ['restaurant', 'cafe', 'fast_food'] },
  { type: 'bar', category: 'restaurant', target: 'bars and nightlife', osmTypes: ['bar', 'pub', 'nightclub'] },
  { type: 'event', category: 'activity', target: 'local events on these dates' },
];

async function searchWebPlaces(q, { area, center, category, osmTypes, env, fetchImpl }) {
  const { results } = await searchTavily(q, { env, fetchImpl });
  const matches = await Promise.allSettled(results.map(async ({ title, url }) => {
    const name = title.split(/\s+[|—–-]\s+|,\s+/)[0].trim();
    if (!isTripThingName(name)) return null;
    const { hits } = await nominatimForwardSearch(fetchImpl, `${name}, ${area}`, null, { env, limit: 3 });
    const places = hits.filter((hit) => hit.osm_type && hit.osm_id && hit.lat && hit.lon
      && osmTypes.includes(hit.type) && normalizeTripThingName(hit.name) === normalizeTripThingName(name))
      .map((hit) => ({
        externalId: `${hit.osm_type}/${hit.osm_id}`, title: hit.name, address: hit.display_name,
        lat: Number(hit.lat), lng: Number(hit.lon), source: 'tavily', url,
      }));
    return filterPlacesWithinRadius(places, center, () => category).places[0];
  }));
  return matches.flatMap((match) => match.status === 'fulfilled' && match.value ? [match.value] : []);
}

const DEFAULT_PROACTIVE_SEARCH_DEADLINE_MS = 45_000;
const MAX_PROACTIVE_SEARCH_DEADLINE_MS = 55_000;

export function proactiveSearchDeadlineMs(env = process.env) {
  const raw = env?.VK_PROACTIVE_SEARCH_DEADLINE_MS;
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return DEFAULT_PROACTIVE_SEARCH_DEADLINE_MS;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_PROACTIVE_SEARCH_DEADLINE_MS;
  return Math.min(MAX_PROACTIVE_SEARCH_DEADLINE_MS, Math.round(parsed));
}

export async function searchProactiveItinerary({
  destination, start, end, criteria, targets = {}, turn, key, env, fetchImpl = globalThis.fetch,
}) {
  const area = String(destination || '').trim().slice(0, 280);
  const waiting = { key, state: 'failed', turn, areas: area ? [area] : [], gaps: [] };
  const providerEnv = buildProviderEnv(env);
  const deadline = AbortSignal.timeout(proactiveSearchDeadlineMs(providerEnv));
  const fetchBounded = (url, options = {}) => fetchImpl(url, {
    ...options, signal: options.signal ? AbortSignal.any([options.signal, deadline]) : deadline,
  });
  let center = null;
  try {
    center = await tryGeocodeLabel(fetchBounded, area, [], null, { env: providerEnv });
  } catch (error) {
    center = error ? null : null;
  }
  if (!center) {
    return { research: { ...waiting, gaps: ['The destination could not be resolved for place search.'] }, candidates: {} };
  }
  const requested = categories.filter(({ type }) => Object.hasOwn(targets, type));
  const selected = requested.length ? requested : categories.slice(0, 3);
  const attempts = await Promise.all(selected.map(async ({ type, category, target, osmTypes }) => {
    const q = [area, start === end ? start : `${start} to ${end}`, target, ...(targets[type] || []), ...criteria].join(' ').slice(0, 240);
    const search = () => queryVkSearchPlaces(fetchBounded, providerEnv, { center, locationText: area },
      [{ q, category, areaHint: area }]);
    const failed = { places: [], failed: true };
    const result = providerEnv.VK_SEARCH_BOT_PRIMARY === '0' ? { places: [] } : await search().catch((error) => {
      if (deadline.aborted || (error?.httpStatus && error.httpStatus < 500 && error.httpStatus !== 429)) return failed;
      return search().catch(() => failed);
    });
    const places = result.places.filter((place) => place.externalId && isTripThingName(place.title));
    let webFailed = false;
    if (places.length < 3 && osmTypes && providerEnv.tavily && !deadline.aborted) {
      try {
        const webPlaces = await searchWebPlaces(q, { area, center, category, osmTypes, env: providerEnv, fetchImpl: fetchBounded });
        const names = new Set(places.map((place) => normalizeTripThingName(place.title)));
        for (const place of webPlaces) {
          const name = normalizeTripThingName(place.title);
          if (names.has(name)) continue;
          places.push(place);
          names.add(name);
        }
      } catch {
        webFailed = true;
      }
    }
    const candidates = places.slice(0, 3).map((place) => {
      const web = place.source === 'tavily';
      const result_id = `${web ? 'tavily' : 'vk'}-${digestTripState([place.externalId, place.address, place.lat, place.lng]).slice(0, 40)}`;
      const facts = [place.address, place.price == null ? '' : `Reported price: ${place.price}`, web ? place.url : '']
        .map((value) => String(value || '').trim().slice(0, 280)).filter(Boolean);
      return { result_id, title: place.title.slice(0, 280), type, area, source: web ? 'tavily' : 'vk_search', turn, facts: [...new Set(facts)] };
    });
    return { type, candidates, failed: candidates.length === 0 && (result.failed || webFailed) };
  }));
  const gaps = attempts.flatMap(({ type, candidates, failed }) => (failed || !candidates.length
    ? [`${type}: ${failed ? 'search unavailable' : 'no verified options'}`] : []));
  const candidates = Object.fromEntries(attempts.flatMap((result) => result.candidates || [])
    .map((candidate) => [candidate.result_id, candidate]));
  const allFailed = attempts.every(({ failed }) => failed);
  const state = Object.keys(candidates).length ? (gaps.length ? 'partial' : 'complete')
    : allFailed ? 'failed' : 'empty';
  return {
    research: { ...waiting, state, gaps, ...(state === 'failed' && allFailed ? { provider_unavailable: true } : {}) },
    candidates,
  };
}

const SEARCH_CATEGORY_ALIASES = {
  hotel: 'hotel',
  hotels: 'hotel',
  lodging: 'hotel',
  resort: 'hotel',
  resorts: 'hotel',
  stay: 'hotel',
  park: 'park',
  parks: 'park',
  theme_park: 'park',
  'theme park': 'park',
  'theme parks': 'park',
  activity: 'park',
  activities: 'park',
  attraction: 'park',
  attractions: 'park',
  restaurant: 'restaurant',
  restaurants: 'restaurant',
  dining: 'restaurant',
  meal: 'restaurant',
  meals: 'restaurant',
  food: 'restaurant',
  cafe: 'restaurant',
  bar: 'bar',
  bars: 'bar',
  nightlife: 'bar',
  drinks: 'bar',
  event: 'event',
  events: 'event',
  show: 'event',
  shows: 'event',
};

export function normalizeSearchCategory(raw) {
  const key = String(raw || '').trim().toLowerCase().replace(/[\s-]+/g, ' ');
  return SEARCH_CATEGORY_ALIASES[key] || null;
}

export function normalizeSearchCriteria(raw) {
  if (typeof raw === 'string') {
    const trimmed = raw.trim().slice(0, 240);
    return trimmed ? [trimmed] : [];
  }
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item ?? '').trim().slice(0, 120)).filter(Boolean).slice(0, 6);
  }
  if (raw && typeof raw === 'object') {
    const terms = [];
    for (const [k, v] of Object.entries(raw)) {
      if (v == null || v === false || v === '') continue;
      if (v === true) terms.push(String(k).replace(/[_-]+/g, ' ').trim());
      else if (Array.isArray(v)) terms.push(...v.map((entry) => String(entry ?? '').trim()).filter(Boolean));
      else terms.push(`${String(k).replace(/[_-]+/g, ' ').trim()}: ${String(v).trim()}`);
    }
    return [...new Set(terms.map((item) => item.slice(0, 120)).filter(Boolean))].slice(0, 6);
  }
  return [];
}

export async function searchTripStatePlaces({
  area, category, criteria, start = '', end = '', turn = 1, key = 'search', env = process.env, fetchImpl = globalThis.fetch,
}) {
  const mappedType = normalizeSearchCategory(category);
  const terms = normalizeSearchCriteria(criteria);
  const resolvedArea = String(area || '').trim().slice(0, 280);
  if (!resolvedArea || !mappedType || !terms.length) {
    return {
      research: { key, state: 'failed', turn, areas: resolvedArea ? [resolvedArea] : [], gaps: ['Invalid search arguments.'] },
      candidates: {},
    };
  }
  return searchProactiveItinerary({
    destination: resolvedArea,
    start: String(start || ''),
    end: String(end || start || ''),
    criteria: terms,
    targets: { [mappedType]: terms },
    turn,
    key,
    env,
    fetchImpl,
  });
}
