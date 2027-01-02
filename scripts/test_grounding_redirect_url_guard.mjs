import assert from 'node:assert/strict';
import * as srcGroundingUrl from '../src/vacation/grounding-url.mjs';
import * as sharedGroundingUrl from '../lib/shared/grounding-url.js';
import * as vendoredGroundingUrl from '../lib/grounding-url.js';
import {
  isGroundingRedirectUrl,
  containsGroundingRedirect,
  publicSourceUrl,
  stripGroundingRedirectLinks,
  sanitizeAdminSources,
} from '../lib/shared/grounding-url.js';
import { lookupResolvedGroundingUrl, resolveGroundingRedirectUrl, resolveDossierGroundingRedirects } from '../src/vacation/grounding-redirect.mjs';
import { assertGroundingModuleParity, assertSharedSearchRedirectLookup } from './lib/grounding-parity-assertions.mjs';
import { normalizeVkNeonPayload, runVkNeonSearch } from '../src/vacation/vk-neon-search.mjs';
import {
  gatherVkSearchEvidence,
  isThinVkSearchResult,
  vkSearchClaimSupportOk,
  vkSearchResultToDossier,
} from '../src/vacation/dossier-vk-search.mjs';
import { dossierPagesVerified } from '../src/vacation/dossier-page-integrity.mjs';
import { renderSharedTripReportPdf, placeNamesForReport } from '../src/vacation/shared-trip-report-pdf.mjs';
import { extractMinimalPdfText, renderMinimalTextPdf } from '../src/vacation/minimal-text-pdf.mjs';
import { applyProductKeepsakeOverrides } from '../src/vacation/keepsake-product-overrides.mjs';
import { allowedQrPayload } from '../src/vacation/pdf-qr-svg-handler.mjs';
import { resolveVkSearchPlaceIdentity } from '../src/vacation/vk-search-place-identity.mjs';

const REDIRECT_A = 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/AUZIYQ_alpha_123';
const REDIRECT_B = 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/AUZIYQ_beta_456';
const REDIRECT_HOP = 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/AUZIYQ_hop_789';
const REDIRECT_DEAD = 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/AUZIYQ_dead_000';
const REDIRECT_PAREN = 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc(1)def';
const PUBLIC_A = 'https://harborbistro.example.com/menu';
const PUBLIC_B = 'https://coastalguide.example.org/reviews/harbor-bistro';
const PUBLIC_PAREN = 'https://en.wikipedia.org/wiki/Monterey_(California)';
const FETCHED_AT = '2026-06-15T12:00:00Z';

function makeResponse(status, location = null, onCancel = null) {
  const headers = new Headers();
  if (location !== null) headers.set('location', location);
  return {
    status,
    ok: status >= 200 && status < 300,
    headers,
    body: { async cancel() { if (onCancel) onCancel(); } },
  };
}

assert.equal(isGroundingRedirectUrl(REDIRECT_A), true);
assert.equal(isGroundingRedirectUrl('HTTPS://VERTEXAISEARCH.CLOUD.GOOGLE.COM/grounding-api-redirect/XYZ'), true);
assert.equal(isGroundingRedirectUrl('https://vertexaisearch.cloud.google.com/other-path'), false);
assert.equal(isGroundingRedirectUrl(PUBLIC_A), false);
assert.equal(isGroundingRedirectUrl(''), false);
assert.equal(isGroundingRedirectUrl(null), false);

assert.equal(containsGroundingRedirect(`See ${REDIRECT_A} for menu`), true);
assert.equal(containsGroundingRedirect(`See ${PUBLIC_A} for menu`), false);

assert.equal(publicSourceUrl(PUBLIC_A), PUBLIC_A);
assert.equal(publicSourceUrl('http://example.com/page'), 'http://example.com/page');
assert.equal(publicSourceUrl(REDIRECT_A), '');
assert.equal(publicSourceUrl('https://user:pass@example.com/private'), '');
assert.equal(publicSourceUrl('javascript:alert(1)'), '');
assert.equal(publicSourceUrl('file:///etc/passwd'), '');

assert.equal(
  stripGroundingRedirectLinks(`Menu details from [Harbor Bistro](${REDIRECT_A}) look current.`),
  'Menu details from Harbor Bistro look current.',
);
assert.equal(
  stripGroundingRedirectLinks('Nested link [Guide](https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc(1)def) works.'),
  'Nested link Guide works.',
);
assert.equal(
  stripGroundingRedirectLinks(`Raw link (${REDIRECT_A}) should vanish cleanly.`),
  'Raw link should vanish cleanly.',
);
assert.equal(stripGroundingRedirectLinks(`Check ${REDIRECT_A}. Still readable.`), 'Check. Still readable.');
assert.equal(stripGroundingRedirectLinks(`Open daily 8 AM to 10 PM. Source: ${REDIRECT_A}`), 'Open daily 8 AM to 10 PM.');
assert.equal(
  stripGroundingRedirectLinks(`Public link [Harbor Bistro](${PUBLIC_A}) stays intact.`),
  `Public link [Harbor Bistro](${PUBLIC_A}) stays intact.`,
);

assert.deepEqual(
  sanitizeAdminSources([
    { title: 'Harbor Bistro', url: PUBLIC_A, fetchedAt: FETCHED_AT },
    { title: `Harbor Guide (${REDIRECT_B})`, url: REDIRECT_B, origin: 'primer' },
    { title: '', url: REDIRECT_DEAD },
    { title: 'Bad Scheme', url: 'javascript:alert(1)' },
  ]),
  [
    { title: 'Harbor Bistro', url: PUBLIC_A, date: '2026-06-15' },
    { title: 'Harbor Guide', url: null, date: '', origin: 'primer' },
    { title: 'Bad Scheme', url: null, date: '' },
  ],
);

{
  let called = 0;
  const untouched = await resolveGroundingRedirectUrl(PUBLIC_A, {
    fetchImpl: async () => { called += 1; return makeResponse(200); },
  });
  assert.equal(untouched, null);
  assert.equal(called, 0);
}

{
  let canceled = 0;
  const calls = [];
  const resolved = await resolveGroundingRedirectUrl(REDIRECT_A, {
    fetchImpl: async (url, opts) => {
      calls.push({ url, method: opts.method, redirect: opts.redirect });
      return makeResponse(302, PUBLIC_A, () => { canceled += 1; });
    },
  });
  assert.equal(resolved, PUBLIC_A);
  assert.equal(canceled, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'HEAD');
  assert.equal(calls[0].redirect, 'manual');
}

{
  const visited = [];
  const resolved = await resolveGroundingRedirectUrl(REDIRECT_A, {
    fetchImpl: async (url, opts) => {
      visited.push(`${opts.method} ${url}`);
      if (url === REDIRECT_A) return makeResponse(302, REDIRECT_HOP);
      if (url === REDIRECT_HOP) return makeResponse(301, PUBLIC_B);
      throw new Error(`must not fetch final public target: ${url}`);
    },
  });
  assert.equal(resolved, PUBLIC_B);
  assert.deepEqual(visited, [`HEAD ${REDIRECT_A}`, `HEAD ${REDIRECT_HOP}`]);
}

{
  const methods = [];
  const resolved = await resolveGroundingRedirectUrl(REDIRECT_A, {
    fetchImpl: async (_url, opts) => {
      methods.push(opts.method);
      return opts.method === 'HEAD' ? makeResponse(405) : makeResponse(302, PUBLIC_A);
    },
  });
  assert.equal(resolved, PUBLIC_A);
  assert.deepEqual(methods, ['HEAD', 'GET']);
}

{
  let hops = 0;
  const loopResult = await resolveGroundingRedirectUrl(REDIRECT_A, {
    maxHops: 3,
    fetchImpl: async () => { hops += 1; return makeResponse(302, `${REDIRECT_HOP}_${hops}`); },
  });
  assert.equal(loopResult, null);
  assert.equal(hops, 3);
}

{
  assert.equal(
    await resolveGroundingRedirectUrl(REDIRECT_DEAD, { fetchImpl: async () => { throw new Error('network_down'); } }),
    null,
  );
  assert.equal(
    await resolveGroundingRedirectUrl(REDIRECT_DEAD, { fetchImpl: async () => makeResponse(404) }),
    null,
  );
}

const ssrfTargets = [
  'http://127.0.0.1/admin',
  'http://localhost:8080/internal',
  'http://api.localhost/v1',
  'http://metadata.internal/latest',
  'http://printer.local/status',
  'http://169.254.169.254/latest/meta-data/',
  'http://10.0.0.1/secret',
  'http://172.16.0.5/private',
  'http://172.31.255.254/private',
  'http://192.168.1.1/router',
  'http://100.64.0.1/cgnat',
  'http://0.0.0.0/',
  'http://224.0.0.1/multicast',
  'http://2130706433/decimal-loopback',
  'http://[::1]/loopback',
  'http://[fc00::1]/ula',
  'http://[fd12:3456::1]/ula',
  'http://[fe80::1]/link-local',
  'http://[::ffff:127.0.0.1]/v4-mapped-loopback',
  'http://[::ffff:169.254.169.254]/v4-mapped-imds',
  'http://[::ffff:7f00:1]/v4-mapped-hex',
  'file:///etc/passwd',
  'javascript:alert(1)',
  'https://user:pass@example.com/private',
];
for (const unsafeLocation of ssrfTargets) {
  let fetches = 0;
  const result = await resolveGroundingRedirectUrl(REDIRECT_A, {
    fetchImpl: async () => { fetches += 1; return makeResponse(302, unsafeLocation); },
  });
  assert.equal(result, null, `SSRF target must be rejected: ${unsafeLocation}`);
  assert.equal(fetches, 1, `SSRF target must never be fetched: ${unsafeLocation}`);
}

{
  let zeroFetches = 0;
  const emptyMap = await resolveDossierGroundingRedirects(
    { sources: [{ title: 'Harbor Bistro', url: PUBLIC_A }] },
    { fetchImpl: async () => { zeroFetches += 1; return makeResponse(200); } },
  );
  assert.equal(emptyMap.size, 0);
  assert.equal(zeroFetches, 0);

  const requested = [];
  const resolvedMap = await resolveDossierGroundingRedirects({
    sources: [{ title: 'Harbor Bistro', url: REDIRECT_A }, { title: 'Dead Redirect', url: REDIRECT_DEAD }],
    summaryClaims: [{ claim: 'Fresh oysters daily', sourceUrl: REDIRECT_A }],
    hoursSourceUrl: REDIRECT_A,
    rating: { sourceUrl: REDIRECT_B, ratingEvidence: { sourceUrl: REDIRECT_DEAD } },
    review1SourceUrl: REDIRECT_B,
  }, {
    fetchImpl: async (url) => {
      requested.push(url);
      if (url === REDIRECT_A) return makeResponse(302, PUBLIC_A);
      if (url === REDIRECT_B) return makeResponse(302, PUBLIC_B);
      return makeResponse(404);
    },
  });
  assert.equal(requested.length, 3);
  assert.equal(resolvedMap.get(REDIRECT_A), PUBLIC_A);
  assert.equal(resolvedMap.get(REDIRECT_B), PUBLIC_B);
  assert.equal(resolvedMap.get(REDIRECT_DEAD), null);
}

{
  const rawPayload = {
    provider: 'vk-search',
    thingName: 'Harbor Bistro',
    sources: [
      {
        title: `Harbor Bistro Menu (${REDIRECT_A})`,
        url: REDIRECT_A,
        fetchedAt: FETCHED_AT,
        text: `Harbor Bistro serves grilled sea bass daily 5 PM - 10 PM. See [menu](${REDIRECT_A}).`,
        snippet: 'Grilled sea bass daily 5 PM - 10 PM.',
      },
      { title: 'Coastal Dining Note', url: REDIRECT_DEAD, fetchedAt: FETCHED_AT, text: 'Local dining spotlight.' },
    ],
    summaryClaims: [
      { claim: 'Serves grilled sea bass daily', sourceUrl: REDIRECT_A, supported: true },
      { claim: 'Waterfront seating spotlight', sourceUrl: REDIRECT_DEAD, supported: true },
    ],
    hoursHint: `5 PM - 10 PM (${REDIRECT_A})`,
    hoursSourceUrl: REDIRECT_A,
    priceHint: '$32',
    priceSourceUrl: REDIRECT_DEAD,
    fields: {
      summary: {
        value: `Waterfront dining [source](${REDIRECT_DEAD}).`,
        sourceUrl: REDIRECT_A,
        claims: [
          { text: 'Harbor Bistro serves grilled sea bass daily', sourceUrl: REDIRECT_A, supported: true },
          { text: 'Waterfront seating spotlight', sourceUrl: REDIRECT_DEAD, supported: true },
        ],
      },
    },
    rating: {
      primary: 4.7,
      primarySource: 'google',
      sourceUrl: REDIRECT_A,
      ratingEvidence: { site: 'google', average: 4.7, count: 140, scale: 5, quote: '4.7 on Google (140)', sourceUrl: REDIRECT_DEAD },
    },
    review1: `Patrons praise the sea bass [link](${REDIRECT_DEAD}).`,
    review1SourceUrl: REDIRECT_DEAD,
    review1Claims: [{ text: 'Harbor Bistro serves grilled sea bass', sourceUrl: REDIRECT_A }],
    voicePass: { claimSupportOk: true },
  };
  const normalized = normalizeVkNeonPayload(rawPayload, { resolvedUrls: new Map([[REDIRECT_A, PUBLIC_A]]) });
  assert.equal(containsGroundingRedirect(JSON.stringify(normalized)), false);
  assert.equal(normalized.sources[0].url, PUBLIC_A);
  assert.equal(normalized.sources[0].title, 'Harbor Bistro Menu');
  assert.equal(normalized.sources[1].url, null);
  assert.equal(normalized.sources[1].title, 'Coastal Dining Note');
  assert.equal(normalized.summaryClaims[0].sourceUrl, PUBLIC_A);
  assert.equal('sourceUrl' in normalized.summaryClaims[1], false);
  assert.equal(normalized.summaryClaims[1].sourceTitle, 'Coastal Dining Note');
  assert.equal(normalized.hoursSourceUrl, PUBLIC_A);
  assert.equal('priceSourceUrl' in normalized, false);
  assert.equal(normalized.rating.sourceUrl, PUBLIC_A);
  assert.equal('sourceUrl' in normalized.rating.ratingEvidence, false);
  assert.equal(normalized.fields.summary.claims[0].sourceUrl, PUBLIC_A);
  assert.equal('sourceUrl' in normalized.fields.summary.claims[1], false);
  assert.equal(normalized.fields.summary.claims[1].sourceTitle, 'Coastal Dining Note');
  assert.equal('review1SourceUrl' in normalized, false);
  assert.equal(normalized.review1Claims[0].sourceUrl, PUBLIC_A);
}

{
  const identityResult = await runVkNeonSearch(
    { title: 'Harbor Bistro', area: 'Monterey, CA', category: 'restaurant' },
    {
      env: { SEARCH_BACKEND: 'neon', AGY_BIN: '/fake/agy', TSV_DISPATCH_ROOT: '/fake/dispatch' },
      mode: 'identity',
      fetchImpl: async (url) => (url === REDIRECT_A ? makeResponse(302, PUBLIC_A) : makeResponse(502)),
      execImpl: async (bin) => {
        if (bin === 'python3') return { stdout: JSON.stringify({ model: 'gemini-vk-test' }) };
        return {
          stdout: JSON.stringify({
            model: 'gemini-vk-test',
            result: JSON.stringify({
              provider: 'vk-search',
              places: [{
                title: 'Harbor Bistro',
                address: '100 Cannery Row, Monterey, CA 93940',
                url: REDIRECT_A,
                summary: `Fresh catch [Harbor Bistro](${REDIRECT_A}).`,
                sources: [
                  { title: 'Harbor Bistro Official', url: REDIRECT_A },
                  { title: 'Dead Local Guide', url: REDIRECT_DEAD },
                ],
              }],
              sources: [
                { title: 'Harbor Bistro Official', url: REDIRECT_A },
                { title: 'Dead Local Guide', url: REDIRECT_DEAD },
              ],
            }),
          }),
        };
      },
    },
  );
  assert.equal(containsGroundingRedirect(JSON.stringify(identityResult)), false);
  assert.equal(identityResult.places[0].url, PUBLIC_A);
  assert.equal(identityResult.places[0].summary, 'Fresh catch Harbor Bistro.');
  assert.equal(identityResult.sources[0].url, PUBLIC_A);
  assert.equal(identityResult.sources[1].url, null);
  assert.equal(identityResult.sources[1].title, 'Dead Local Guide');
}

{
  const dossier = await gatherVkSearchEvidence(
    { title: 'Harbor Bistro', area: 'Monterey, CA', category: 'restaurant' },
    {
      vkSearchImpl: async () => ({
        provider: 'vk-search',
        thingName: 'Harbor Bistro',
        sources: [
          { title: 'Harbor Bistro Menu', url: REDIRECT_A, fetchedAt: FETCHED_AT, text: 'Harbor Bistro serves grilled sea bass daily 5 PM - 10 PM.' },
          { title: 'Unreachable Spotlight', url: REDIRECT_DEAD, fetchedAt: FETCHED_AT, text: 'Waterfront seating note.' },
        ],
        summaryClaims: [{ claim: 'Harbor Bistro serves grilled sea bass daily', sourceUrl: REDIRECT_A, supported: true }],
        hoursHint: '5 PM - 10 PM',
        hoursSourceUrl: REDIRECT_A,
        voicePass: { claimSupportOk: true },
      }),
      fetchImpl: async (url) => (url === REDIRECT_A ? makeResponse(302, PUBLIC_A) : makeResponse(404)),
    },
  );
  assert.equal(containsGroundingRedirect(JSON.stringify(dossier)), false);
  assert.equal(dossier.pages.length, 1);
  assert.equal(dossier.pages[0].url, PUBLIC_A);
  assert.equal(dossierPagesVerified(dossier), true);
  assert.deepEqual(dossier.titleOnlySources, [{ title: 'Unreachable Spotlight', url: null, fetchedAt: FETCHED_AT }]);
  assert.equal(dossier.fields.hours?.value, '5 PM - 10 PM');
  assert.equal(dossier.fields.hours?.claims[0].sourceUrl, PUBLIC_A);
}

{
  const redirectOnlyResult = {
    provider: 'vk-search',
    thingName: 'Harbor Bistro',
    sources: [{ title: 'Dead Redirect Source', url: REDIRECT_DEAD, fetchedAt: FETCHED_AT, text: 'Some copy' }],
    summaryClaims: [{ claim: 'Some copy', sourceUrl: REDIRECT_DEAD, supported: true }],
    voicePass: { claimSupportOk: true },
  };
  assert.equal(vkSearchClaimSupportOk(redirectOnlyResult), false);
  assert.equal(isThinVkSearchResult({ sources: [{ title: 'Only Redirect', url: REDIRECT_DEAD }] }), true);
  const deadDossier = vkSearchResultToDossier(redirectOnlyResult, { title: 'Harbor Bistro' });
  assert.equal(containsGroundingRedirect(JSON.stringify(deadDossier)), false);
  assert.equal(deadDossier.pages.length, 0);
  assert.deepEqual(deadDossier.titleOnlySources, [{ title: 'Dead Redirect Source', url: null, fetchedAt: FETCHED_AT }]);
}

{
  const shared = {
    trip: { title: `Monterey Weekend (${REDIRECT_A})`, start_date: '2026-07-10', end_date: '2026-07-12' },
    days: [{ id: 1, day_number: 1 }],
    places: [
      {
        id: 11,
        name: 'Harbor Bistro',
        category_name: 'Restaurant',
        address: '100 Cannery Row, Monterey, CA',
        website: REDIRECT_DEAD,
        url: REDIRECT_DEAD,
        summary: `Known for sea bass [Harbor Bistro](${REDIRECT_DEAD}).`,
      },
      {
        id: 12,
        name: 'Bayfront Cafe',
        category_name: 'Restaurant',
        address: '200 Cannery Row, Monterey, CA',
        website: REDIRECT_A,
        url: PUBLIC_B,
        summary: `Morning pastries ${REDIRECT_A}.`,
      },
    ],
    thingOverrides: {
      'place:11': { dayIds: [1], website: REDIRECT_DEAD, url: REDIRECT_DEAD, summary: `Known for sea bass [Harbor Bistro](${REDIRECT_DEAD}).` },
      'place:12': { dayIds: [1], website: REDIRECT_A, url: PUBLIC_B },
    },
    assignments: {
      1: [
        { place_id: 11, start_time: '18:00', place: { id: 11, name: 'Harbor Bistro', website: REDIRECT_DEAD } },
        { place_id: 12, start_time: '09:00', place: { id: 12, name: 'Bayfront Cafe', website: REDIRECT_A, url: PUBLIC_B } },
      ],
    },
  };
  const prepared = applyProductKeepsakeOverrides(shared);
  assert.equal(prepared.thingOverrides['place:11'].website, undefined);
  assert.equal(prepared.thingOverrides['place:11'].url, undefined);
  assert.equal(prepared.thingOverrides['place:11'].summary, 'Known for sea bass Harbor Bistro.');
  assert.equal(prepared.thingOverrides['place:12'].website, PUBLIC_B);

  const listText = extractMinimalPdfText(renderSharedTripReportPdf(shared, { report: 'restaurants' }));
  assert.equal(containsGroundingRedirect(listText), false);
  assert.match(listText, /Harbor Bistro/);
  assert.doesNotMatch(listText, /Harbor Bistro[\s\S]*?Website:\s*https:\/\/vertexaisearch/);
  assert.match(listText, new RegExp(`Website: ${PUBLIC_B.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));

  const dailyText = extractMinimalPdfText(renderSharedTripReportPdf(shared, { report: 'daily', dayNumber: 1 }));
  assert.equal(containsGroundingRedirect(dailyText), false);
  assert.deepEqual(placeNamesForReport(shared, { report: 'daily', dayNumber: 1 }), ['Harbor Bistro', 'Bayfront Cafe']);

  const rawPdfText = extractMinimalPdfText(renderMinimalTextPdf({
    title: `Trip Notes ${REDIRECT_A}`,
    lines: [`Read [Guide](${REDIRECT_B}) or visit ${PUBLIC_A}`],
  }));
  assert.equal(containsGroundingRedirect(rawPdfText), false);
  assert.match(rawPdfText, /Read Guide or visit/);
  assert.match(rawPdfText, new RegExp(PUBLIC_A.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
}

assert.equal(allowedQrPayload(PUBLIC_A), true);
assert.equal(allowedQrPayload(REDIRECT_A), false);

{
  const rejected = await resolveVkSearchPlaceIdentity(
    {
      title: 'Harbor Bistro',
      address: '100 Cannery Row, Monterey, CA 93940',
      lat: 36.616,
      lng: -121.898,
      url: REDIRECT_DEAD,
      sources: [{ title: 'Dead Redirect', url: REDIRECT_DEAD }],
    },
    { place: { title: 'Harbor Bistro', area: 'Monterey, CA', category: 'restaurant' }, category: 'restaurant' },
  );
  assert.equal(rejected.ok, false);
  assert.equal(rejected.reason, 'no_evidence_url');
}

const parityUrls = {
  redirectA: REDIRECT_A, redirectB: REDIRECT_B, redirectDead: REDIRECT_DEAD, redirectParen: REDIRECT_PAREN,
  redirectUpper: 'HTTPS://VERTEXAISEARCH.CLOUD.GOOGLE.COM/grounding-api-redirect/XYZ',
  redirectSchemeless: 'vertexaisearch.cloud.google.com/grounding-api-redirect/AUZIYQ_bare_123',
  redirectOtherPath: 'https://vertexaisearch.cloud.google.com/other-path',
  redirectHostOnly: 'vertexaisearch.cloud.google.com', redirectPathOnly: '/grounding-api-redirect/',
  redirectAUpperTrailingSlash: 'HTTPS://VERTEXAISEARCH.CLOUD.GOOGLE.COM/grounding-api-redirect/AUZIYQ_alpha_123/',
  publicA: PUBLIC_A, publicB: PUBLIC_B, publicParen: PUBLIC_PAREN, fetchedAt: FETCHED_AT,
};
assertGroundingModuleParity({ srcMod: srcGroundingUrl, sharedMod: sharedGroundingUrl, vendoredMod: vendoredGroundingUrl, urls: parityUrls });
assertSharedSearchRedirectLookup({ lookupResolvedGroundingUrl, vkSearchResultToDossier, vkSearchClaimSupportOk, normalizeVkNeonPayload, containsGroundingRedirect, urls: parityUrls });

console.log('grounding_redirect_url_guard: PASS');
