import { checkoutConfigHealth } from '../src/vacation/checkout-pricing.mjs';
import { hasDatabase } from '../src/vacation/db.mjs';
import { headerValue, responseHeader } from '../src/vacation/http.mjs';
import { includePrintMaps } from '../src/vacation/itinerary-minimums.mjs';
import { checkoutEnv, stripeMode } from '../src/vacation/stripe-env.mjs';
import { tripStateActionsEnabled } from '../src/vacation/trip-state-actions-enabled.mjs';
import { isVkConversationManagerEnabled } from '../src/vacation/vk-conversation-manager.mjs';
import { getWorkerHeartbeatStore, readWorkerHealth } from '../src/vacation/worker-heartbeat.mjs';

const VERSION_POLL_CACHE_CONTROL = 'public, max-age=15, s-maxage=15, stale-while-revalidate=30';

function send(res, status, body, headers = {}) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
  if (!responseHeader(res, 'cache-control')) res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(body));
}

function requestHost(req) {
  return String(headerValue(req, 'x-forwarded-host') || headerValue(req, 'host') || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
}

function isNonProductionRuntime(env = process.env, req = null) {
  const vercelEnv = String(env?.VERCEL_ENV || '').trim().toLowerCase();
  if (vercelEnv === 'preview' || vercelEnv === 'development') return true;
  const host = requestHost(req);
  const siteBase = String(
    env?.TIMESYNCHER_SITE_BASE_URL || env?.SITE_BASE_URL || env?.VERCEL_PROJECT_PRODUCTION_URL || '',
  ).trim().toLowerCase();
  for (const candidate of [host, siteBase]) {
    if (!candidate) continue;
    if (
      candidate.includes('staging') ||
      candidate.includes('.vercel.app') ||
      candidate.includes('localhost') ||
      candidate.includes('127.0.0.1')
    ) {
      return true;
    }
  }
  return vercelEnv !== 'production';
}

function flagEnabled(value) {
  const normalized = String(value || '').trim().toLowerCase();
  return normalized === '1' || normalized === 'true';
}

function buildVersionParity(env = process.env, req = null, { checkout = checkoutConfigHealth(env) } = {}) {
  const host = requestHost(req);
  const effectiveCheckoutEnv = checkoutEnv(env, host, req);
  const liveStripeDisabled = effectiveCheckoutEnv.ALLOW_LIVE_STRIPE !== 'true';
  const stripeTestMode = stripeMode(effectiveCheckoutEnv) === 'test' && liveStripeDisabled;
  const outboundEmailStubbed = env?.TIMESYNCHER_HARNESS_STUB_OUTBOUND === '1';
  const nonProductionHost = isNonProductionRuntime(env, req);

  const testSafety = {
    stripeTestMode: Boolean(stripeTestMode),
    liveStripeDisabled: Boolean(liveStripeDisabled),
    outboundEmailStubbed: Boolean(outboundEmailStubbed),
    nonProductionHost: Boolean(nonProductionHost),
  };

  const parityFlags = {
    conversationManager: Boolean(isVkConversationManagerEnabled(null, { env })),
    tripStateActions: Boolean(tripStateActionsEnabled({ env })),
    vkBotMcp: Boolean(flagEnabled(env?.TIMESYNCHER_VK_BOT_MCP)),
    searchBotPrimary: Boolean(env?.VK_SEARCH_BOT_PRIMARY !== '0'),
    neonSearchBackend: Boolean(String(env?.SEARCH_BACKEND || '').trim().toLowerCase() === 'neon'),
    style2IncludeMaps: Boolean(includePrintMaps({}, env)),
    checkoutConfigOk: Boolean(checkout?.ok),
    databaseConfigured: Boolean(hasDatabase(env)),
    workerAuthConfigured: Boolean(String(env?.TIMESYNCHER_WORKER_TOKEN || '').trim()),
    emailConfigured: Boolean(String(env?.RESEND_API_KEY || env?.TIMESYNCHER_RESEND_API_KEY || '').trim()),
    dossierTestImpls: Boolean(env?.TIMESYNCHER_DOSSIER_TEST_IMPLS === '1'),
    adminFixtureRoster: Boolean(String(env?.VK_ADMIN_FIXTURE_ROSTER || '').trim()) && !env?.VERCEL && !env?.VERCEL_ENV,
    ...testSafety,
  };

  return { parityFlags, testSafety };
}

export function buildSha(env = process.env) {
  return String(env.VERCEL_GIT_COMMIT_SHA || env.TIMESYNCHER_BUILD_SHA || '').trim().toLowerCase();
}

export function visibleBuildFooter(sha) {
  const value = String(sha || '').trim().toLowerCase();
  if (!/^[0-9a-f]{7,}$/.test(value)) {
    throw new Error(`timesyncher build SHA is missing: ${JSON.stringify(sha)}`);
  }
  return `<footer data-build-stamp="1">${value.slice(0, 7)}</footer>`;
}

export const BUILD_STAMP_CUSTOMER_HIDE_CSS = '/ts-build-stamp-customer-hide.css';
export const BUILD_STAMP_CUSTOMER_HIDE_JS = '/ts-build-stamp-customer-hide.js';

export const BUILD_STAMP_INLINE_STYLE =
  '<style id="timesyncher-build-stamp-style">footer[data-build-stamp="1"]{visibility:hidden!important;position:absolute!important;width:0!important;height:0!important;margin:0!important;padding:0!important;overflow:hidden!important;clip:rect(0,0,0,0)!important;pointer-events:none!important;}body{padding-bottom:0!important;}html[data-ts-debug-build] footer[data-build-stamp="1"]{visibility:visible!important;position:fixed!important;bottom:0;left:0;right:0;width:auto!important;height:auto!important;overflow:visible!important;clip:auto!important;z-index:10000;margin:0;padding:3px 8px;font:11px/1.3 ui-monospace,SFMono-Regular,Menlo,monospace;text-align:center;background:rgba(12,12,12,.78);color:rgba(255,255,255,.9);pointer-events:none;}html[data-ts-debug-build] body{padding-bottom:24px!important;box-sizing:border-box;}</style>';

export function buildStampCustomerHideHeadMarkup() {
  return `<link rel="stylesheet" href="${BUILD_STAMP_CUSTOMER_HIDE_CSS}" />\n<script src="${BUILD_STAMP_CUSTOMER_HIDE_JS}"></script>`;
}

export default async function handler(req, res) {
  if (req.method !== 'GET') return send(res, 405, { ok: false, error: 'method not allowed' });
  const url = new URL(req.url || '/', 'https://timesyncher.com');
  const poll = url.searchParams.get('poll') === '1';
  const sha = buildSha();
  const etag = `"${sha || 'missing'}"`;
  const ifNoneMatch = headerValue(req, 'if-none-match');
  if (poll && ifNoneMatch && ifNoneMatch === etag) {
    res.statusCode = 304;
    res.setHeader('etag', etag);
    res.setHeader('cache-control', VERSION_POLL_CACHE_CONTROL);
    return res.end();
  }
  if (poll) {
    return send(res, 200, { ok: true, sha }, {
      etag,
      'cache-control': VERSION_POLL_CACHE_CONTROL,
    });
  }
  const checkout = checkoutConfigHealth(process.env);
  const { parityFlags, testSafety } = buildVersionParity(process.env, req, { checkout });
  const { workers } = await readWorkerHealth(getWorkerHeartbeatStore({ env: process.env }));
  return send(res, 200, {
    ok: true,
    sha,
    checkout,
    parityFlags,
    workers,
    testSafety,
  }, {
    etag,
    'cache-control': 'no-store',
  });
}
