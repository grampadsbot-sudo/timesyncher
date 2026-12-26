// Shared pure helpers for detecting and stripping Google Search grounding
// redirect URLs (vertexaisearch.cloud.google.com/grounding-api-redirect/...).
// Zero Node built-ins: safe for both server (lib/scan-server/, api/) and
// browser (scan-app/) modules.

const GROUNDING_HOST = 'vertexaisearch.cloud.google.com';
const GROUNDING_PATH_PREFIX = '/grounding-api-redirect/';
const GROUNDING_URL_RE = /^(?:https?:\/\/)?vertexaisearch\.cloud\.google\.com\/grounding-api-redirect\//i;
const GROUNDING_TEXT_RE = /(?:vertexaisearch\.cloud\.google\.com|grounding-api-redirect)/i;
const MD_LINK_RE = /\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/g;
const BARE_GROUNDING_URL_RE = /(?:https?:\/\/)?vertexaisearch\.cloud\.google\.com\/grounding-api-redirect\/[^\s<>"'\]]+/gi;

export function isGroundingRedirectUrl(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.hostname.toLowerCase() === GROUNDING_HOST
      && parsed.pathname.toLowerCase().startsWith(GROUNDING_PATH_PREFIX);
  } catch {
    return GROUNDING_URL_RE.test(raw);
  }
}

export function containsGroundingRedirect(text) {
  return GROUNDING_TEXT_RE.test(String(text ?? ''));
}

export function publicSourceUrl(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw || isGroundingRedirectUrl(raw)) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    if (parsed.username || parsed.password) return '';
    if (parsed.hostname.toLowerCase() === GROUNDING_HOST) return '';
    return raw;
  } catch {
    return '';
  }
}

function splitUrlTail(raw) {
  let end = raw.length;
  while (end > 0) {
    const ch = raw[end - 1];
    if (/[.,;:!?'"\]}>]/.test(ch)) {
      end -= 1;
      continue;
    }
    if (ch === ')') {
      const sub = raw.slice(0, end);
      const opens = (sub.match(/\(/g) || []).length;
      const closes = (sub.match(/\)/g) || []).length;
      if (closes > opens) {
        end -= 1;
        continue;
      }
    }
    break;
  }
  return { url: raw.slice(0, end), tail: raw.slice(end) };
}

// Replace markdown links targeting a grounding-redirect URL with their clean
// label only (no link), and remove any bare grounding-redirect URLs while
// keeping surrounding sentence punctuation intact.
export function stripGroundingRedirectLinks(text) {
  const src = String(text ?? '');
  if (!src || !containsGroundingRedirect(src)) return src;

  let out = src.replace(MD_LINK_RE, (full, label, url) => {
    if (!isGroundingRedirectUrl(url)) return full;
    const cleanLabel = String(label || '').replace(/\s+/g, ' ').trim();
    if (!cleanLabel || containsGroundingRedirect(cleanLabel)) return '';
    return cleanLabel;
  });

  out = out.replace(BARE_GROUNDING_URL_RE, (match) => {
    const { tail } = splitUrlTail(match);
    return tail;
  });

  // Clean up empty wrappers or empty "Source:" tails left after stripping a bare URL.
  out = out
    .replace(/\(\s*\)/g, '')
    .replace(/\[\s*\]/g, '')
    .replace(/\s*\bSource:\s*(?:\.\s*|$)/gi, '')
    .replace(/\s+([.,;:!?])/g, '$1')
    .replace(/([,;:])\s*\./g, '.')
    .replace(/\s+/g, ' ')
    .trim();

  return out;
}

export function sanitizeAdminSources(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Map();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const url = publicSourceUrl(item.url) || null;
    const rawTitle = stripGroundingRedirectLinks(String(item.title || '').replace(/\s+/g, ' ').trim());
    const rawSnippet = stripGroundingRedirectLinks(String(item.snippet || '').replace(/\s+/g, ' ').trim());
    const title = rawTitle || rawSnippet || url || '';
    if (!url && !title) continue;
    const key = url ? `url:${url.toLowerCase()}` : `title:${title.toLowerCase()}`;
    if (seen.has(key)) {
      const idx = seen.get(key);
      if (item.origin === 'primer' && out[idx].origin !== 'primer') {
        out[idx] = { ...out[idx], origin: 'primer' };
      } else if (!out[idx].origin && item.origin) {
        out[idx] = { ...out[idx], origin: item.origin };
      }
      continue;
    }
    seen.set(key, out.length);
    out.push({
      title,
      url,
      date: item.date
        ? String(item.date).trim()
        : (item.fetchedAt ? String(item.fetchedAt).slice(0, 10) : ''),
      ...(item.origin ? { origin: item.origin } : {}),
    });
  }
  return out;
}
