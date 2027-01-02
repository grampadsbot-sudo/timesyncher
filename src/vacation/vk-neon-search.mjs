import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { isGroundingRedirectUrl, publicSourceUrl, stripGroundingRedirectLinks } from './grounding-url.mjs';
import { resolveDossierGroundingRedirects } from './grounding-redirect.mjs';
import { vkSearchBackendsConfig } from './lane-order-config.mjs';

const execFileAsync = promisify(execFile);

const VK_NEON_TIMEOUT_MS = 180_000;
const VK_NEON_REDIRECT_TIMEOUT_MS = 4_000;

export function vkSearchBackend(env = process.env, options = {}) {
  const { defaultBackend, valid } = vkSearchBackendsConfig({ env, ...options });
  const raw = String(env?.SEARCH_BACKEND ?? '').trim().toLowerCase();
  if (!raw) return defaultBackend;
  if (valid.includes(raw)) return raw;
  const err = new Error(`Unsupported SEARCH_BACKEND: ${raw} (expected ${valid.join(' or ')})`);
  err.code = 'vk_search_bad_backend';
  throw err;
}

function resolveVkAgyBin(env = process.env) {
  const explicit = String(env?.AGY_BIN || '').trim();
  if (explicit) return explicit;
  const home = env?.HOME || homedir();
  const local = join(home, '.local', 'bin', 'agy');
  return existsSync(local) ? local : 'agy';
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function pickVkNeonModel(env, execImpl) {
  const dispatchRoot = String(env?.TSV_DISPATCH_ROOT || join(env?.HOME || homedir(), 'tsv-dispatch')).trim();
  const script = [
    'import json, sys',
    `sys.path.insert(0, ${JSON.stringify(dispatchRoot)})`,
    'import lane_router',
    'p = lane_router.pick("vk", "review", usable_slots={"gemini-ubuntu"}, log=False)',
    'print(json.dumps({"model": p.model}))',
  ].join('\n');
  const { stdout } = await execImpl('python3', ['-c', script], {
    env,
    timeout: 15_000,
    maxBuffer: 1024 * 1024,
  }).catch(() => {
    throw new Error('Unable to run lane_router for VK Neon search');
  });
  const picked = parseJson(String(stdout || '').trim().split('\n').at(-1));
  const model = typeof picked?.model === 'string' ? picked.model.trim() : '';
  if (model.startsWith('gemini-')) return model;
  throw new Error('lane_router did not select a Gemini model for VK Neon search');
}

function vkAgySettings() {
  return {
    allowNonWorkspaceAccess: false,
    enableTerminalSandbox: true,
    permissions: {
      allow: ['read_url(*)'],
      deny: ['write_file(*)', 'execute_url(*)', 'download_url(*)', 'mcp(*)', 'command(*)'],
    },
  };
}

function extractAgyText(stdout) {
  const raw = String(stdout || '').trim();
  const envelope = parseJson(raw);
  if (envelope && typeof envelope === 'object') {
    for (const key of ['result', 'response', 'text', 'output', 'content']) {
      if (typeof envelope[key] === 'string') return { text: envelope[key], model: typeof envelope.model === 'string' ? envelope.model : null };
    }
  }
  return { text: raw, model: null };
}

function extractJsonObject(text) {
  const cleaned = String(text || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  const parsed = parseJson(cleaned.slice(start, end + 1));
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
}

function buildVkNeonSearchPrompt(place, { mode = 'dossier', now = new Date() } = {}) {
  const iso = (now instanceof Date ? now : new Date(now)).toISOString();
  const shape = mode === 'identity'
    ? {
        provider: 'vk-search',
        places: [
          {
            name: 'Official place name',
            address: 'Full street address, city, state',
            url: 'https://official-or-listing.example',
            website: 'https://official.example',
            lat: null,
            lng: null,
            rating: 4.5,
            reviewCount: 250,
            fetchedAt: iso,
          },
        ],
        sources: [
          {
            url: 'https://official-or-listing.example',
            title: 'Page title',
            fetchedAt: iso,
            text: 'Verbatim supporting text from fetched page.',
          },
        ],
      }
    : {
        provider: 'vk-search',
        thingName: String(place?.title || place?.name || place?.query || ''),
        sources: [
          {
            url: 'https://official-or-listing.example',
            title: 'Page title',
            fetchedAt: iso,
            text: 'Verbatim factual text from the fetched page supporting every claim below.',
            snippet: 'Short excerpt.',
          },
        ],
        summaryClaims: [
          {
            text: 'Factual claim backed verbatim by the cited source text.',
            sourceUrl: 'https://official-or-listing.example',
            supported: true,
          },
        ],
        voicePass: { claimSupportOk: true },
        rating: null,
        reviewCount: null,
        fields: {},
      };
  return [
    'You are the VK travel place search backend (Neon).',
    'Use your web search and read_url tools to verify public facts for this place.',
    'Do not run shell commands or write files. Never invent URLs, addresses, coordinates, ratings, or review counts.',
    ...(mode === 'identity' ? ['Use coordinates from the search result or from the place request for the same place. If unavailable, return null for both.'] : []),
    `Place request: ${JSON.stringify(place || {})}`,
    `Current UTC time: ${iso}`,
    'Reply with ONLY one raw JSON object (no markdown fences, no commentary) in the exact VK Grok Search response shape:',
    JSON.stringify(shape, null, 2),
  ].join('\n');
}

function canonicalSourceKey(value) {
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

function cleanText(value) {
  return typeof value === 'string' ? stripGroundingRedirectLinks(value).trim() : '';
}

function buildUrlLookup(resolvedUrls) {
  return (value) => {
    const trimmed = typeof value === 'string' ? value.trim() : '';
    if (!trimmed) return null;
    if (!isGroundingRedirectUrl(trimmed)) return publicSourceUrl(trimmed) || null;
    if (resolvedUrls instanceof Map) {
      const hit = resolvedUrls.get(trimmed) ?? resolvedUrls.get(canonicalSourceKey(trimmed)) ?? null;
      return publicSourceUrl(hit) || null;
    }
    return null;
  };
}

function normalizeSources(rawSources, iso, lookupUrl) {
  const sources = [];
  const sourceByKey = new Map();
  const sourceById = new Map();
  const sourceByTitle = new Map();
  const indexed = [];
  const list = Array.isArray(rawSources) ? rawSources : [];
  for (let i = 0; i < list.length; i += 1) {
    const s = list[i];
    if (!s || typeof s !== 'object') continue;
    const rawUrl = typeof s.url === 'string' ? s.url.trim() : '';
    const finalUrl = lookupUrl(rawUrl);
    const title = cleanText(s.title);
    if (!finalUrl && !title) continue;
    const text = cleanText(typeof s.text === 'string' ? s.text : (typeof s.snippet === 'string' ? s.snippet : ''));
    const snippet = cleanText(s.snippet);
    const entry = {
      ...s,
      url: finalUrl,
      ...(title || typeof s.title === 'string' ? { title } : {}),
      ...(text || typeof s.text === 'string' ? { text } : {}),
      ...(snippet || typeof s.snippet === 'string' ? { snippet } : {}),
      fetchedAt: typeof s.fetchedAt === 'string' && Number.isFinite(Date.parse(s.fetchedAt)) ? s.fetchedAt : iso,
    };
    sources.push(entry);
    indexed.push({ raw: s, entry, rawIndex: i });
    const rawKey = canonicalSourceKey(rawUrl);
    if (rawKey && !sourceByKey.has(rawKey)) sourceByKey.set(rawKey, entry);
    const finalKey = canonicalSourceKey(finalUrl);
    if (finalKey && !sourceByKey.has(finalKey)) sourceByKey.set(finalKey, entry);
    if (title) {
      const titleKey = title.toLowerCase();
      if (!sourceByTitle.has(titleKey)) sourceByTitle.set(titleKey, entry);
    }
    const rawId = s.id;
    const idKey = (typeof rawId === 'string' || typeof rawId === 'number') ? String(rawId).trim().toLowerCase() : '';
    if (idKey && !sourceById.has(idKey)) sourceById.set(idKey, entry);
  }
  for (const { raw: rawRow, entry, rawIndex } of indexed) {
    const rawId = rawRow.id;
    const hasExplicitId = (typeof rawId === 'string' || typeof rawId === 'number') && String(rawId).trim().length > 0;
    if (hasExplicitId) continue;
    for (const fallbackKey of [`s${rawIndex + 1}`, `${rawIndex + 1}`]) {
      if (!sourceById.has(fallbackKey)) sourceById.set(fallbackKey, entry);
    }
  }
  const resolveItemSource = (item) => {
    const rawSourceUrl = typeof item?.sourceUrl === 'string' ? item.sourceUrl.trim() : '';
    if (rawSourceUrl) {
      const matched = sourceByKey.get(canonicalSourceKey(rawSourceUrl));
      if (matched) {
        return matched.url ? { sourceUrl: matched.url } : (matched.title ? { sourceTitle: matched.title } : {});
      }
      const resolved = lookupUrl(rawSourceUrl);
      return resolved ? { sourceUrl: resolved } : {};
    }
    const rawId = item?.sourceId ?? item?.source_id;
    if (typeof rawId === 'string' || typeof rawId === 'number') {
      const idKey = String(rawId).trim().toLowerCase();
      const matched = idKey ? sourceById.get(idKey) : null;
      if (matched) {
        return matched.url ? { sourceUrl: matched.url } : (matched.title ? { sourceTitle: matched.title } : {});
      }
    }
    const rawTitle = cleanText(item?.sourceTitle);
    if (rawTitle) {
      const matched = sourceByTitle.get(rawTitle.toLowerCase());
      if (matched) {
        return matched.url ? { sourceUrl: matched.url } : (matched.title ? { sourceTitle: matched.title } : {});
      }
    }
    return {};
  };
  return { sources, resolveItemSource };
}

function normalizeClaimEntry(entry, resolveItemSource) {
  if (typeof entry === 'string') return stripGroundingRedirectLinks(entry);
  if (!entry || typeof entry !== 'object') return entry;
  const cited = resolveItemSource(entry);
  const next = { ...entry, ...cited };
  if (typeof next.claim === 'string') next.claim = stripGroundingRedirectLinks(next.claim);
  if (typeof next.text === 'string') next.text = stripGroundingRedirectLinks(next.text);
  if (!cited.sourceUrl) delete next.sourceUrl;
  return next;
}

function normalizeFieldsMap(fields, resolveItemSource) {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return fields;
  const out = {};
  for (const [key, field] of Object.entries(fields)) {
    if (!field || typeof field !== 'object') {
      out[key] = typeof field === 'string' ? stripGroundingRedirectLinks(field) : field;
      continue;
    }
    const cited = resolveItemSource(field);
    const next = { ...field, ...cited };
    if (typeof next.value === 'string') next.value = stripGroundingRedirectLinks(next.value);
    if (Array.isArray(next.claims)) {
      next.claims = next.claims.map((claim) => normalizeClaimEntry(claim, resolveItemSource));
    }
    if (!cited.sourceUrl) delete next.sourceUrl;
    out[key] = next;
  }
  return out;
}

function normalizeHint(raw, resolveItemSource) {
  if (typeof raw === 'string') return stripGroundingRedirectLinks(raw);
  if (!raw || typeof raw !== 'object') return raw;
  const cited = resolveItemSource(raw);
  const next = { ...raw, ...cited };
  if (typeof next.value === 'string') next.value = stripGroundingRedirectLinks(next.value);
  if (!cited.sourceUrl) delete next.sourceUrl;
  return next;
}

function normalizeRating(rating, lookupUrl) {
  if (!rating || typeof rating !== 'object') return rating;
  const next = { ...rating };
  if (typeof next.sourceUrl === 'string') {
    const safe = lookupUrl(next.sourceUrl);
    if (safe) next.sourceUrl = safe;
    else delete next.sourceUrl;
  }
  if (typeof next.primarySourceUrl === 'string') {
    const safe = lookupUrl(next.primarySourceUrl);
    if (safe) next.primarySourceUrl = safe;
    else delete next.primarySourceUrl;
  }
  if (next.ratingEvidence && typeof next.ratingEvidence === 'object') {
    const ev = { ...next.ratingEvidence };
    if (typeof ev.quote === 'string') ev.quote = stripGroundingRedirectLinks(ev.quote);
    if (typeof ev.sourceUrl === 'string') {
      const safe = lookupUrl(ev.sourceUrl);
      if (safe) ev.sourceUrl = safe;
      else delete ev.sourceUrl;
    }
    next.ratingEvidence = ev;
  }
  return next;
}

function normalizeIdentityPlace(row, iso, lookupUrl) {
  if (!row || typeof row !== 'object') return row;
  const next = { ...row };
  if (typeof next.url === 'string') next.url = lookupUrl(next.url);
  if (typeof next.website === 'string') next.website = lookupUrl(next.website);
  if (typeof next.evidenceUrl === 'string') {
    const safe = lookupUrl(next.evidenceUrl);
    if (safe) next.evidenceUrl = safe;
    else delete next.evidenceUrl;
  }
  for (const field of ['name', 'title', 'address', 'summary', 'description']) {
    if (typeof next[field] === 'string') next[field] = stripGroundingRedirectLinks(next[field]);
  }
  if (Array.isArray(next.sources)) {
    next.sources = normalizeSources(next.sources, iso, lookupUrl).sources;
  }
  return next;
}

export function normalizeVkNeonPayload(parsed = {}, { place = {}, mode = 'dossier', now = new Date(), model = null, resolvedUrls = null } = {}) {
  const obj = parsed && typeof parsed === 'object' ? parsed : {};
  const iso = (now instanceof Date ? now : new Date(now)).toISOString();
  const lookupUrl = buildUrlLookup(resolvedUrls);
  const { sources, resolveItemSource } = normalizeSources(obj.sources, iso, lookupUrl);
  const next = { ...obj };
  if (typeof next.url === 'string') next.url = lookupUrl(next.url);
  if (typeof next.website === 'string') next.website = lookupUrl(next.website);
  if (typeof next.evidenceUrl === 'string') {
    const safe = lookupUrl(next.evidenceUrl);
    if (safe) next.evidenceUrl = safe;
    else delete next.evidenceUrl;
  }

  if (mode === 'identity') {
    const rawPlaces = Array.isArray(obj.places) ? obj.places
      : Array.isArray(obj.candidates) ? obj.candidates
      : Array.isArray(obj.results) ? obj.results
      : [];
    const places = rawPlaces.map((row) => normalizeIdentityPlace(row, iso, lookupUrl));
    delete next.candidates;
    delete next.results;
    return {
      ...next,
      provider: 'vk-search',
      backend: 'neon',
      model,
      places,
      sources,
    };
  }

  if (next.fields) next.fields = normalizeFieldsMap(next.fields, resolveItemSource);
  if (next.dossierFields) next.dossierFields = normalizeFieldsMap(next.dossierFields, resolveItemSource);
  for (const key of ['hoursHint', 'happyHourHint', 'priceHint', 'itineraryNoteCandidate']) {
    if (Object.hasOwn(next, key)) next[key] = normalizeHint(next[key], resolveItemSource);
  }
  for (const key of ['hoursSourceUrl', 'happyHourSourceUrl', 'priceSourceUrl', 'itineraryNoteSourceUrl']) {
    if (typeof next[key] === 'string') {
      const cited = resolveItemSource({ sourceUrl: next[key] });
      if (cited.sourceUrl) next[key] = cited.sourceUrl;
      else delete next[key];
    }
  }
  if (next.rating) next.rating = normalizeRating(next.rating, lookupUrl);
  for (let n = 1; n <= 4; n += 1) {
    if (typeof next[`review${n}`] === 'string') {
      next[`review${n}`] = stripGroundingRedirectLinks(next[`review${n}`]);
    }
    if (typeof next[`review${n}SourceUrl`] === 'string') {
      const cited = resolveItemSource({ sourceUrl: next[`review${n}SourceUrl`] });
      if (cited.sourceUrl) next[`review${n}SourceUrl`] = cited.sourceUrl;
      else delete next[`review${n}SourceUrl`];
    }
    if (typeof next[`review${n}Url`] === 'string') {
      const safe = lookupUrl(next[`review${n}Url`]);
      if (safe) next[`review${n}Url`] = safe;
      else delete next[`review${n}Url`];
    }
    if (Array.isArray(next[`review${n}Claims`])) {
      next[`review${n}Claims`] = next[`review${n}Claims`].map((claim) => normalizeClaimEntry(claim, resolveItemSource));
    }
  }
  const summaryClaims = Array.isArray(obj.summaryClaims)
    ? obj.summaryClaims.map((claim) => normalizeClaimEntry(claim, resolveItemSource))
    : [];
  const hasPublicSources = sources.some((s) => Boolean(s.url));
  return {
    ...next,
    provider: 'vk-search',
    backend: 'neon',
    model,
    thingName: cleanText(obj.thingName) || String(place?.title || place?.name || ''),
    sources,
    summaryClaims,
    voicePass: obj.voicePass && typeof obj.voicePass === 'object'
      ? obj.voicePass
      : { claimSupportOk: hasPublicSources },
  };
}

export async function runVkNeonSearch(place, {
  env = process.env,
  execImpl = execFileAsync,
  fetchImpl = globalThis.fetch,
  timeoutMs = VK_NEON_TIMEOUT_MS,
  redirectTimeoutMs = VK_NEON_REDIRECT_TIMEOUT_MS,
  mode = 'dossier',
  now = new Date(),
} = {}) {
  const model = await pickVkNeonModel(env, execImpl);
  const agyBin = resolveVkAgyBin(env);
  const prompt = buildVkNeonSearchPrompt(place, { mode, now });
  const args = [
    '-p', prompt,
    '--model', model,
    '--sandbox',
    '--mode', 'accept-edits',
    '--settings', JSON.stringify(vkAgySettings()),
    '--output-format', 'json',
    '--disable-slash-commands',
  ];
  const { stdout } = await execImpl(agyBin, args, {
    env,
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
  });
  const { text, model: returnedModel } = extractAgyText(stdout);
  const parsed = extractJsonObject(text) || {};
  const resolvedUrls = await resolveDossierGroundingRedirects(parsed, {
    fetchImpl,
    timeoutMs: redirectTimeoutMs,
  });
  return normalizeVkNeonPayload(parsed, {
    place,
    mode,
    now,
    model: returnedModel || model,
    resolvedUrls,
  });
}
