import assert from 'node:assert/strict';
import { gatherVkSearchEvidence, vkSearchBackend } from '../src/vacation/dossier-vk-search.mjs';
import { runVkNeonSearch } from '../src/vacation/vk-neon-search.mjs';
import { buildProviderEnv } from '../src/vacation/provider-env.mjs';

assert.equal(vkSearchBackend({}), 'grok');
assert.equal(vkSearchBackend({ SEARCH_BACKEND: 'grok' }), 'grok');
assert.equal(vkSearchBackend({ SEARCH_BACKEND: 'neon' }), 'neon');
assert.throws(() => vkSearchBackend({ SEARCH_BACKEND: 'unknown' }), /Unsupported SEARCH_BACKEND/);

const prov = buildProviderEnv({ SEARCH_BACKEND: 'neon', AGY_BIN: '/fake/agy', TSV_DISPATCH_ROOT: '/fake/dispatch' });
assert.equal(prov.SEARCH_BACKEND, 'neon');
assert.equal(prov.AGY_BIN, '/fake/agy');
assert.equal(prov.TSV_DISPATCH_ROOT, '/fake/dispatch');

const calls = [];
const pickedModel = 'gemini-vk-test';
const yelpUrl = 'https://www.yelp.com/biz/zabars-new-york';
const ratingLine = 'yelp rating 3.9 from 1448 reviews';
const execImpl = async (bin, args) => {
  calls.push({ bin, args });
  if (bin === 'python3') {
    return { stdout: `router diagnostic\n${JSON.stringify({ model: pickedModel })}\n` };
  }
  return {
    stdout: JSON.stringify({
      model: pickedModel,
      result: JSON.stringify({
        provider: 'vk-search',
        thingName: "Zabar's",
        sources: [{ url: yelpUrl, title: "Zabar's - Yelp", fetchedAt: '2026-11-30T03:20:00Z', text: `Zabar's on Yelp. ${ratingLine}.` }],
        summaryClaims: [ratingLine],
        rating: { primary: 3.9, primarySource: 'yelp', sourceUrl: yelpUrl },
        reviewCount: { yelp: 1448 },
        voicePass: { claimSupportOk: true },
      }),
    }),
  };
};

const place = { id: 602, title: "Zabar's", category: 'restaurant' };
const neonEnv = { SEARCH_BACKEND: 'neon', AGY_BIN: '/fake/agy', TSV_DISPATCH_ROOT: '/fake/dispatch' };
const dossier = await gatherVkSearchEvidence(place, {
  env: neonEnv,
  fetchImpl: async () => { throw new Error('must not call HTTP wake in neon mode'); },
  neonSearchImpl: (req, opts) => runVkNeonSearch(req, { ...opts, execImpl }),
});

assert.equal(calls.length, 2);
assert.equal(calls[0].bin, 'python3');
assert.equal(calls[1].bin, '/fake/agy');
assert.match(calls[0].args[1], /usable_slots=\{"gemini-ubuntu"\}/);
assert.equal(calls[1].args[calls[1].args.indexOf('--model') + 1], pickedModel);
assert.equal(dossier.yelpRating, 3.9);
assert.equal(dossier.yelpReviewCount, 1448);
assert.equal(dossier.attempts[0].status, 'ok');

const identityCalls = [];
const identityExec = async (bin, args) => {
  identityCalls.push({ bin, args });
  if (bin === 'python3') {
    return { stdout: JSON.stringify({ model: pickedModel }) };
  }
  return {
    stdout: JSON.stringify({
      result: JSON.stringify({
        provider: 'vk-search',
        places: [{ name: "Zabar's", address: '2245 Broadway, New York, NY 10024', url: yelpUrl, lat: 40.7848, lng: -73.9794 }],
        sources: [{ url: yelpUrl, fetchedAt: '2026-11-30T03:20:00Z', text: "Zabar's 2245 Broadway" }],
      }),
    }),
  };
};
const idRes = await runVkNeonSearch(place, { env: neonEnv, mode: 'identity', execImpl: identityExec });
assert.equal(idRes.provider, 'vk-search');
assert.equal(idRes.backend, 'neon');
assert.equal(idRes.model, pickedModel);
assert.equal(idRes.places.length, 1);
assert.equal(idRes.places[0].address, '2245 Broadway, New York, NY 10024');
assert.equal(idRes.places[0].lat, 40.7848);
assert.equal(idRes.places[0].lng, -73.9794);
const prompt = identityCalls[1].args[1];
const responseShape = JSON.parse(prompt.slice(prompt.indexOf('\n{') + 1));
assert.equal(responseShape.places[0].lat, null);
assert.equal(responseShape.places[0].lng, null);

const unavailableCalls = [];
await assert.rejects(runVkNeonSearch(place, {
  env: neonEnv,
  execImpl: async (bin) => {
    unavailableCalls.push(bin);
    return { stdout: JSON.stringify({ model: null }) };
  },
}), /lane_router did not select a Gemini model/);
assert.deepEqual(unavailableCalls, ['python3']);

console.log('test_vk_search_backend_switch ok');
