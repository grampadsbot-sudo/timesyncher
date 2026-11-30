import { hostIsBanned } from './fetch-guard.mjs';

async function readJson(response) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return { ok: false, error: 'unreadable response', status: response.status };
  }
}

export function liveTurnRequest({ origin, fetchImpl, hosts, secrets, continueOnTurnFailure }) {
  const allowed = new URL(origin).origin;
  let webAccessToken = '';
  const rememberWebAccess = (response) => {
    const headers = response?.headers;
    if (!headers) return;
    const listed = typeof headers.getSetCookie === 'function'
      ? headers.getSetCookie()
      : [headers.get('set-cookie')].filter(Boolean);
    for (const raw of listed) {
      const match = String(raw || '').match(/ts_vacation_web_access=([^;]+)/i);
      if (!match) continue;
      const value = decodeURIComponent(match[1]);
      if (!value) continue;
      webAccessToken = value;
      if (Array.isArray(secrets) && !secrets.includes(value)) secrets.push(value);
    }
  };
  const send = async (url, body) => {
    const href = String(url);
    if (hostIsBanned(href, hosts) || new URL(href).origin !== allowed) throw new Error('refused: harness fetch left staging');
    const started = Date.now();
    const headers = { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) };
    if (webAccessToken) {
      headers.cookie = `ts_vacation_web_access=${encodeURIComponent(webAccessToken)}`;
      headers['x-timesyncher-web-access-token'] = webAccessToken;
    }
    const response = await fetchImpl(href, {
      method: body ? 'POST' : 'GET',
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(180000),
    });
    rememberWebAccess(response);
    return { status: response.status, body: await readJson(response), wall_ms: Date.now() - started };
  };
  const sendTurn = async (...args) => {
    try {
      return await send(...args);
    } catch (error) {
      if (!continueOnTurnFailure || String(error?.message).startsWith('refused:')) throw error;
      return { status: 0, body: { ok: false, error: 'turn-request-failed' }, wall_ms: 0 };
    }
  };
  return { allowed, send, sendTurn, webAccessToken: () => webAccessToken };
}
