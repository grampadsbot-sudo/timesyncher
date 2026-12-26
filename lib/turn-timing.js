// Shared per-turn path and timing helpers for AI Scan telemetry and Admin views.
// Zero-dependency ESM so both server modules and browser bundles use identical
// normalization and display formatting. Never hardcode concrete model IDs here.

const PLACEHOLDER_MODELS = new Set(['none', 'template', 'unavailable', 'unknown']);

function cleanStrOrNull(value) {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  return s || null;
}

function cleanModelOrNull(value) {
  const s = cleanStrOrNull(value);
  if (!s) return null;
  if (PLACEHOLDER_MODELS.has(s.toLowerCase())) return null;
  return s;
}

function nonNegIntMs(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return Math.round(value);
}

function firstNonNegIntMs(...values) {
  for (const v of values) {
    const n = nonNegIntMs(v);
    if (n !== null) return n;
  }
  return null;
}

function parseLegacyTimingString(timingStr) {
  if (typeof timingStr !== 'string' || !timingStr.trim()) {
    return { genMs: null, jevMs: null, model: null };
  }
  const genMatch = /\bgen=(\d+)ms\b/i.exec(timingStr);
  const jevMatch = /\bjev=(\d+)ms\b/i.exec(timingStr);
  const modelMatch = /\bmodel=([^·\n]+)/i.exec(timingStr);
  return {
    genMs: genMatch ? Number(genMatch[1]) : null,
    jevMs: jevMatch ? Number(jevMatch[1]) : null,
    model: modelMatch ? cleanModelOrNull(modelMatch[1]) : null,
  };
}

function hasRelaySignal(relayObj, source = null) {
  if (relayObj && typeof relayObj === 'object') {
    if (
      nonNegIntMs(relayObj.queuedToPickedUpMs) !== null ||
      nonNegIntMs(relayObj.queued_to_picked_up_ms) !== null ||
      nonNegIntMs(relayObj.relayWaitMs) !== null ||
      nonNegIntMs(relayObj.relay_wait_ms) !== null ||
      nonNegIntMs(relayObj.relayOverheadMs) !== null ||
      nonNegIntMs(relayObj.relay_overhead_ms) !== null ||
      cleanStrOrNull(relayObj.lane) !== null
    ) {
      return true;
    }
  }
  if (source && typeof source === 'object') {
    if (
      nonNegIntMs(source.queuedToPickedUpMs) !== null ||
      nonNegIntMs(source.queued_to_picked_up_ms) !== null ||
      nonNegIntMs(source.relayWaitMs) !== null ||
      nonNegIntMs(source.relay_wait_ms) !== null ||
      nonNegIntMs(source.relayOverheadMs) !== null ||
      nonNegIntMs(source.relay_overhead_ms) !== null
    ) {
      return true;
    }
  }
  return false;
}

export function canonicalTurnPath(rawProvider, { relay = null, source = null } = {}) {
  const raw = cleanStrOrNull(rawProvider);
  const lower = raw ? raw.toLowerCase() : '';
  if (lower) {
    if (lower === 'host-relay' || lower === 'host_relay' || lower === 'relay' || lower === 'chat-relay' || lower === 'chat_relay') {
      return 'host-relay';
    }
    if (lower === 'openrouter' || lower === 'open-router' || lower === 'open_router') {
      return 'openrouter';
    }
    if (lower === 'neon-agy' || lower === 'neon_agy' || lower === 'neon' || lower === 'agy' || lower === 'host-gemini-cli' || lower === 'gemini-cli') {
      return 'neon-agy';
    }
    if (lower === 'claude-cli' || lower === 'claude_cli' || lower === 'claude-host-cli' || lower === 'host-claude-cli') {
      return 'claude-cli';
    }
    if (lower === 'vercel-ai-gateway' || lower === 'vercel_ai_gateway' || lower === 'ai-gateway' || lower === 'gateway' || lower === 'vercel') {
      return 'vercel-ai-gateway';
    }
    if (lower === 'direct' || lower === 'gemini' || lower === 'google' || lower === 'openai' || lower === 'anthropic') {
      return 'direct';
    }
    return lower;
  }
  if (hasRelaySignal(relay, source)) return 'host-relay';
  return null;
}

export function turnPathLabel(path, rawProvider = null) {
  const canonical = canonicalTurnPath(path || rawProvider);
  if (!canonical) return null;
  if (canonical === 'host-relay') return 'Host relay';
  if (canonical === 'openrouter') return 'Direct API';
  if (canonical === 'neon-agy') return 'Host Gemini CLI';
  if (canonical === 'claude-cli') return 'Host Claude CLI';
  if (canonical === 'vercel-ai-gateway') return 'Vercel AI Gateway';
  if (canonical === 'direct') {
    const rawLower = (cleanStrOrNull(rawProvider) || '').toLowerCase();
    if (rawLower === 'gemini' || rawLower === 'google') return 'Direct Gemini';
    return 'Direct';
  }
  return cleanStrOrNull(rawProvider) || canonical;
}

export function buildTurnTiming(gen, opts = {}) {
  const g = gen && typeof gen === 'object' ? gen : {};
  const o = opts && typeof opts === 'object' ? opts : {};
  const usage = g.usage && typeof g.usage === 'object'
    ? g.usage
    : (o.usage && typeof o.usage === 'object' ? o.usage : null);
  const relayObj =
    (g.relay && typeof g.relay === 'object' ? g.relay : null) ||
    (usage?.relay && typeof usage.relay === 'object' ? usage.relay : null) ||
    (g.raw?.relay && typeof g.raw.relay === 'object' ? g.raw.relay : null) ||
    (o.relay && typeof o.relay === 'object' ? o.relay : null);

  const rawProvider =
    cleanStrOrNull(g.provider) ||
    cleanStrOrNull(o.provider) ||
    cleanStrOrNull(usage?.provider) ||
    cleanStrOrNull(relayObj?.provider) ||
    null;

  const explicitPath = cleanStrOrNull(g.path) || cleanStrOrNull(o.path) || null;
  const path = canonicalTurnPath(explicitPath || rawProvider, { relay: relayObj, source: g });
  const provider = rawProvider || (path === 'host-relay' ? 'host-relay' : null);
  const pathLabel = cleanStrOrNull(g.pathLabel) || cleanStrOrNull(o.pathLabel) || turnPathLabel(path, provider);

  const lane =
    cleanStrOrNull(g.lane) ||
    cleanStrOrNull(o.lane) ||
    cleanStrOrNull(usage?.lane) ||
    cleanStrOrNull(relayObj?.lane) ||
    null;

  const model =
    cleanModelOrNull(g.model) ||
    cleanModelOrNull(o.model) ||
    cleanModelOrNull(usage?.model) ||
    cleanModelOrNull(o.telemetry?.jev?.model) ||
    cleanModelOrNull(relayObj?.model) ||
    null;

  const fallbackReason =
    cleanStrOrNull(g.fallbackReason) ||
    cleanStrOrNull(g.fallback_reason) ||
    cleanStrOrNull(o.fallbackReason) ||
    cleanStrOrNull(o.fallback_reason) ||
    cleanStrOrNull(usage?.fallbackReason) ||
    cleanStrOrNull(usage?.fallback_reason) ||
    cleanStrOrNull(relayObj?.fallbackReason) ||
    cleanStrOrNull(relayObj?.fallback_reason) ||
    null;

  const queuedToPickedUpMs = firstNonNegIntMs(
    g.queuedToPickedUpMs,
    g.queued_to_picked_up_ms,
    g.relayWaitMs,
    g.relay_wait_ms,
    relayObj?.queuedToPickedUpMs,
    relayObj?.queued_to_picked_up_ms,
    relayObj?.relayWaitMs,
    relayObj?.relay_wait_ms,
    o.queuedToPickedUpMs,
    o.queued_to_picked_up_ms,
    o.relayWaitMs,
    o.relay_wait_ms,
  );

  const modelReplyMs = firstNonNegIntMs(
    g.modelReplyMs,
    g.model_reply_ms,
    g.cliMs,
    g.cli_ms,
    relayObj?.modelReplyMs,
    relayObj?.model_reply_ms,
    relayObj?.cliMs,
    relayObj?.cli_ms,
    g.providerLatency,
    g.latency,
    g.latency_ms,
    g.latencyMs,
    g.genMs,
    usage?.latency_ms,
    usage?.latencyMs,
    o.modelReplyMs,
    o.model_reply_ms,
    o.cliMs,
    o.cli_ms,
  );

  const totalMs = firstNonNegIntMs(
    g.totalMs,
    g.total_ms,
    relayObj?.totalMs,
    relayObj?.total_ms,
    o.totalMs,
    o.total_ms,
    g.genMs,
    g.latency,
    g.latency_ms,
    g.latencyMs,
    usage?.latency_ms,
    usage?.latencyMs,
  );

  const relayOverheadMs = firstNonNegIntMs(
    g.relayOverheadMs,
    g.relay_overhead_ms,
    relayObj?.relayOverheadMs,
    relayObj?.relay_overhead_ms,
    o.relayOverheadMs,
    o.relay_overhead_ms,
  );

  const ownerWaitMs = firstNonNegIntMs(
    g.ownerWaitMs, g.owner_wait_ms, o.ownerWaitMs, o.owner_wait_ms, o.telemetry?.ownerWaitMs, o.telemetry?.owner_wait_ms,
  );
  const uiWaitMs = firstNonNegIntMs(
    g.uiWaitMs, g.ui_wait_ms, o.uiWaitMs, o.ui_wait_ms, o.telemetry?.uiWaitMs, o.telemetry?.ui_wait_ms,
  );

  const hasAny =
    path !== null || provider !== null || lane !== null || model !== null ||
    fallbackReason !== null || queuedToPickedUpMs !== null || modelReplyMs !== null ||
    totalMs !== null || relayOverheadMs !== null || ownerWaitMs !== null || uiWaitMs !== null;

  if (!hasAny) return null;

  return {
    path, pathLabel, provider, lane, model, fallbackReason,
    queuedToPickedUpMs, modelReplyMs, totalMs, relayOverheadMs,
    ...(ownerWaitMs !== null ? { ownerWaitMs } : {}),
    ...(uiWaitMs !== null ? { uiWaitMs } : {}),
  };
}

export function normalizeTurnTiming(input) {
  if (!input || typeof input !== 'object') return null;

  const speaker = cleanStrOrNull(input.speaker);
  if (speaker && /^(owner|customer|user)$/i.test(speaker)) return null;

  const tag = cleanStrOrNull(input.tag) || cleanStrOrNull(input.telemetry?.tag);
  const telemetry =
    input.telemetry && typeof input.telemetry === 'object'
      ? input.telemetry
      : ('usage' in input || 'jev' in input || 'turnTiming' in input || 'timing' in input ? input : null);

  const explicit =
    (input.turnTiming && typeof input.turnTiming === 'object' ? input.turnTiming : null) ||
    (telemetry?.turnTiming && typeof telemetry.turnTiming === 'object' ? telemetry.turnTiming : null) ||
    ('queuedToPickedUpMs' in input || 'modelReplyMs' in input || 'pathLabel' in input ? input : null);

  const isCannedTag = Boolean(tag && /^(welcome|welcome_template|canned_jev_failure)$/i.test(tag));
  if (isCannedTag && !explicit) return null;

  const usage = telemetry?.usage && typeof telemetry.usage === 'object' ? telemetry.usage : null;
  const jev = telemetry?.jev && typeof telemetry.jev === 'object' ? telemetry.jev : null;
  const parsedTiming = parseLegacyTimingString(telemetry?.timing);
  const relayObj =
    (input.relay && typeof input.relay === 'object' ? input.relay : null) ||
    (usage?.relay && typeof usage.relay === 'object' ? usage.relay : null) ||
    (telemetry?.relay && typeof telemetry.relay === 'object' ? telemetry.relay : null);

  const jevTotalMs =
    nonNegIntMs(jev?.genMs) !== null && nonNegIntMs(jev?.jevMs) !== null
      ? nonNegIntMs(jev.genMs) + nonNegIntMs(jev.jevMs)
      : (parsedTiming.genMs !== null && parsedTiming.jevMs !== null ? parsedTiming.genMs + parsedTiming.jevMs : null);

  const fallbackModelReplyMs = firstNonNegIntMs(
    input.modelReplyMs,
    input.model_reply_ms,
    input.cliMs,
    input.cli_ms,
    relayObj?.modelReplyMs,
    relayObj?.model_reply_ms,
    relayObj?.cliMs,
    relayObj?.cli_ms,
    usage?.latency_ms,
    usage?.latencyMs,
    input.latency_ms,
    input.latencyMs,
    jev?.genMs,
    parsedTiming.genMs,
  );

  const fallbackTotalMs = firstNonNegIntMs(
    input.totalMs,
    input.total_ms,
    relayObj?.totalMs,
    relayObj?.total_ms,
    jevTotalMs,
    usage?.latency_ms,
    usage?.latencyMs,
    input.latency_ms,
    input.latencyMs,
    jev?.genMs,
    parsedTiming.genMs,
  );

  const explicitOwnerWaitMs = firstNonNegIntMs(
    explicit?.ownerWaitMs, explicit?.owner_wait_ms, input.ownerWaitMs, input.owner_wait_ms,
    telemetry?.ownerWaitMs, telemetry?.owner_wait_ms,
  );
  const explicitUiWaitMs = firstNonNegIntMs(
    explicit?.uiWaitMs, explicit?.ui_wait_ms, input.uiWaitMs, input.ui_wait_ms,
    telemetry?.uiWaitMs, telemetry?.ui_wait_ms,
  );

  const merged = buildTurnTiming(
    explicit || {
      provider: input.provider,
      lane: input.lane,
      model: input.model,
      fallbackReason: input.fallbackReason ?? input.fallback_reason,
      queuedToPickedUpMs: input.queuedToPickedUpMs ?? input.queued_to_picked_up_ms ?? input.relayWaitMs ?? input.relay_wait_ms,
      modelReplyMs: fallbackModelReplyMs,
      totalMs: fallbackTotalMs,
      relayOverheadMs: input.relayOverheadMs ?? input.relay_overhead_ms,
      ownerWaitMs: explicitOwnerWaitMs,
      uiWaitMs: explicitUiWaitMs,
      relay: relayObj,
      usage,
    },
    {
      provider: usage?.provider ?? input.provider ?? relayObj?.provider ?? null,
      lane: input.lane ?? usage?.lane ?? relayObj?.lane ?? null,
      model: usage?.model ?? jev?.model ?? input.model ?? parsedTiming.model ?? null,
      fallbackReason: input.fallbackReason ?? input.fallback_reason ?? usage?.fallbackReason ?? relayObj?.fallback_reason ?? null,
      queuedToPickedUpMs: firstNonNegIntMs(
        input.queuedToPickedUpMs,
        input.queued_to_picked_up_ms,
        input.relayWaitMs,
        input.relay_wait_ms,
        relayObj?.queuedToPickedUpMs,
        relayObj?.queued_to_picked_up_ms,
        relayObj?.relayWaitMs,
        relayObj?.relay_wait_ms,
      ),
      modelReplyMs: fallbackModelReplyMs,
      totalMs: fallbackTotalMs,
      relayOverheadMs: firstNonNegIntMs(
        input.relayOverheadMs,
        input.relay_overhead_ms,
        relayObj?.relayOverheadMs,
        relayObj?.relay_overhead_ms,
      ),
      ownerWaitMs: explicitOwnerWaitMs,
      uiWaitMs: explicitUiWaitMs,
      relay: relayObj,
      usage,
      telemetry,
    },
  );

  return merged;
}

export function attachTurnTimingsToManagers(conversationManagers, sourceTurns = []) {
  if (!conversationManagers || typeof conversationManagers !== 'object') return conversationManagers;
  const mgrTurns = Array.isArray(conversationManagers.turns) ? conversationManagers.turns : null;
  if (!mgrTurns || !mgrTurns.length) return conversationManagers;

  const byTurnKey = new Map();
  const appSourceTurns = [];
  for (const row of Array.isArray(sourceTurns) ? sourceTurns : []) {
    if (!row || typeof row !== 'object') continue;
    const key = row.t ?? row.turn;
    if (key != null && !byTurnKey.has(String(key))) {
      byTurnKey.set(String(key), row);
    }
    const spk = cleanStrOrNull(row.speaker);
    if (!spk || !/^(owner|customer|user)$/i.test(spk)) {
      appSourceTurns.push(row);
    }
  }

  let changed = false;
  let appIdx = 0;
  const nextTurns = mgrTurns.map((entry) => {
    if (!entry || typeof entry !== 'object') return entry;
    const spk = cleanStrOrNull(entry.speaker);
    const isOwner = Boolean(spk && /^(owner|customer|user)$/i.test(spk));
    if (isOwner) return entry;

    const existing = normalizeTurnTiming(entry.turnTiming || entry);
    const key = entry.turn ?? entry.t;
    const byKey = key != null ? byTurnKey.get(String(key)) : null;
    const matched = byKey || appSourceTurns[appIdx] || null;
    appIdx += 1;

    const matchedTiming = normalizeTurnTiming(matched);
    let timing = existing || matchedTiming;
    if (existing && matchedTiming) {
      const nextOwnerWaitMs = existing.ownerWaitMs ?? matchedTiming.ownerWaitMs ?? null;
      const nextUiWaitMs = existing.uiWaitMs ?? matchedTiming.uiWaitMs ?? null;
      if (nextOwnerWaitMs !== (existing.ownerWaitMs ?? null) || nextUiWaitMs !== (existing.uiWaitMs ?? null)) {
        timing = {
          ...existing,
          ...(nextOwnerWaitMs !== null ? { ownerWaitMs: nextOwnerWaitMs } : {}),
          ...(nextUiWaitMs !== null ? { uiWaitMs: nextUiWaitMs } : {}),
        };
      }
    }
    const extract = entry.extract || matched?.telemetry?.extract || matched?.extract || null;
    const reply = entry.reply || matched?.telemetry?.reply || matched?.reply || null;
    const turnAdequacy = entry.turnAdequacy || matched?.turnAdequacy || null;
    const needsTiming = Boolean(timing && entry.turnTiming !== timing);
    const needsExtract = Boolean(extract && !entry.extract);
    const needsReply = Boolean(reply && !entry.reply);
    const needsAdequacy = Boolean(turnAdequacy && !entry.turnAdequacy);
    if (!needsTiming && !needsExtract && !needsReply && !needsAdequacy) return entry;
    changed = true;
    return {
      ...entry,
      ...(timing ? { turnTiming: timing } : {}),
      ...(extract ? { extract } : {}),
      ...(reply ? { reply } : {}),
      ...(turnAdequacy ? { turnAdequacy } : {}),
    };
  });

  return changed ? { ...conversationManagers, turns: nextTurns } : conversationManagers;
}

export function resolveOwnerWaitMs(turn, { prevOwnerTurn = null, record = null } = {}) {
  const uiMs = firstNonNegIntMs(
    turn?.uiWaitMs, turn?.turnTiming?.uiWaitMs, turn?.telemetry?.uiWaitMs,
    turn?.telemetry?.turnTiming?.uiWaitMs, record?.uiWaitMs,
  );
  const ownerMs = firstNonNegIntMs(
    turn?.ownerWaitMs, turn?.turnTiming?.ownerWaitMs, turn?.telemetry?.ownerWaitMs,
    turn?.telemetry?.turnTiming?.ownerWaitMs, record?.ownerWaitMs,
  );
  const parseAt = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : (v ? Date.parse(String(v)) : NaN));
  const oAt = parseAt(prevOwnerTurn?.atMs ?? prevOwnerTurn?.at);
  const aAt = parseAt(turn?.atMs ?? turn?.at);
  const deltaMs = Number.isFinite(oAt) && Number.isFinite(aAt) && aAt >= oAt ? Math.round(aAt - oAt) : null;
  const ex = record?.extract || turn?.extract || turn?.telemetry?.extract || null;
  const rp = record?.reply || turn?.reply || turn?.telemetry?.reply || null;
  const rpMs = nonNegIntMs(rp?.totalMs);
  const exMs = ex?.skipped === true ? 0 : nonNegIntMs(ex?.totalMs);
  const sumMs = rpMs !== null && exMs !== null ? exMs + rpMs : null;
  const serverMs = ownerMs ?? deltaMs ?? sumMs;
  if (uiMs !== null) return { ms: uiMs, source: 'ui', serverMs };
  if (ownerMs !== null) return { ms: ownerMs, source: 'server', serverMs: ownerMs };
  if (deltaMs !== null) return { ms: deltaMs, source: 'timestamp', serverMs: deltaMs };
  if (sumMs !== null) return { ms: sumMs, source: 'extract_plus_reply', serverMs: sumMs };
  return { ms: null, source: null, serverMs: null };
}

export function formatTimingMs(ms) {
  const value = nonNegIntMs(ms);
  if (value === null) return '—';
  if (value < 1000) return `${value} ms`;
  if (value < 60_000) return `${(value / 1000).toFixed(1)}s`;
  const mins = Math.floor(value / 60_000);
  const secs = ((value % 60_000) / 1000).toFixed(1);
  return `${mins}m ${secs}s`;
}
