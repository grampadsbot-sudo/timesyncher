import { isGroundingRedirectUrl, publicSourceUrl } from './grounding-url.mjs';

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const HEAD_FALLBACK_STATUSES = new Set([403, 405, 501]);
const DEFAULT_TIMEOUT_MS = 4_000;
const DEFAULT_MAX_HOPS = 5;

function canonicalRedirectKey(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!/^https?:\/\//i.test(raw)) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    const pathname = parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, '') : parsed.pathname;
    return `${parsed.origin}${pathname}${parsed.search}`;
  } catch {
    return '';
  }
}

export function lookupResolvedGroundingUrl(value, resolvedUrls) {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) return '';
  if (!isGroundingRedirectUrl(trimmed)) return publicSourceUrl(trimmed);
  if (resolvedUrls instanceof Map) {
    const canonicalKey = canonicalRedirectKey(trimmed);
    const hit = resolvedUrls.get(trimmed) || (canonicalKey ? resolvedUrls.get(canonicalKey) : '') || '';
    return publicSourceUrl(hit);
  }
  return '';
}

function isPrivateOrLocalHost(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost'
    || host.endsWith('.localhost')
    || host.endsWith('.local')
    || host.endsWith('.internal')
  ) {
    return true;
  }
  if (/^\d+$/.test(host)) return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const octets = [Number(ipv4[1]), Number(ipv4[2]), Number(ipv4[3]), Number(ipv4[4])];
    if (octets.some((n) => n > 255)) return true;
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (host.includes(':')) {
    if (
      host === '::1'
      || host === '::'
      || /^fe[89ab][0-9a-f]:/.test(host)
      || host.startsWith('fc')
      || host.startsWith('fd')
      || host.startsWith('::ffff:')
      || /^(?:0+:){7}[01]$/.test(host)
    ) {
      return true;
    }
  }
  return false;
}

function safePublicTarget(value) {
  const safe = publicSourceUrl(value);
  if (!safe) return null;
  try {
    const parsed = new URL(safe);
    if (isPrivateOrLocalHost(parsed.hostname)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

async function probeOnce(url, method, { fetchImpl, timeoutMs }) {
  const res = await fetchImpl(url, {
    method,
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res?.body && typeof res.body.cancel === 'function') {
    await res.body.cancel().catch(() => null);
  }
  return res;
}

export async function resolveGroundingRedirectUrl(rawUrl, {
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxHops = DEFAULT_MAX_HOPS,
} = {}) {
  const start = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!isGroundingRedirectUrl(start) || typeof fetchImpl !== 'function') return null;

  let current = start;
  for (let hop = 0; hop < maxHops; hop += 1) {
    let res;
    try {
      res = await probeOnce(current, 'HEAD', { fetchImpl, timeoutMs });
      if (HEAD_FALLBACK_STATUSES.has(res?.status) && !res?.headers?.get?.('location')) {
        res = await probeOnce(current, 'GET', { fetchImpl, timeoutMs });
      }
    } catch {
      return null;
    }
    if (!res) return null;

    const location = typeof res.headers?.get === 'function' ? String(res.headers.get('location') || '').trim() : '';
    if (REDIRECT_STATUSES.has(res.status) && location) {
      let nextUrl = '';
      try {
        nextUrl = new URL(location, current).toString();
      } catch {
        return null;
      }
      if (isGroundingRedirectUrl(nextUrl)) {
        current = nextUrl;
        continue;
      }
      return safePublicTarget(nextUrl);
    }

    if (res.ok && typeof res.url === 'string' && res.url) {
      const target = safePublicTarget(res.url);
      if (target) return target;
    }

    return null;
  }

  return null;
}

function collectFromSourceList(rows, collect) {
  for (const row of Array.isArray(rows) ? rows : []) {
    collect(row?.url);
  }
}

function collectFromClaims(rows, collect) {
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row && typeof row === 'object') collect(row.sourceUrl);
  }
}

function collectFromPlaces(rows, collect) {
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object') continue;
    collect(row.url);
    collect(row.website);
    collect(row.evidenceUrl);
    collect(row.sourceUrl);
    collect(row.identityProvenance?.evidenceUrl);
    collect(row.sourceRecord?.url);
    collect(row.sourceRecord?.website);
    collectFromSourceList(row.sources, collect);
  }
}

export async function resolveDossierGroundingRedirects(raw, opts = {}) {
  const resolved = new Map();
  if (!raw || typeof raw !== 'object') return resolved;
  const urls = new Set();
  const collect = (value) => {
    const s = typeof value === 'string' ? value.trim() : '';
    if (s && isGroundingRedirectUrl(s)) urls.add(s);
  };

  collect(raw.url);
  collect(raw.website);
  collect(raw.evidenceUrl);
  collectFromSourceList(raw.sources, collect);
  collectFromClaims(raw.summaryClaims, collect);
  collectFromPlaces(raw.places, collect);
  collectFromPlaces(raw.candidates, collect);
  collectFromPlaces(raw.results, collect);
  for (const row of Array.isArray(raw.competitors) ? raw.competitors : []) {
    collect(row?.url);
    collect(row?.sourceUrl);
  }
  for (const row of Array.isArray(raw.signals) ? raw.signals : []) collect(row?.sourceUrl);

  for (const key of ['hoursSourceUrl', 'happyHourSourceUrl', 'priceSourceUrl', 'itineraryNoteSourceUrl']) {
    collect(raw[key]);
  }
  for (const key of ['hoursHint', 'happyHourHint', 'priceHint', 'itineraryNoteCandidate']) {
    if (raw[key] && typeof raw[key] === 'object') collect(raw[key].sourceUrl);
  }
  if (raw.rating && typeof raw.rating === 'object') {
    collect(raw.rating.sourceUrl);
    collect(raw.rating.primarySourceUrl);
    collect(raw.rating.ratingEvidence?.sourceUrl);
  }
  const fieldsObj = raw.fields && typeof raw.fields === 'object'
    ? raw.fields
    : (raw.dossierFields && typeof raw.dossierFields === 'object' ? raw.dossierFields : null);
  if (fieldsObj) {
    for (const field of Object.values(fieldsObj)) {
      if (!field || typeof field !== 'object') continue;
      collect(field.sourceUrl);
      collectFromClaims(field.claims, collect);
    }
  }
  for (let n = 1; n <= 4; n += 1) {
    collect(raw[`review${n}SourceUrl`]);
    collect(raw[`review${n}Url`]);
    collectFromClaims(raw[`review${n}Claims`], collect);
  }

  if (!urls.size) return resolved;

  const entries = await Promise.all(
    [...urls].map(async (url) => [url, await resolveGroundingRedirectUrl(url, opts)]),
  );
  for (const [url, finalUrl] of entries) {
    resolved.set(url, finalUrl);
  }
  return resolved;
}
