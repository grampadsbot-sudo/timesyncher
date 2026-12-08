import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isUsableMapLatLng } from '../apps/vacation-client/src/lib/usableMapCoords.mjs';
import {
  BUDGET_BUCKET_ORDER,
  budgetCompletenessScore,
  buildBudgetModel,
  tripBudgetTargetTotal,
} from '../apps/vacation-client/src/lib/budgetModel.mjs';
import {
  buildStarRatingStates,
  parseStarRating,
  primaryPlaceStarRating,
  renderStarRatingHtml,
  roundStarRatingToHalf,
  starRatingAccessibilityLabel,
} from '../apps/vacation-client/src/lib/starRatingModel.mjs';
import {
  buildDayTimeline,
  estimateTravelMinutes,
  mapPlacesForTimeline,
  parseClockToMinutes,
  parseDurationMinutes,
  shiftDayIndex,
  sortedDays,
} from '../apps/vacation-client/src/lib/dayTimelineModel.mjs';
import {
  LIST_TAB_IDS,
  filterPlaces,
  parsePrice,
  placesForCategoryTab,
  sortPlaces,
} from '../apps/vacation-client/src/lib/listTabModel.mjs';
import { evaluateVkAppConversationManager } from '../src/vacation/vk-conversation-manager.mjs';
import { GOAL_STATUSES, THREAD_STATUSES } from '../lib/shared/conversation-manager/index.js';

const SEED = (Number.parseInt(process.env.PROPERTY_SEED || '', 10) || 0x1339) >>> 0;
const CASES = Number.parseInt(process.env.PROPERTY_CASES || '', 10) || 250;
const NOW = '2026-12-07T00:00:00.000Z';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashName(name) {
  let h = 2166136261;
  for (const ch of name) h = Math.imul(h ^ ch.codePointAt(0), 16777619) >>> 0;
  return h;
}

const PIECES = [
  '', ' ', '\t', '\n', 'Paris', 'Kyoto', 'São Paulo', '東京', 'Москва', 'القاهرة', 'עברית', '🧳', '👨‍👩‍👧‍👦', '🏳️‍🌈',
  'e\u0301', '\u200b', '\u202e', '\u0000', '\ud800', '\udfff', '\ufeff', '<script>alert(1)</script>', '"\'&<>',
  '$', '-', '.', ',', '/', ':', 'am', 'pm', 'stars', 'night', 'h', 'min', 'rated 4.5 stars', 'scores 9/10',
  'stop', "that's all", 'March 3-7', 'next week', '2 adults', 'budget $3000', 'vegan', 'slow pace', 'Infinity', 'NaN',
];

const NUMERIC_STRINGS = [
  '', ' ', '0', '-0', '-12', '12.5', '$1,234.56', '$ 99', '1e309', '9'.repeat(400), 'NaN', 'Infinity', '-Infinity',
  '4.5 stars', '10/10', '3 out of 5', '2h 30m', '90 min', '1.5 hours', '25:99', '12:00 am', '12 pm', '7:15pm',
  '10 - 11 am', '٣٫٥', '１２', '$120/night', '$80-$120', '0x1F', '.5', '5.', '1,,,2', '   42   ', '-$40',
];

const CATEGORY_NAMES = ['Restaurant', 'Hotel', 'Flight', 'Car Rental', 'Store', 'Museum', 'bar', 'Tour', ''];
const OVERRIDE_CATEGORIES = ['restaurant', 'hotel', 'flight', 'car', 'store', 'event', 'bar', ''];

function makeGen(rand) {
  const g = {
    rand,
    int: (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1)),
    float: (lo, hi) => lo + rand() * (hi - lo),
    bool: (p = 0.5) => rand() < p,
    pick: (items) => items[Math.floor(rand() * items.length)],
    maybe: (make, p = 0.6) => (rand() < p ? make() : undefined),
    list: (lo, hi, make) => Array.from({ length: g.int(lo, hi) }, (_, i) => make(i)),
    weirdNumber: () => g.pick([
      NaN, Infinity, -Infinity, -0, 0, -1, 1, -1e9, 1e308, -1e308, Number.MAX_SAFE_INTEGER, Number.MIN_VALUE,
      Number.EPSILON, g.float(-1e6, 1e6), g.int(-100, 100), g.float(0, 10),
    ]),
    uni: () => {
      if (g.bool(0.04)) return g.pick(PIECES).repeat(g.int(500, 4000));
      return g.list(0, 6, () => g.pick(PIECES)).join(g.pick(['', ' ', '\n']));
    },
    numeric: () => (g.bool(0.7) ? g.pick(NUMERIC_STRINGS) : g.uni()),
    scalar: () => g.pick([
      () => null, () => undefined, () => true, () => false, () => g.weirdNumber(), () => g.uni(), () => g.numeric(),
      () => ({}), () => [], () => [g.uni()], () => ({ value: g.uni() }),
    ])(),
  };
  return g;
}

function preview(value) {
  const seen = new WeakSet();
  const text = JSON.stringify(value, (key, v) => {
    if (v === undefined) return '[undefined]';
    if (typeof v === 'number' && !Number.isFinite(v)) return `[${v}]`;
    if (typeof v === 'string' && v.length > 80) return `${v.slice(0, 80)}...[${v.length}]`;
    if (v && typeof v === 'object') {
      if (seen.has(v)) return '[cycle]';
      seen.add(v);
    }
    return v;
  });
  return String(text).slice(0, 600);
}

function forAll(name, generate, check) {
  test(name, () => {
    const seed = (SEED ^ hashName(name)) >>> 0;
    const g = makeGen(mulberry32(seed));
    for (let index = 0; index < CASES; index += 1) {
      const input = generate(g);
      try {
        check(input, g);
      } catch (error) {
        console.error(`property "${name}" failed: PROPERTY_SEED=${SEED} case=${index}`);
        throw new Error(`${name} [PROPERTY_SEED=${SEED} case=${index}] input=${preview(input)}: ${error.message}`, { cause: error });
      }
    }
  });
}

function genPlace(g, index, dayIds) {
  const id = g.pick([100 + index, String(100 + index)]);
  const place = {
    id,
    name: g.maybe(g.uni),
    title: g.maybe(g.uni, 0.3),
    category_name: g.bool(0.8) ? g.pick(CATEGORY_NAMES) : g.uni(),
    price: g.maybe(() => (g.bool(0.5) ? g.numeric() : g.weirdNumber())),
    lat: g.maybe(() => (g.bool(0.6) ? g.float(-90, 90) : g.scalar())),
    lng: g.maybe(() => (g.bool(0.6) ? g.float(-180, 180) : g.scalar())),
    place_time: g.maybe(g.numeric, 0.3),
  };
  const override = g.maybe(() => ({
    price: g.maybe(g.numeric),
    category: g.pick(OVERRIDE_CATEGORIES),
    timeline: g.bool(0.7),
    startTime: g.maybe(g.numeric),
    duration: g.maybe(g.numeric),
    pricePerPerson: g.maybe(g.scalar, 0.3),
    stayDays: g.maybe(g.weirdNumber, 0.3),
    checkInDate: g.maybe(() => g.pick(['2026-05-01', '', g.uni()]), 0.3),
    checkOutDate: g.maybe(() => g.pick(['2026-05-04', '', g.uni()]), 0.3),
    dayIds: g.maybe(() => g.list(0, 3, () => (dayIds.length && g.bool(0.8) ? g.pick(dayIds) : g.scalar())), 0.4),
    perDaySchedule: g.maybe(() => Object.fromEntries(dayIds.map((d) => [String(d), { startTime: g.numeric(), duration: g.numeric() }])), 0.3),
    sourceRecord: g.maybe(() => ({ price: g.scalar(), totalPrice: g.scalar(), neighborhood: g.uni() }), 0.3),
    neighborhood: g.maybe(g.uni, 0.4),
    tags: g.maybe(() => (g.bool() ? g.uni() : g.list(0, 4, g.uni)), 0.4),
  }), 0.8);
  return { place, override };
}

function genTrip(g) {
  const days = g.list(0, 5, (i) => ({
    id: g.pick([i + 1, String(i + 1), `day-${i}`]),
    day_number: g.bool(0.8) ? i + 1 : g.pick([null, String(i + 1), g.weirdNumber()]),
    title: g.maybe(g.uni, 0.3),
    date: g.maybe(() => g.pick([`2026-05-0${i + 1}`, '', g.uni()]), 0.5),
  }));
  const dayIds = days.map((d) => d.id);
  const thingOverrides = {};
  const places = g.list(0, 8, (i) => {
    const { place, override } = genPlace(g, i, dayIds);
    if (override) thingOverrides[`place:${place.id}`] = override;
    return place;
  });
  const placeIds = places.map((p) => p.id);
  if (g.bool(0.4)) {
    thingOverrides.__budgetTargets = Object.fromEntries(
      [...BUDGET_BUCKET_ORDER.map((b) => `overall:${b}`), g.uni()].map((key) => [key, g.scalar()]),
    );
  }
  const assignments = {};
  for (const day of days) {
    if (!g.bool(0.8)) continue;
    assignments[String(day.id)] = g.list(0, 5, (i) => ({
      place_id: placeIds.length && g.bool(0.85) ? g.pick(placeIds) : g.scalar(),
      notes: g.maybe(g.uni, 0.4),
      order_index: g.maybe(g.weirdNumber, 0.4),
      place: g.maybe(() => ({ id: g.pick(placeIds.length ? placeIds : [i]), name: g.uni() }), 0.3),
    }));
  }
  return {
    trip: {
      currency: g.pick(['USD', 'EUR', '', undefined, g.uni()]),
      metadata: g.pick([undefined, null, [], { __budgetTargets: { 'overall:Hotel': g.scalar() } }]),
    },
    days,
    places,
    assignments,
    thingOverrides,
    reservations: g.maybe(() => g.list(0, 3, () => ({ place_id: g.pick([...placeIds, g.scalar()]) })), 0.4),
    budget: g.maybe(() => g.list(0, 3, () => ({ total_price: g.scalar(), amount: g.scalar() })), 0.3),
  };
}

const sum = (values) => values.reduce((acc, v) => acc + v, 0);
const near = (a, b) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));

forAll('usableMapCoords accepts every finite in-range coordinate away from the origin', (g) => {
  let lat = g.float(-90, 90);
  let lng = g.float(-180, 180);
  if (Math.abs(lat) < 0.5 && Math.abs(lng) < 0.5) lat = g.pick([1, -1]) * g.float(0.5, 90);
  if (g.bool(0.1)) lat = g.pick([90, -90]);
  if (g.bool(0.1)) lng = g.pick([180, -180]);
  const asString = g.bool(0.3);
  return { lat: asString ? String(lat) : lat, lng: asString ? ` ${lng} ` : lng };
}, ({ lat, lng }) => {
  assert.equal(isUsableMapLatLng(lat, lng), true);
});

forAll('usableMapCoords rejects NaN, Infinity, blank, non-numeric, out-of-range and origin coordinates', (g) => {
  const bad = () => g.pick([
    NaN, Infinity, -Infinity, undefined, null, '', '   ', 'abc', {}, 'NaN', 'Infinity', g.uni() + 'x',
    g.float(90.000001, 1e9) * g.pick([1, -1]),
  ]);
  const badLng = () => g.pick([bad(), g.float(180.000001, 1e9) * g.pick([1, -1])]);
  const good = () => g.float(-90, 90);
  const mode = g.int(0, 3);
  if (mode === 0) return { lat: bad(), lng: g.float(-180, 180) };
  if (mode === 1) return { lat: good(), lng: badLng() };
  if (mode === 2) return { lat: bad(), lng: badLng() };
  return { lat: g.float(-0.499, 0.499), lng: g.float(-0.499, 0.499) };
}, ({ lat, lng }) => {
  assert.equal(isUsableMapLatLng(lat, lng), false);
});

forAll('usableMapCoords never throws and accepted values are finite and in range', (g) => ({ lat: g.scalar(), lng: g.scalar() }), ({ lat, lng }) => {
  const ok = isUsableMapLatLng(lat, lng);
  assert.equal(typeof ok, 'boolean');
  if (ok) {
    assert.ok(Number.isFinite(Number(lat)) && Math.abs(Number(lat)) <= 90);
    assert.ok(Number.isFinite(Number(lng)) && Math.abs(Number(lng)) <= 180);
  }
});

forAll('starRatingModel stays within 0..5 half-stars for any input', (g) => g.scalar(), (value, g) => {
  const parsed = parseStarRating(value);
  assert.ok(parsed === null || (Number.isFinite(parsed) && parsed > 0 && parsed <= 5));
  const rounded = roundStarRatingToHalf(value);
  assert.ok(rounded === null || (rounded >= 0 && rounded <= 5 && Number.isInteger(rounded * 2)));
  const states = buildStarRatingStates(value);
  if (rounded === null) {
    assert.equal(states, null);
    assert.equal(starRatingAccessibilityLabel(value), '');
    assert.equal(renderStarRatingHtml(value), '');
    return;
  }
  assert.equal(states.length, 5);
  assert.match(`${states.join(',')},`, /^(?:full,)*(?:half,)?(?:empty,)*$/);
  const full = states.filter((s) => s === 'full').length;
  const half = states.filter((s) => s === 'half').length;
  assert.equal(full + half / 2, rounded);
  assert.match(starRatingAccessibilityLabel(value), /^[0-5](?:\.5)? out of 5 stars$/);
  const html = renderStarRatingHtml(value, { size: g.pick([16, 24, '20', undefined]), idPrefix: 'p' });
  assert.equal(html.match(/<svg /g).length, 5);
  assert.ok(!html.includes('<script'));
});

forAll('primaryPlaceStarRating returns null or a finite 1..5 rating for malformed overrides', (g) => g.pick([
  () => g.scalar(),
  () => ({ rating: g.scalar(), reviewThemes: g.scalar(), review1: g.uni(), review1Rating: g.scalar(), description: g.uni() }),
  () => ({ ratingSummary: `${g.uni()} rated ${g.numeric()} stars on ${g.pick(['Yelp', 'Google', g.uni()])}`, ratingCount: g.scalar() }),
])(), (override) => {
  const rating = primaryPlaceStarRating(override);
  assert.ok(rating === null || (Number.isFinite(rating) && rating >= 0 && rating <= 5), `rating=${rating}`);
});

forAll('budgetModel never throws and keeps finite, non-negative, consistent totals', genTrip, (trip) => {
  const model = buildBudgetModel(trip);
  assert.ok(Array.isArray(model.rows) && Array.isArray(model.buckets));
  assert.equal(model.isEmpty, model.rows.length === 0);
  for (const row of model.rows) {
    assert.ok(Number.isFinite(row.amount) && row.amount >= 0, `row amount ${row.amount}`);
    assert.ok(BUDGET_BUCKET_ORDER.includes(row.bucket));
    assert.equal(typeof row.name, 'string');
  }
  assert.ok(Number.isFinite(model.tripPlanned) && model.tripPlanned >= 0);
  assert.ok(near(model.tripPlanned, sum(model.rows.map((r) => r.amount))));
  assert.ok(near(model.tripPlanned, sum(model.buckets.map((b) => b.planned))));
  assert.ok(model.tripTimelinePlanned >= 0 && model.tripTimelinePlanned <= model.tripPlanned + 1e-6);
  for (const bucket of model.buckets) {
    assert.ok(Number.isFinite(bucket.planned) && bucket.planned <= model.tripPlanned + 1e-6);
    assert.ok(bucket.timelinePlanned <= bucket.planned + 1e-6);
    assert.ok(bucket.target === null || Number.isFinite(bucket.target));
  }
  const target = tripBudgetTargetTotal(trip);
  assert.ok(target === null || Number.isFinite(target), `target ${target}`);
  assert.equal(model.tripTarget, target);
  const score = budgetCompletenessScore(trip);
  assert.ok(Number.isInteger(score.pass) && Number.isInteger(score.total));
  assert.ok(score.pass >= 0 && score.pass <= score.total && score.total === score.checks.length);
});

forAll('budgetModel tripPlanned is monotonic when a priced timeline thing is added', (g) => {
  const trip = genTrip(g);
  if (!trip.days.length) trip.days.push({ id: 1, day_number: 1 });
  return { trip, price: g.int(0, 100000), category: g.pick(['restaurant', 'event', 'store']), dayIndex: g.int(0, trip.days.length - 1) };
}, ({ trip, price, category, dayIndex }) => {
  const before = buildBudgetModel(trip).tripPlanned;
  const id = 999001;
  const day = trip.days[dayIndex];
  const next = {
    ...trip,
    places: [...trip.places, { id, name: 'Fuzz thing', category_name: 'Museum' }],
    thingOverrides: { ...trip.thingOverrides, [`place:${id}`]: { price, category, timeline: true } },
    assignments: { ...trip.assignments, [String(day.id)]: [...(trip.assignments[String(day.id)] || []), { place_id: id }] },
  };
  const after = buildBudgetModel(next).tripPlanned;
  assert.ok(after >= before, `before=${before} after=${after}`);
});

forAll('dayTimelineModel clock, duration and travel helpers return null or finite non-negative numbers', (g) => ({
  value: g.pick([g.numeric, g.uni, g.scalar])(),
  from: { lat: g.pick([g.float(-90, 90), g.weirdNumber(), g.scalar()]), lng: g.pick([g.float(-180, 180), g.weirdNumber(), g.scalar()]) },
  to: { lat: g.pick([g.float(-90, 90), g.weirdNumber(), g.scalar()]), lng: g.pick([g.float(-180, 180), g.weirdNumber(), g.scalar()]) },
}), ({ value, from, to }) => {
  const clock = parseClockToMinutes(value);
  assert.ok(clock === null || (Number.isInteger(clock) && clock >= 0), `clock=${clock}`);
  const duration = parseDurationMinutes(value);
  assert.ok(duration === null || (Number.isFinite(duration) && duration >= 0), `duration=${duration}`);
  const travel = estimateTravelMinutes(from, to);
  assert.ok(travel === null || (Number.isFinite(travel) && travel >= 5), `travel=${travel}`);
});

forAll('dayTimelineModel builds well-formed timelines and map markers for malformed trips', genTrip, (trip) => {
  const days = sortedDays(trip);
  assert.equal(days.length, trip.days.length);
  for (const day of days) {
    const entries = buildDayTimeline(trip, day);
    assert.ok(Array.isArray(entries));
    const ids = new Set();
    for (const entry of entries) {
      assert.equal(typeof entry.kind, 'string');
      assert.equal(typeof entry.id, 'string');
      assert.ok(!ids.has(entry.id), `duplicate entry id ${entry.id}`);
      ids.add(entry.id);
      assert.ok(entry.startMin == null || Number.isFinite(entry.startMin), `startMin=${entry.startMin}`);
      assert.ok(entry.durationMin == null || (Number.isFinite(entry.durationMin) && entry.durationMin >= 0), `durationMin=${entry.durationMin}`);
      if (entry.kind === 'travel') assert.ok(Number.isFinite(entry.travelMinutes) && entry.travelMinutes >= 0);
    }
    const markers = mapPlacesForTimeline(trip, entries);
    assert.equal(new Set(markers.map((m) => String(m.id))).size, markers.length);
    for (const marker of markers) assert.ok(Number.isFinite(marker.lat) && Number.isFinite(marker.lng));
  }
});

forAll('dayTimelineModel shiftDayIndex stays inside the day range', (g) => ({ trip: genTrip(g), index: g.int(-20, 20), delta: g.int(-20, 20) }), ({ trip, index, delta }) => {
  const next = shiftDayIndex(trip, index, delta);
  assert.ok(Number.isInteger(next) && next >= 0 && next <= Math.max(0, trip.days.length - 1));
});

forAll('listTabModel prices, tabs, filters and sorts are total and lossless', (g) => ({
  trip: genTrip(g),
  filters: { area: g.maybe(g.uni), type: g.maybe(g.uni) },
  sort: g.pick([undefined, null, {}, { key: 'price', dir: 'desc' }, { key: 'price', dir: 'asc' }, { key: 'name', dir: g.uni() }]),
  raw: g.pick([g.numeric, g.uni, g.weirdNumber])(),
}), ({ trip, filters, sort, raw }) => {
  const price = parsePrice(raw);
  assert.ok(price === null || (Number.isFinite(price) && price >= 0), `price=${price}`);
  const ids = (list) => list.map((p) => String(p.id));
  const seen = LIST_TAB_IDS.flatMap((tab) => ids(placesForCategoryTab(trip, tab)));
  assert.deepEqual([...seen].sort(), ids(trip.places).sort());
  for (const tab of LIST_TAB_IDS) {
    const filtered = filterPlaces(trip.places, trip, tab, filters);
    const all = ids(trip.places);
    let cursor = 0;
    for (const id of ids(filtered)) {
      cursor = all.indexOf(id, cursor);
      assert.ok(cursor >= 0, 'filter result must be an ordered subset');
      cursor += 1;
    }
    assert.deepEqual(ids(sortPlaces(trip.places, trip, sort || undefined)).sort(), [...all].sort());
  }
});

function genConversation(g) {
  const turn = () => g.pick([
    () => ({ role: g.pick(['customer', 'app', 'system', g.uni()]), text: g.uni() }),
    () => ({ speaker: g.pick(['customer', 'app']), body: g.scalar() }),
    () => ({ direction: 'inbound', text: g.numeric() }),
    () => g.scalar(),
  ])();
  return {
    trip: g.pick([
      () => null,
      () => g.scalar(),
      () => ({
        destination: g.maybe(g.uni),
        start_date: g.maybe(() => g.pick(['2026-05-01', '', g.uni(), g.weirdNumber()])),
        end_date: g.maybe(() => g.pick(['2026-05-07', '', g.uni()])),
        metadata: g.maybe(() => ({ goalOverrides: g.pick([null, g.scalar(), { packIds: g.pick([[], [g.uni()], g.uni()]) }]) })),
      }),
    ])(),
    savedItems: g.pick([[], undefined, g.list(0, 4, () => ({ title: g.uni(), day: g.scalar(), time: g.numeric() }))]),
    priorTurns: g.pick([[], undefined, g.list(0, 8, turn)]),
    customerTurn: g.bool(0.85) ? g.uni() : g.scalar(),
    turnNumber: g.bool(0.7) ? g.int(1, 60) : g.scalar(),
    env: g.pick([{}, { VK_CONVERSATION_MANAGER_ENABLED: g.pick(['0', '1', 'false', 'true', g.uni()]) }]),
    now: NOW,
  };
}

const STAGES = new Set(['wrap_up', 'complete', 'refining', 'planning']);
const DONE_STATUSES = new Set(['done', 'deferred', 'not_applicable']);

forAll('evaluateVkAppConversationManager returns a well-formed deterministic snapshot for any customer turn', genConversation, (input) => {
  const result = evaluateVkAppConversationManager(input);
  assert.equal(typeof result.enabled, 'boolean');
  assert.equal(typeof result.guidance, 'string');
  const { snapshot } = result;
  assert.ok(snapshot && typeof snapshot === 'object');
  assert.ok(Number.isInteger(snapshot.turn) && snapshot.turn >= 1);
  assert.ok(STAGES.has(snapshot.stage), `stage=${snapshot.stage}`);
  assert.equal(typeof snapshot.runningSummary, 'string');
  assert.ok(Array.isArray(snapshot.goals) && snapshot.goals.length > 0);
  const goalIds = new Set();
  for (const goal of snapshot.goals) {
    assert.ok(GOAL_STATUSES.includes(goal.status), `goal status ${goal.status}`);
    assert.equal(typeof goal.id, 'string');
    assert.ok(!goalIds.has(goal.id), `duplicate goal ${goal.id}`);
    goalIds.add(goal.id);
  }
  const covered = snapshot.goals.filter((goal) => DONE_STATUSES.has(goal.status)).length;
  assert.equal(snapshot.coveredCount, covered);
  assert.equal(snapshot.totalCount, snapshot.goals.length);
  assert.ok(snapshot.activeGoalId === null || goalIds.has(snapshot.activeGoalId));
  assert.ok(Array.isArray(snapshot.openThreads) && snapshot.openThreads.length <= 12);
  for (const thread of snapshot.openThreads) assert.ok(THREAD_STATUSES.includes(thread.status), `thread status ${thread.status}`);
  assert.doesNotThrow(() => JSON.stringify(snapshot));
  assert.deepEqual(evaluateVkAppConversationManager(input).snapshot, snapshot);
});
