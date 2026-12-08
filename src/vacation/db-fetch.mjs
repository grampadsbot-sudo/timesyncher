import dns from 'node:dns';

const NON_RETRYABLE_CODE_RE = /^(?:CERT_|ERR_TLS_|UNABLE_TO_VERIFY_|DEPTH_ZERO_|SELF_SIGNED_|HOSTNAME_MISMATCH|ERR_INVALID_URL)/i;
const RETRYABLE_CODES = new Set([
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'ERR_SOCKET_CONNECTION_TIMEOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'EPIPE',
]);

let dnsConfigured = false;

export function preferIpv4Dns(setOrder = dns.setDefaultResultOrder) {
  if (dnsConfigured && setOrder === dns.setDefaultResultOrder) return true;
  if (typeof setOrder !== 'function') return false;
  try {
    setOrder('ipv4first');
    if (setOrder === dns.setDefaultResultOrder) dnsConfigured = true;
    return true;
  } catch {
    return false;
  }
}

export function normalizeDatabaseUrl(raw) {
  let value = String(raw || '').trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1).trim();
  }
  return value;
}

function sanitizeHostname(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return sanitizeDatabaseHost(raw);
  const withoutAuth = raw.includes('@') ? raw.slice(raw.lastIndexOf('@') + 1) : raw;
  const withoutPath = withoutAuth.split(/[/?#]/)[0];
  const host = withoutPath.startsWith('[')
    ? withoutPath.slice(0, withoutPath.indexOf(']') + 1)
    : withoutPath.split(':')[0];
  return /^[A-Za-z0-9._:\-[\]]+$/.test(host) ? host.toLowerCase() : '';
}

export function sanitizeDatabaseHost(rawUrl) {
  const cleaned = normalizeDatabaseUrl(rawUrl);
  if (!cleaned) return '';
  try {
    return sanitizeHostname(new URL(cleaned).hostname);
  } catch {
    return '';
  }
}

export function neonHttpHost(databaseUrl) {
  const host = sanitizeDatabaseHost(databaseUrl);
  if (!host) return '';
  if (host.startsWith('api.') || host.startsWith('apiauth.')) return host;
  if (/\.neon\.tech$/i.test(host) && host.includes('.')) {
    return host.replace(/^[^.]+\./, 'api.');
  }
  return host;
}

function credentialSecrets(databaseUrl, secrets = []) {
  const list = [...(Array.isArray(secrets) ? secrets : [])];
  const cleaned = normalizeDatabaseUrl(databaseUrl);
  if (cleaned) {
    list.push(cleaned);
    try {
      const parsed = new URL(cleaned);
      if (parsed.password && parsed.password.length > 3) list.push(decodeURIComponent(parsed.password), parsed.password);
      if (parsed.username && parsed.username.length > 4) list.push(decodeURIComponent(parsed.username), parsed.username);
    } catch {
      return list;
    }
  }
  return list;
}

function scrubSensitive(text, secrets = []) {
  let out = String(text ?? '');
  for (const secret of secrets) {
    const value = String(secret || '');
    if (value.length > 3) out = out.split(value).join('[redacted]');
  }
  return out
    .replace(/postgres(?:ql)?:\/\/\S+/gi, '[redacted-db]')
    .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1[redacted]@')
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/\b(?:password|passwd|secret|token|api_?key)\s*[=:]\s*\S+/gi, '[redacted]')
    .replace(/\b[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim();
}

function collectErrorNodes(root) {
  const nodes = [];
  const seen = new Set();
  const stack = [root];
  while (stack.length && nodes.length < 16) {
    const current = stack.shift();
    if (!current || typeof current !== 'object' || seen.has(current)) continue;
    seen.add(current);
    nodes.push(current);
    if (current.sourceError) stack.push(current.sourceError);
    if (current.cause) stack.push(current.cause);
    if (Array.isArray(current.errors)) {
      for (const item of current.errors) stack.push(item);
    }
  }
  return nodes;
}

function isGenericFetchMessage(msg) {
  const text = String(msg || '').trim();
  return !text
    || /^fetch failed(?:\s*\([^)]*\))?$/i.test(text)
    || /^TypeError:\s*fetch failed(?:\s*\([^)]*\))?$/i.test(text)
    || /^Error connecting to database:\s*(?:TypeError:\s*)?fetch failed(?:\s*\([^)]*\))?$/i.test(text);
}

export function describeDatabaseError(error, { databaseUrl = '', endpointUrl = '', secrets = [] } = {}) {
  const allSecrets = credentialSecrets(databaseUrl, secrets);
  const nodes = collectErrorNodes(error);
  let code = '';
  let host = sanitizeDatabaseHost(endpointUrl);
  let cause = '';

  for (const node of nodes) {
    if (!code && typeof node.code === 'string' && node.code.trim()) {
      code = node.code.trim();
    }
    if (!host) {
      host = sanitizeHostname(node.dbHost || node.hostname || node.host || '');
    }
  }
  if (!host) host = neonHttpHost(databaseUrl) || sanitizeDatabaseHost(databaseUrl);

  const nested = nodes.slice(1);
  for (const node of nested) {
    const msg = scrubSensitive(node.message || '', allSecrets);
    if (msg && !isGenericFetchMessage(msg)) {
      cause = msg;
      if (node.code && !code) code = String(node.code).trim();
    }
  }
  if (!cause && nodes.length) {
    const firstMsg = scrubSensitive(nodes[0].message || '', allSecrets);
    if (firstMsg && !isGenericFetchMessage(firstMsg)) cause = firstMsg;
  }
  if (!cause && typeof error === 'string') {
    cause = scrubSensitive(error, allSecrets);
  }
  if (!cause && code) cause = code;
  if (cause.length > 200) cause = cause.slice(0, 200);

  const parts = [];
  if (host) parts.push(`host=${host}`);
  if (code) parts.push(`code=${code}`);
  if (cause) parts.push(`cause=${cause}`);
  return {
    host,
    code,
    cause,
    summary: parts.join(', '),
  };
}

export function formatDatabaseError(error, { databaseUrl = '', endpointUrl = '', secrets = [] } = {}) {
  const allSecrets = credentialSecrets(databaseUrl, secrets);
  const raw = error && typeof error === 'object' ? (error.message || String(error)) : String(error || 'database error');
  const base = scrubSensitive(raw, allSecrets);
  const info = describeDatabaseError(error, { databaseUrl, endpointUrl, secrets: allSecrets });
  if (!info.summary) return base || 'database error';
  const hasHost = !info.host || base.includes(`host=${info.host}`);
  const hasCode = !info.code || base.includes(`code=${info.code}`);
  const hasCause = !info.cause || base.includes(`cause=${info.cause}`);
  if (hasHost && hasCode && hasCause) return base;
  return base ? `${base} (${info.summary})` : info.summary;
}

function isRetryableDatabaseFetchError(error) {
  if (!error || typeof error !== 'object') return false;
  if (error.name === 'AbortError') return false;
  const nodes = collectErrorNodes(error);
  let sawCode = false;
  let retryable = false;
  for (const node of nodes) {
    const code = typeof node.code === 'string' ? node.code.trim() : '';
    if (!code) continue;
    sawCode = true;
    if (NON_RETRYABLE_CODE_RE.test(code)) return false;
    if (RETRYABLE_CODES.has(code)) retryable = true;
  }
  if (retryable) return true;
  if (sawCode) return false;
  return /fetch failed/i.test(String(error.message || ''));
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createDatabaseFetch({
  fetchImpl,
  retries = 2,
  retryDelayMs = 250,
  sleep = defaultSleep,
  databaseUrl = '',
} = {}) {
  preferIpv4Dns();
  return async function databaseFetch(url, init) {
    const caller = fetchImpl || globalThis.fetch;
    const endpointUrl = String(url?.url || url || '');
    const maxAttempts = Math.max(1, Number(retries || 0) + 1);
    let lastError;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
        return await caller(url, init);
      } catch (error) {
        lastError = error;
        const canRetry = attempt + 1 < maxAttempts && !init?.signal?.aborted && isRetryableDatabaseFetchError(error);
        if (!canRetry) break;
        const delay = Number(retryDelayMs) * (attempt + 1);
        if (delay > 0) await sleep(delay);
      }
    }
    const headerConn = init?.headers?.['Neon-Connection-String'] || databaseUrl;
    const info = describeDatabaseError(lastError, { databaseUrl: headerConn, endpointUrl });
    const baseMsg = scrubSensitive(lastError?.message || 'fetch failed', credentialSecrets(headerConn));
    const detailMsg = info.summary && !baseMsg.includes(info.summary) ? `${baseMsg} (${info.summary})` : baseMsg;
    const enriched = new TypeError(detailMsg || 'fetch failed', { cause: lastError?.cause || lastError });
    if (info.code) enriched.code = info.code;
    if (info.host) enriched.dbHost = info.host;
    throw enriched;
  };
}
