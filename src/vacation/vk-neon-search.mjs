import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const VK_SEARCH_BACKEND_DEFAULT = 'grok';
export const VK_SEARCH_BACKENDS = Object.freeze(['grok', 'neon']);
export const VK_NEON_DEFAULT_MODEL = 'gemini-4-neon-high';
const VK_NEON_TIMEOUT_MS = 180_000;

export function vkSearchBackend(env = process.env) {
  const raw = String(env?.SEARCH_BACKEND ?? '').trim().toLowerCase();
  if (!raw) return VK_SEARCH_BACKEND_DEFAULT;
  if (VK_SEARCH_BACKENDS.includes(raw)) return raw;
  const err = new Error(`Unsupported SEARCH_BACKEND: ${raw} (expected grok or neon)`);
  err.code = 'vk_search_bad_backend';
  throw err;
}

export function resolveVkAgyBin(env = process.env) {
  const explicit = String(env?.AGY_BIN || '').trim();
  if (explicit) return explicit;
  const home = env?.HOME || homedir();
  const local = join(home, '.local', 'bin', 'agy');
  return existsSync(local) ? local : 'agy';
}

export async function pickVkNeonModel(env = process.env, { execImpl = execFileAsync } = {}) {
  const dispatchRoot = String(env?.TSV_DISPATCH_ROOT || join(env?.HOME || homedir(), 'tsv-dispatch')).trim();
  const script = [
    'import json, sys',
    `sys.path.insert(0, ${JSON.stringify(dispatchRoot)})`,
    'import lane_router',
    'p = lane_router.pick("vk", "review")',
    'print(json.dumps({"lane": getattr(p, "lane", None), "model": getattr(p, "model", None)}))',
  ].join('\n');
  try {
    const { stdout } = await execImpl('python3', ['-c', script], {
      env,
      timeout: 15_000,
      maxBuffer: 1024 * 1024,
    });
    const lines = String(stdout || '').trim().split('\n').filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try {
        const parsed = JSON.parse(lines[i]);
        if (typeof parsed?.model === 'string' && /gemini/i.test(parsed.model)) {
          return parsed.model.trim();
        }
      } catch {
        // Ignore DECISION log lines printed by lane_router.
      }
    }
  } catch {
    // Fall back to default Neon model when lane_router is unavailable.
  }
  return VK_NEON_DEFAULT_MODEL;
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
  try {
    const env = JSON.parse(raw);
    if (env && typeof env === 'object') {
      for (const key of ['result', 'response', 'text', 'output', 'content']) {
        if (typeof env[key] === 'string') return { text: env[key], model: typeof env.model === 'string' ? env.model : null };
      }
    }
  } catch {
    // Plain text fallback.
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
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function buildVkNeonSearchPrompt(place, { mode = 'dossier', now = new Date() } = {}) {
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
            lat: 28.5383,
            lng: -81.3792,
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
    `Place request: ${JSON.stringify(place || {})}`,
    `Current UTC time: ${iso}`,
    'Reply with ONLY one raw JSON object (no markdown fences, no commentary) in the exact VK Grok Search response shape:',
    JSON.stringify(shape, null, 2),
  ].join('\n');
}

export async function runVkNeonSearch(place, { env = process.env, execImpl = execFileAsync, timeoutMs = VK_NEON_TIMEOUT_MS, mode = 'dossier', now = new Date() } = {}) {
  const model = await pickVkNeonModel(env, { execImpl });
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
  const iso = (now instanceof Date ? now : new Date(now)).toISOString();
  const sources = Array.isArray(parsed.sources)
    ? parsed.sources
        .filter((s) => s && typeof s === 'object' && typeof s.url === 'string' && /^https?:\/\//i.test(s.url.trim()))
        .map((s) => ({
          ...s,
          url: s.url.trim(),
          fetchedAt: typeof s.fetchedAt === 'string' && Number.isFinite(Date.parse(s.fetchedAt)) ? s.fetchedAt : iso,
        }))
    : [];
  if (mode === 'identity') {
    const places = Array.isArray(parsed.places) ? parsed.places
      : Array.isArray(parsed.candidates) ? parsed.candidates
      : Array.isArray(parsed.results) ? parsed.results
      : [];
    return {
      ...parsed,
      provider: 'vk-search',
      backend: 'neon',
      model: returnedModel || model,
      places,
      sources,
    };
  }
  return {
    ...parsed,
    provider: 'vk-search',
    backend: 'neon',
    model: returnedModel || model,
    thingName: parsed.thingName || String(place?.title || place?.name || ''),
    sources,
    summaryClaims: Array.isArray(parsed.summaryClaims) ? parsed.summaryClaims : [],
    voicePass: parsed.voicePass && typeof parsed.voicePass === 'object'
      ? parsed.voicePass
      : { claimSupportOk: sources.length > 0 },
  };
}
