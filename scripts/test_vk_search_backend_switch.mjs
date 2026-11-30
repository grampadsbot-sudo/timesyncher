import assert from 'node:assert/strict';
import { gatherVkSearchEvidence, vkSearchBackend } from '../src/vacation/dossier-vk-search.mjs';
import { runVkNeonSearch } from '../src/vacation/vk-neon-search.mjs';
import { buildProviderEnv } from '../src/vacation/provider-env.mjs';

// 1. Default backend is grok; invalid values throw.
assert.equal(vkSearchBackend({}), 'grok');
assert.equal(vkSearchBackend({ SEARCH_BACKEND: 'grok' }), 'grok');
assert.equal(vkSearchBackend({ SEARCH_BACKEND: 'neon' }), 'neon');
assert.throws(() => vkSearchBackend({ SEARCH_BACKEND: 'unknown' }), /Unsupported SEARCH_BACKEND/);

// 2. provider-env forwards SEARCH_BACKEND without touching AIS vars.
const prov = buildProviderEnv({ SEARCH_BACKEND: 'neon', AGY_BIN: '/fake/agy', TSV_DISPATCH_ROOT: '/fake/dispatch' });
assert.equal(prov.SEARCH_BACKEND, 'neon');
assert.equal(prov.AGY_BIN, '/fake/agy');
assert.equal(prov.TSV_DISPATCH_ROOT, '/fake/dispatch');

// 3. Neon mode runs lane_router + agy CLI and returns exact VK Grok Search dossier shape.
const calls = [];
const yelpUrl = 'https://www.yelp.com/biz/zabars-new-york';
const ratingLine = 'yelp rating 3.9 from 1448 reviews';
const execImpl = async (bin, args) => {
  calls.push({ bin, args });
  if (bin === 'python3') {
    return { stdout: 'DECISION pick=gemini-ubuntu\n{"lane":"gemini-ubuntu","model":"gemini-4-neon-high"}\n' };
  }
  return {
    stdout: JSON.stringify({
      model: 'gemini-4-neon-high',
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
assert.ok(calls[1].args.includes('--model') && calls[1].args.includes('gemini-4-neon-high'));
assert.equal(dossier.yelpRating, 3.9);
assert.equal(dossier.yelpReviewCount, 1448);
assert.equal(dossier.attempts[0].status, 'ok');

// 4. Identity mode returns exact VK Grok Search places shape.
const identityCalls = [];
const identityExec = async (bin, args) => {
  identityCalls.push({ bin, args });
  if (bin === 'python3') {
    return { stdout: '{"lane":"gemini-ubuntu","model":"gemini-4-neon-high"}\n' };
  }
  return {
    stdout: JSON.stringify({
      model: 'gemini-4-neon-high',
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
assert.equal(idRes.model, 'gemini-4-neon-high');
assert.equal(idRes.places.length, 1);
assert.equal(idRes.places[0].address, '2245 Broadway, New York, NY 10024');

console.log('test_vk_search_backend_switch ok');
