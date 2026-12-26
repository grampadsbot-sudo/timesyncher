// Per-role and per-model token totals for AI Scan runs (issue #291).
// Browser-safe, zero-dependency pure module shared by lib/scan-server/ and
// scan-app/. Sums recorded token counts only; prices and cost calculations
// live in host config and are never computed here.

import { MODEL_USAGE_ROLE_ORDER, normalizeModelUsageCall, usageRoleLabel } from './model-usage.js';

function emptyTokenTotals() {
  return {
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    thinkingTokens: null,
    cachedTokens: null,
    reportedCalls: 0,
    estimatedCalls: 0,
  };
}

function addCallToTotals(bucket, call) {
  bucket.calls += 1;
  bucket.inputTokens += call.inputTokens;
  bucket.outputTokens += call.outputTokens;
  bucket.totalTokens += call.inputTokens + call.outputTokens;
  if (typeof call.thinkingTokens === 'number') {
    bucket.thinkingTokens = (bucket.thinkingTokens ?? 0) + call.thinkingTokens;
  }
  if (typeof call.cachedTokens === 'number') {
    bucket.cachedTokens = (bucket.cachedTokens ?? 0) + call.cachedTokens;
  }
  if (call.usageSource === 'estimated') bucket.estimatedCalls += 1;
  else bucket.reportedCalls += 1;
}

function finalizeBucket(bucket, extra = {}) {
  const out = {
    ...extra,
    calls: bucket.calls,
    inputTokens: bucket.inputTokens,
    outputTokens: bucket.outputTokens,
    totalTokens: bucket.totalTokens,
    ...(bucket.thinkingTokens !== null ? { thinkingTokens: bucket.thinkingTokens } : {}),
    ...(bucket.cachedTokens !== null ? { cachedTokens: bucket.cachedTokens } : {}),
    reportedCalls: bucket.reportedCalls,
    estimatedCalls: bucket.estimatedCalls,
  };
  return out;
}

export function summarizeModelUsage(rawCalls = []) {
  const calls = (Array.isArray(rawCalls) ? rawCalls : [])
    .map((entry) => normalizeModelUsageCall(entry))
    .filter(Boolean);

  const totalsBucket = emptyTokenTotals();
  const roleBuckets = new Map();
  const modelBuckets = new Map();

  for (const call of calls) {
    addCallToTotals(totalsBucket, call);

    if (!roleBuckets.has(call.role)) {
      roleBuckets.set(call.role, emptyTokenTotals());
    }
    addCallToTotals(roleBuckets.get(call.role), call);

    const modelKey = call.model || 'unknown';
    if (!modelBuckets.has(modelKey)) {
      modelBuckets.set(modelKey, {
        totals: emptyTokenTotals(),
        family: call.family || null,
        lanes: [],
      });
    }
    const mb = modelBuckets.get(modelKey);
    if (!mb.family && call.family) mb.family = call.family;
    if (call.lane && !mb.lanes.includes(call.lane)) mb.lanes.push(call.lane);
    addCallToTotals(mb.totals, call);
  }

  const byRole = {};
  const orderedRoles = [
    ...MODEL_USAGE_ROLE_ORDER.filter((r) => roleBuckets.has(r)),
    ...[...roleBuckets.keys()].filter((r) => !MODEL_USAGE_ROLE_ORDER.includes(r)).sort(),
  ];
  for (const role of orderedRoles) {
    byRole[role] = finalizeBucket(roleBuckets.get(role), {
      role,
      label: usageRoleLabel(role),
    });
  }

  const byModel = {};
  for (const modelKey of [...modelBuckets.keys()].sort()) {
    const mb = modelBuckets.get(modelKey);
    byModel[modelKey] = finalizeBucket(mb.totals, {
      model: modelKey,
      family: mb.family,
      lanes: mb.lanes,
    });
  }

  return {
    calls,
    totals: finalizeBucket(totalsBucket),
    byRole,
    byModel,
  };
}
