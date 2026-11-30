import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  VK_SEARCH_BOT_ID,
  gatherVkSearchEvidence,
  vkSearchWakeHeaders,
  vkSearchWakeTimeoutMs,
} from '../src/vacation/dossier-vk-search.mjs';
import { runDossierFetchTask } from '../src/vacation/dossier-fetch-process.mjs';
import { isNominatimOpenStreetMapUrl } from '../src/vacation/place-search-geocode.mjs';
import { buildProviderEnv } from '../src/vacation/provider-env.mjs';
import {
  proactiveSearchDeadlineMs,
  searchProactiveItinerary,
} from '../src/vacation/trip-state-proactive-research.mjs';
import { queryVkSearchPlaces } from '../src/vacation/vk-search-place-identity.mjs';
import { installNoopNominatimStore } from './fixtures/nominatim-store-test-double.mjs';

installNoopNominatimStore();

const WAKE_URL = 'https://vk-search.test/wake';
const TEST_TOKEN = 'wake-test-tok';
const vercelConfig = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
const maxDurationMs = Number(vercelConfig.functions['api/[...route].mjs'].maxDuration) * 1000;

async function withTimeoutSpy(fn) {
  const original = AbortSignal.timeout;
  const timeouts = [];
  AbortSignal.timeout = (ms) => {
    timeouts.push(ms);
    return original.call(AbortSignal, ms);
  };
  try {
    return await fn(timeouts);
  } finally {
    AbortSignal.timeout = original;
  }
}

assert.equal(vkSearchWakeTimeoutMs({}), 35000);
assert.equal(vkSearchWakeTimeoutMs(undefined), 35000);
assert.equal(vkSearchWakeTimeoutMs({ VK_SEARCH_WAKE_TIMEOUT_MS: '' }), 35000);
assert.equal(vkSearchWakeTimeoutMs({ VK_SEARCH_WAKE_TIMEOUT_MS: '   ' }), 35000);
assert.equal(vkSearchWakeTimeoutMs({ VK_SEARCH_WAKE_TIMEOUT_MS: 'invalid' }), 35000);
assert.equal(vkSearchWakeTimeoutMs({ VK_SEARCH_WAKE_TIMEOUT_MS: '5000' }), 5000);
assert.equal(vkSearchWakeTimeoutMs({ VK_SEARCH_WAKE_TIMEOUT_MS: '28000' }), 28000);
assert.equal(vkSearchWakeTimeoutMs({ VK_SEARCH_WAKE_TIMEOUT_MS: 42000 }), 42000);
assert.equal(vkSearchWakeTimeoutMs({ VK_SEARCH_WAKE_TIMEOUT_MS: '55000' }), 55000);
assert.equal(vkSearchWakeTimeoutMs({ VK_SEARCH_WAKE_TIMEOUT_MS: '1000' }), 5000);
assert.equal(vkSearchWakeTimeoutMs({ VK_SEARCH_WAKE_TIMEOUT_MS: '0' }), 5000);
assert.equal(vkSearchWakeTimeoutMs({ VK_SEARCH_WAKE_TIMEOUT_MS: '-250' }), 5000);
assert.equal(vkSearchWakeTimeoutMs({ VK_SEARCH_WAKE_TIMEOUT_MS: '90000' }), 55000);
assert.ok(vkSearchWakeTimeoutMs({ VK_SEARCH_WAKE_TIMEOUT_MS: '90000' }) < maxDurationMs);

const noAuthHeaders = vkSearchWakeHeaders({});
assert.deepEqual(noAuthHeaders, { 'content-type': 'application/json' });
assert.equal(Object.hasOwn(noAuthHeaders, 'Authorization'), false);
assert.equal(Object.hasOwn(vkSearchWakeHeaders({ VK_SEARCH_WAKE_TOKEN: '   ' }), 'Authorization'), false);
assert.deepEqual(
  vkSearchWakeHeaders({ VK_SEARCH_WAKE_TOKEN: ` ${TEST_TOKEN} ` }, { accept: 'application/json' }),
  {
    'content-type': 'application/json',
    accept: 'application/json',
    Authorization: `Bearer ${TEST_TOKEN}`,
  },
);

assert.equal(proactiveSearchDeadlineMs({}), 45000);
assert.equal(proactiveSearchDeadlineMs({ VK_PROACTIVE_SEARCH_DEADLINE_MS: '' }), 45000);
assert.equal(proactiveSearchDeadlineMs({ VK_PROACTIVE_SEARCH_DEADLINE_MS: 'bad' }), 45000);
assert.equal(proactiveSearchDeadlineMs({ VK_PROACTIVE_SEARCH_DEADLINE_MS: '0' }), 45000);
assert.equal(proactiveSearchDeadlineMs({ VK_PROACTIVE_SEARCH_DEADLINE_MS: '-10' }), 45000);
assert.equal(proactiveSearchDeadlineMs({ VK_PROACTIVE_SEARCH_DEADLINE_MS: '32000' }), 32000);
assert.equal(proactiveSearchDeadlineMs({ VK_PROACTIVE_SEARCH_DEADLINE_MS: '90000' }), 55000);
assert.ok(proactiveSearchDeadlineMs({}) < maxDurationMs);
assert.ok(proactiveSearchDeadlineMs({ VK_PROACTIVE_SEARCH_DEADLINE_MS: '90000' }) < maxDurationMs);

const builtProvider = buildProviderEnv({
  VK_SEARCH_WAKE_URL: ` ${WAKE_URL} `,
  VK_SEARCH_WAKE_TOKEN: ` ${TEST_TOKEN} `,
  VK_SEARCH_WAKE_TIMEOUT_MS: '41000',
  VK_PROACTIVE_SEARCH_DEADLINE_MS: '51000',
});
assert.equal(builtProvider.VK_SEARCH_WAKE_URL, WAKE_URL);
assert.equal(builtProvider.VK_SEARCH_WAKE_TOKEN, TEST_TOKEN);
assert.equal(builtProvider.VK_SEARCH_WAKE_TIMEOUT_MS, '41000');
assert.equal(builtProvider.VK_PROACTIVE_SEARCH_DEADLINE_MS, '51000');
assert.equal(buildProviderEnv({}).VK_SEARCH_WAKE_TOKEN, '');

const samplePlace = {
  externalId: 'harbor-bayview-inn',
  title: 'Bayview Inn',
  category: 'hotel',
  address: '100 Harbor Way, Harbor City, CA 93940',
  lat: 36.6002,
  lng: -121.8947,
  url: 'https://bayviewinn.example.com',
};

await withTimeoutSpy(async (timeouts) => {
  const seen = [];
  const fetchImpl = async (url, init = {}) => {
    seen.push({ url: String(url), init });
    return Response.json({ places: [samplePlace] });
  };
  const out = await queryVkSearchPlaces(
    fetchImpl,
    { VK_SEARCH_WAKE_URL: WAKE_URL },
    { center: { lat: 36.6002, lng: -121.8947 }, locationText: 'Harbor City, CA' },
    [{ q: 'Bayview Inn Harbor City', category: 'hotel' }],
  );
  assert.equal(out.places.length, 1);
  assert.equal(out.places[0].title, 'Bayview Inn');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, WAKE_URL);
  assert.equal(seen[0].init.method, 'POST');
  assert.equal(Object.hasOwn(seen[0].init.headers, 'Authorization'), false);
  assert.equal(seen[0].init.headers.accept, 'application/json');
  assert.equal(JSON.parse(seen[0].init.body).botId, VK_SEARCH_BOT_ID);
  assert.deepEqual(timeouts, [35000]);
});

await withTimeoutSpy(async (timeouts) => {
  const seen = [];
  const fetchImpl = async (url, init = {}) => {
    seen.push({ url: String(url), init });
    return Response.json({ places: [samplePlace] });
  };
  await queryVkSearchPlaces(
    fetchImpl,
    {
      VK_SEARCH_WAKE_URL: WAKE_URL,
      VK_SEARCH_WAKE_TOKEN: TEST_TOKEN,
      VK_SEARCH_WAKE_TIMEOUT_MS: '41000',
    },
    { center: { lat: 36.6002, lng: -121.8947 }, locationText: 'Harbor City, CA' },
    [{ q: 'Bayview Inn Harbor City', category: 'hotel' }],
  );
  await queryVkSearchPlaces(
    fetchImpl,
    {
      VK_SEARCH_WAKE_URL: WAKE_URL,
      VK_SEARCH_WAKE_TIMEOUT_MS: '100',
    },
    { center: { lat: 36.6002, lng: -121.8947 }, locationText: 'Harbor City, CA' },
    [{ q: 'Bayview Inn Harbor City', category: 'hotel' }],
  );
  await queryVkSearchPlaces(
    fetchImpl,
    {
      VK_SEARCH_WAKE_URL: WAKE_URL,
      VK_SEARCH_WAKE_TIMEOUT_MS: '99999',
    },
    { center: { lat: 36.6002, lng: -121.8947 }, locationText: 'Harbor City, CA' },
    [{ q: 'Bayview Inn Harbor City', category: 'hotel' }],
  );
  assert.equal(seen[0].init.headers.Authorization, `Bearer ${TEST_TOKEN}`);
  assert.equal(Object.hasOwn(seen[1].init.headers, 'Authorization'), false);
  assert.deepEqual(timeouts, [41000, 5000, 55000]);
});

const dossierWakePayload = {
  provider: 'vk-search',
  thingName: 'Bayview Inn',
  sources: [{
    url: 'https://www.yelp.com/biz/bayview-inn-harbor-city',
    title: 'Bayview Inn - Yelp',
    fetchedAt: '2026-11-30T12:00:00Z',
    text: 'Bayview Inn yelp rating 4.6 from 240 reviews.',
  }],
  summaryClaims: ['yelp rating 4.6 from 240 reviews'],
  rating: { primary: 4.6, primarySource: 'yelp', sourceUrl: 'https://www.yelp.com/biz/bayview-inn-harbor-city' },
  reviewCount: { yelp: 240 },
  voicePass: { claimSupportOk: true },
};

await withTimeoutSpy(async (timeouts) => {
  const seen = [];
  const fetchImpl = async (url, init = {}) => {
    seen.push({ url: String(url), init });
    return { ok: true, status: 200, json: async () => dossierWakePayload };
  };
  const d1 = await gatherVkSearchEvidence({ id: 'bayview', title: 'Bayview Inn' }, {
    env: { VK_SEARCH_WAKE_URL: WAKE_URL },
    fetchImpl,
  });
  assert.equal(d1.yelpRating, 4.6);
  const d2 = await gatherVkSearchEvidence({ id: 'bayview', title: 'Bayview Inn' }, {
    env: {
      VK_SEARCH_WAKE_URL: WAKE_URL,
      VK_SEARCH_WAKE_TOKEN: TEST_TOKEN,
      VK_SEARCH_WAKE_TIMEOUT_MS: '27500',
    },
    fetchImpl,
  });
  assert.equal(d2.yelpRating, 4.6);
  await gatherVkSearchEvidence({ id: 'bayview', title: 'Bayview Inn' }, {
    env: { VK_SEARCH_WAKE_URL: WAKE_URL, VK_SEARCH_WAKE_TIMEOUT_MS: '100' },
    fetchImpl,
  });
  await gatherVkSearchEvidence({ id: 'bayview', title: 'Bayview Inn' }, {
    env: { VK_SEARCH_WAKE_URL: WAKE_URL, VK_SEARCH_WAKE_TIMEOUT_MS: '120000' },
    fetchImpl,
  });
  assert.equal(Object.hasOwn(seen[0].init.headers, 'Authorization'), false);
  assert.equal(seen[1].init.headers.Authorization, `Bearer ${TEST_TOKEN}`);
  assert.deepEqual(timeouts, [35000, 27500, 5000, 55000]);
});

const tempDir = mkdtempSync(join(tmpdir(), 'vk-wake-ipc-'));
try {
  const workerFile = join(tempDir, 'env-echo-worker.mjs');
  writeFileSync(workerFile, [
    "process.once('message', ({ options }) => {",
    "  process.send({ type: 'result', dossier: { pages: [], attempts: [{ kind: 'env_probe', env: options.env }] } }, () => process.exit(0));",
    '});',
    '',
  ].join('\n'));
  const probed = await runDossierFetchTask('gather', { title: 'Bayview Inn' }, {
    env: {
      VK_SEARCH_WAKE_URL: WAKE_URL,
      VK_SEARCH_WAKE_TOKEN: TEST_TOKEN,
      VK_SEARCH_WAKE_TIMEOUT_MS: '39000',
    },
    deadline: Date.now() + 5000,
  }, { workerUrl: pathToFileURL(workerFile), timeoutMs: 5000 });
  const forwarded = probed.attempts[0]?.env || {};
  assert.equal(forwarded.VK_SEARCH_WAKE_URL, WAKE_URL);
  assert.equal(forwarded.VK_SEARCH_WAKE_TOKEN, TEST_TOKEN);
  assert.equal(forwarded.VK_SEARCH_WAKE_TIMEOUT_MS, '39000');
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}

await withTimeoutSpy(async (timeouts) => {
  const wakeHeaders = [];
  const fetchImpl = async (url, init = {}) => {
    const href = String(url);
    if (isNominatimOpenStreetMapUrl(href)) {
      return Response.json([{
        lat: '36.6002',
        lon: '-121.8947',
        display_name: 'Harbor City, California, United States',
        address: { city: 'Harbor City', state: 'California', country_code: 'us' },
      }]);
    }
    if (href === WAKE_URL) {
      wakeHeaders.push(init.headers);
      return Response.json({ places: [samplePlace] });
    }
    throw new Error(`Unexpected URL: ${href}`);
  };

  const defaultRun = await searchProactiveItinerary({
    destination: 'Harbor City',
    start: '2028-05-05',
    end: '2028-05-08',
    criteria: ['waterfront'],
    targets: { hotel: ['lodging'] },
    turn: 1,
    key: 'harbor-default',
    env: { VK_SEARCH_WAKE_URL: WAKE_URL },
    fetchImpl,
  });
  assert.equal(defaultRun.research.state, 'complete');
  assert.equal(Object.values(defaultRun.candidates).length, 1);
  assert.equal(Object.hasOwn(wakeHeaders[0], 'Authorization'), false);
  assert.equal(timeouts[0], 45000);
  assert.equal(timeouts.at(-1), 35000);

  timeouts.length = 0;
  const customRun = await searchProactiveItinerary({
    destination: 'Harbor City',
    start: '2028-05-05',
    end: '2028-05-08',
    criteria: ['waterfront'],
    targets: { hotel: ['lodging'] },
    turn: 1,
    key: 'harbor-custom',
    env: {
      VK_SEARCH_WAKE_URL: WAKE_URL,
      VK_SEARCH_WAKE_TOKEN: TEST_TOKEN,
      VK_SEARCH_WAKE_TIMEOUT_MS: '29000',
      VK_PROACTIVE_SEARCH_DEADLINE_MS: '51000',
    },
    fetchImpl,
  });
  assert.equal(customRun.research.state, 'complete');
  assert.equal(wakeHeaders[1].Authorization, `Bearer ${TEST_TOKEN}`);
  assert.equal(timeouts[0], 51000);
  assert.equal(timeouts.at(-1), 29000);
});

console.log(JSON.stringify({ ok: true, checked: 'vk-search-wake-timeout-bearer' }));
