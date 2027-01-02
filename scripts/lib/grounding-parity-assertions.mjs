import assert from 'node:assert/strict';

const EXPECTED_EXPORTS = [
  'containsGroundingRedirect',
  'isGroundingRedirectUrl',
  'publicSourceUrl',
  'sanitizeAdminSources',
  'stripGroundingRedirectLinks',
];

export function assertGroundingModuleParity({ srcMod, sharedMod, vendoredMod, urls }) {
  assert.deepEqual(Object.keys(srcMod).sort(), EXPECTED_EXPORTS);
  assert.deepEqual(Object.keys(sharedMod).sort(), EXPECTED_EXPORTS);
  assert.deepEqual(Object.keys(vendoredMod).sort(), EXPECTED_EXPORTS);
  for (const name of EXPECTED_EXPORTS) {
    assert.equal(sharedMod[name], srcMod[name], `lib/shared/grounding-url.js must re-export ${name}`);
  }

  const {
    redirectA,
    redirectB,
    redirectDead,
    redirectUpper,
    redirectSchemeless,
    redirectOtherPath,
    redirectHostOnly,
    redirectPathOnly,
    redirectParen,
    publicA,
    publicB,
    publicParen,
    fetchedAt,
  } = urls;

  const requiredParityCases = [
    { name: 'isGroundingRedirectUrl plain redirect', fn: 'isGroundingRedirectUrl', input: redirectA, expected: true },
    { name: 'isGroundingRedirectUrl uppercase redirect', fn: 'isGroundingRedirectUrl', input: redirectUpper, expected: true },
    { name: 'isGroundingRedirectUrl schemeless redirect', fn: 'isGroundingRedirectUrl', input: redirectSchemeless, expected: true },
    { name: 'isGroundingRedirectUrl parenthesized redirect', fn: 'isGroundingRedirectUrl', input: redirectParen, expected: true },
    { name: 'isGroundingRedirectUrl other path on host', fn: 'isGroundingRedirectUrl', input: redirectOtherPath, expected: false },
    { name: 'isGroundingRedirectUrl public URL', fn: 'isGroundingRedirectUrl', input: publicA, expected: false },
    { name: 'isGroundingRedirectUrl javascript URL', fn: 'isGroundingRedirectUrl', input: 'javascript:alert(1)', expected: false },
    { name: 'isGroundingRedirectUrl file URL', fn: 'isGroundingRedirectUrl', input: 'file:///etc/passwd', expected: false },
    { name: 'isGroundingRedirectUrl mailto URL', fn: 'isGroundingRedirectUrl', input: 'mailto:test@example.com', expected: false },
    { name: 'isGroundingRedirectUrl empty', fn: 'isGroundingRedirectUrl', input: '', expected: false },
    { name: 'isGroundingRedirectUrl null', fn: 'isGroundingRedirectUrl', input: null, expected: false },

    { name: 'containsGroundingRedirect full URL', fn: 'containsGroundingRedirect', input: `See ${redirectA} now`, expected: true },
    { name: 'containsGroundingRedirect host only', fn: 'containsGroundingRedirect', input: `Host ${redirectHostOnly}`, expected: true },
    { name: 'containsGroundingRedirect path only', fn: 'containsGroundingRedirect', input: `Path ${redirectPathOnly}`, expected: true },
    { name: 'containsGroundingRedirect public URL', fn: 'containsGroundingRedirect', input: `See ${publicA} now`, expected: false },
    { name: 'containsGroundingRedirect null', fn: 'containsGroundingRedirect', input: null, expected: false },

    { name: 'publicSourceUrl https', fn: 'publicSourceUrl', input: publicA, expected: publicA },
    { name: 'publicSourceUrl http', fn: 'publicSourceUrl', input: 'http://example.com/page', expected: 'http://example.com/page' },
    { name: 'publicSourceUrl trimmed', fn: 'publicSourceUrl', input: `  ${publicA}  `, expected: publicA },
    { name: 'publicSourceUrl parenthesized public URL', fn: 'publicSourceUrl', input: publicParen, expected: publicParen },
    { name: 'publicSourceUrl redirect rejected', fn: 'publicSourceUrl', input: redirectA, expected: '' },
    { name: 'publicSourceUrl parenthesized redirect rejected', fn: 'publicSourceUrl', input: redirectParen, expected: '' },
    { name: 'publicSourceUrl other path on grounding host rejected', fn: 'publicSourceUrl', input: redirectOtherPath, expected: '' },
    { name: 'publicSourceUrl credentials user:pass rejected', fn: 'publicSourceUrl', input: 'https://user:pass@example.com/private', expected: '' },
    { name: 'publicSourceUrl credentials user-only rejected', fn: 'publicSourceUrl', input: 'https://user@example.com/private', expected: '' },
    { name: 'publicSourceUrl credentials pass-only rejected', fn: 'publicSourceUrl', input: 'http://:pass@example.com/private', expected: '' },
    { name: 'publicSourceUrl javascript rejected', fn: 'publicSourceUrl', input: 'javascript:alert(1)', expected: '' },
    { name: 'publicSourceUrl file rejected', fn: 'publicSourceUrl', input: 'file:///etc/passwd', expected: '' },
    { name: 'publicSourceUrl ftp rejected', fn: 'publicSourceUrl', input: 'ftp://example.com/archive.zip', expected: '' },
    { name: 'publicSourceUrl data rejected', fn: 'publicSourceUrl', input: 'data:text/plain,hello', expected: '' },
    { name: 'publicSourceUrl malformed rejected', fn: 'publicSourceUrl', input: 'not a url', expected: '' },

    {
      name: 'stripGroundingRedirectLinks plain Markdown redirect link',
      fn: 'stripGroundingRedirectLinks',
      input: `Menu details from [Harbor Bistro](${redirectA}) look current.`,
      expected: 'Menu details from Harbor Bistro look current.',
    },
    {
      name: 'stripGroundingRedirectLinks redirect link with redirect label',
      fn: 'stripGroundingRedirectLinks',
      input: `Menu [${redirectA}](${redirectA}) confirmed.`,
      expected: 'Menu confirmed.',
    },
    {
      name: 'stripGroundingRedirectLinks preserves plain public Markdown link',
      fn: 'stripGroundingRedirectLinks',
      input: `Public link [Harbor Bistro](${publicA}) stays intact.`,
      expected: `Public link [Harbor Bistro](${publicA}) stays intact.`,
    },
    {
      name: 'stripGroundingRedirectLinks preserves parenthesized public Markdown link alongside redirect',
      fn: 'stripGroundingRedirectLinks',
      input: `See [Monterey](${publicParen}) and [Harbor](${redirectA}).`,
      expected: `See [Monterey](${publicParen}) and Harbor.`,
    },
    {
      name: 'stripGroundingRedirectLinks bare redirect URL with trailing period',
      fn: 'stripGroundingRedirectLinks',
      input: `Check ${redirectA}. Still readable.`,
      expected: 'Check. Still readable.',
    },
    {
      name: 'stripGroundingRedirectLinks bare redirect URL wrapped in parens',
      fn: 'stripGroundingRedirectLinks',
      input: `Raw link (${redirectA}) should vanish cleanly.`,
      expected: 'Raw link should vanish cleanly.',
    },
    {
      name: 'stripGroundingRedirectLinks bare parenthesized redirect URL',
      fn: 'stripGroundingRedirectLinks',
      input: `See ${redirectParen}. Still readable.`,
      expected: 'See. Still readable.',
    },
    {
      name: 'stripGroundingRedirectLinks bare schemeless redirect URL after Source:',
      fn: 'stripGroundingRedirectLinks',
      input: `Open daily 8 AM to 10 PM. Source: ${redirectSchemeless}`,
      expected: 'Open daily 8 AM to 10 PM.',
    },
    {
      name: 'sanitizeAdminSources mixed list with dedupe and invalid URLs',
      fn: 'sanitizeAdminSources',
      input: [
        { title: 'Harbor Bistro', url: publicA, fetchedAt },
        { title: 'Harbor Bistro Duplicate', url: publicA, origin: 'primer' },
        { title: `Harbor Guide (${redirectB})`, url: redirectB, origin: 'primer' },
        { title: 'Harbor Guide', url: redirectDead },
        { title: '', url: redirectDead },
        { title: 'Credentialed Source', url: 'https://user:pass@example.com/private' },
        { title: 'Bad Scheme JS', url: 'javascript:alert(1)' },
        { title: 'Bad Scheme File', url: 'file:///etc/passwd' },
        { snippet: `Snippet Fallback ${redirectA}`, url: publicB, date: '2026-06-20' },
      ],
      expected: [
        { title: 'Harbor Bistro', url: publicA, date: '2026-06-15', origin: 'primer' },
        { title: 'Harbor Guide', url: null, date: '', origin: 'primer' },
        { title: 'Credentialed Source', url: null, date: '' },
        { title: 'Bad Scheme JS', url: null, date: '' },
        { title: 'Bad Scheme File', url: null, date: '' },
        { title: 'Snippet Fallback', url: publicB, date: '2026-06-20' },
      ],
    },
    { name: 'sanitizeAdminSources non-array', fn: 'sanitizeAdminSources', input: null, expected: [] },
  ];

  for (const item of requiredParityCases) {
    const srcActual = srcMod[item.fn](item.input);
    const sharedActual = sharedMod[item.fn](item.input);
    const vendoredActual = vendoredMod[item.fn](item.input);
    assert.deepEqual(srcActual, item.expected, `src/vacation/grounding-url.mjs failed: ${item.name}`);
    assert.deepEqual(sharedActual, item.expected, `lib/shared/grounding-url.js failed: ${item.name}`);
    assert.deepEqual(vendoredActual, item.expected, `lib/grounding-url.js failed: ${item.name}`);
    assert.deepEqual(vendoredActual, srcActual, `parity mismatch between modules: ${item.name}`);
  }

  const knownVendoredMismatches = [
    {
      name: 'stripGroundingRedirectLinks parenthesized Markdown redirect link',
      fn: 'stripGroundingRedirectLinks',
      input: `Nested link [Guide](${redirectParen}) works.`,
      expected: 'Nested link Guide works.',
      knownVendoredActual: 'Nested link Guidedef) works.',
    },
  ];

  assert.equal(knownVendoredMismatches.length, 1);
  for (const mismatch of knownVendoredMismatches) {
    assert.equal(srcMod[mismatch.fn](mismatch.input), mismatch.expected, `src/vacation/grounding-url.mjs failed: ${mismatch.name}`);
    assert.equal(sharedMod[mismatch.fn](mismatch.input), mismatch.expected, `lib/shared/grounding-url.js failed: ${mismatch.name}`);
    const vendoredActual = vendoredMod[mismatch.fn](mismatch.input);
    assert.notEqual(
      vendoredActual,
      mismatch.expected,
      `Known mismatch "${mismatch.name}" is now fixed in lib/grounding-url.js; move it into requiredParityCases`,
    );
    assert.equal(
      vendoredActual,
      mismatch.knownVendoredActual,
      `Known mismatch "${mismatch.name}" changed unexpectedly in lib/grounding-url.js`,
    );
  }
}

export function assertSharedSearchRedirectLookup({
  lookupResolvedGroundingUrl,
  vkSearchResultToDossier,
  vkSearchClaimSupportOk,
  normalizeVkNeonPayload,
  containsGroundingRedirect,
  urls,
}) {
  const { redirectA, redirectB, redirectDead, redirectAUpperTrailingSlash, publicA, fetchedAt } = urls;
  const resolvedMap = new Map([
    [redirectA, publicA],
    [redirectDead, null],
  ]);

  assert.equal(lookupResolvedGroundingUrl(publicA, resolvedMap), publicA);
  assert.equal(lookupResolvedGroundingUrl(`  ${publicA}  `, resolvedMap), publicA);
  assert.equal(lookupResolvedGroundingUrl(redirectA, resolvedMap), publicA);
  assert.equal(lookupResolvedGroundingUrl(redirectAUpperTrailingSlash, resolvedMap), publicA);
  assert.equal(lookupResolvedGroundingUrl(redirectDead, resolvedMap), '');
  assert.equal(lookupResolvedGroundingUrl(redirectB, resolvedMap), '');
  assert.equal(lookupResolvedGroundingUrl(redirectA, null), '');
  assert.equal(lookupResolvedGroundingUrl('', resolvedMap), '');
  assert.equal(lookupResolvedGroundingUrl(null, resolvedMap), '');
  assert.equal(lookupResolvedGroundingUrl('javascript:alert(1)', resolvedMap), '');
  assert.equal(lookupResolvedGroundingUrl('https://user:pass@example.com/private', resolvedMap), '');
  assert.equal(lookupResolvedGroundingUrl(redirectA, new Map([[redirectA, redirectB]])), '');
  assert.equal(lookupResolvedGroundingUrl(redirectA, new Map([[redirectA, 'javascript:alert(1)']]) ), '');
  assert.equal(lookupResolvedGroundingUrl(redirectA, new Map([[redirectA, 'https://user:pass@example.com/p']])), '');

  const sharedCases = [
    {
      name: 'plain public URL',
      url: publicA,
      resolvedUrls: new Map(),
      expectedUrl: publicA,
    },
    {
      name: 'exact redirect map hit',
      url: redirectA,
      resolvedUrls: new Map([[redirectA, publicA]]),
      expectedUrl: publicA,
    },
    {
      name: 'canonical-key redirect map hit',
      url: redirectAUpperTrailingSlash,
      resolvedUrls: new Map([[redirectA, publicA]]),
      expectedUrl: publicA,
    },
    {
      name: 'unresolved redirect',
      url: redirectDead,
      resolvedUrls: new Map([[redirectDead, null]]),
      expectedUrl: null,
    },
    {
      name: 'redirect without map',
      url: redirectA,
      resolvedUrls: null,
      expectedUrl: null,
    },
    {
      name: 'non-HTTP javascript URL',
      url: 'javascript:alert(1)',
      resolvedUrls: new Map(),
      expectedUrl: null,
    },
    {
      name: 'URL with credentials',
      url: 'https://user:pass@example.com/private',
      resolvedUrls: new Map(),
      expectedUrl: null,
    },
    {
      name: 'empty whitespace URL',
      url: '   ',
      resolvedUrls: new Map(),
      expectedUrl: null,
    },
    {
      name: 'poisoned map pointing to redirect',
      url: redirectA,
      resolvedUrls: new Map([[redirectA, redirectB]]),
      expectedUrl: null,
    },
    {
      name: 'poisoned map pointing to credentialed URL',
      url: redirectA,
      resolvedUrls: new Map([[redirectA, 'https://user:pass@example.com/private']]),
      expectedUrl: null,
    },
  ];

  for (const item of sharedCases) {
    const payload = {
      provider: 'vk-search',
      thingName: 'Harbor Bistro',
      url: item.url,
      sources: [
        {
          title: 'Harbor Bistro Menu',
          url: item.url,
          fetchedAt,
          text: 'Harbor Bistro serves grilled sea bass daily.',
        },
      ],
      summaryClaims: [
        {
          claim: 'Harbor Bistro serves grilled sea bass daily',
          sourceUrl: item.url,
          supported: true,
        },
      ],
      voicePass: { claimSupportOk: true },
    };

    const dossier = vkSearchResultToDossier(payload, { title: 'Harbor Bistro' }, { resolvedUrls: item.resolvedUrls });
    const claimOk = vkSearchClaimSupportOk(payload, { resolvedUrls: item.resolvedUrls });
    const neon = normalizeVkNeonPayload(payload, { place: { title: 'Harbor Bistro' }, resolvedUrls: item.resolvedUrls });

    assert.equal(containsGroundingRedirect(JSON.stringify(dossier)), false, `dossier leaked redirect: ${item.name}`);
    assert.equal(containsGroundingRedirect(JSON.stringify(neon)), false, `neon leaked redirect: ${item.name}`);

    if (item.expectedUrl) {
      assert.equal(lookupResolvedGroundingUrl(item.url, item.resolvedUrls), item.expectedUrl, `helper: ${item.name}`);
      assert.equal(dossier.pages.length, 1, `dossier pages: ${item.name}`);
      assert.equal(dossier.pages[0].url, item.expectedUrl, `dossier page url: ${item.name}`);
      assert.equal(claimOk, true, `dossier claim support: ${item.name}`);
      assert.equal(neon.url, item.expectedUrl, `neon top url: ${item.name}`);
      assert.equal(neon.sources[0].url, item.expectedUrl, `neon source url: ${item.name}`);
      assert.equal(neon.summaryClaims[0].sourceUrl, item.expectedUrl, `neon claim sourceUrl: ${item.name}`);
    } else {
      assert.equal(lookupResolvedGroundingUrl(item.url, item.resolvedUrls), '', `helper empty return: ${item.name}`);
      assert.equal(dossier.pages.length, 0, `dossier drops unsafe url: ${item.name}`);
      assert.deepEqual(dossier.titleOnlySources, [{ title: 'Harbor Bistro Menu', url: null, fetchedAt }], `dossier titleOnlySources: ${item.name}`);
      assert.equal(claimOk, false, `dossier claim support false: ${item.name}`);
      assert.equal(neon.url, null, `neon preserves null return on url: ${item.name}`);
      assert.equal(neon.sources[0].url, null, `neon preserves null return on source url: ${item.name}`);
      assert.equal('sourceUrl' in neon.summaryClaims[0], false, `neon drops unsafe claim sourceUrl: ${item.name}`);
    }
  }
}
