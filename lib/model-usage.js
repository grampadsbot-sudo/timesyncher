// Per-role model token usage tracking for AI Scan runs (issue #291).
// Browser-safe, zero-dependency pure module shared by lib/scan-server/ and
// scan-app/. Records token counts only; prices and cost calculations live in
// host config and are never computed here.

const CHARS_PER_TOKEN = 4;

export const MODEL_USAGE_ROLES = Object.freeze({
  owner_turn_extract: 'Owner-turn extract',
  owner_turn_reply: 'Owner-turn reply',
  strong_conductor: 'Strong conductor',
  live_research: 'Live research',
  report_writer: 'Report writer',
  summary: 'Summary',
  video_script: 'Video script',
  primer_one_pager: 'Primer one-pager',
});

export const MODEL_USAGE_ROLE_ORDER = Object.freeze(Object.keys(MODEL_USAGE_ROLES));

const ROLE_ALIASES = Object.freeze({
  owner_turn_extract: 'owner_turn_extract',
  'owner-turn-extract': 'owner_turn_extract',
  'owner-turn extract': 'owner_turn_extract',
  owner_extract: 'owner_turn_extract',
  extract: 'owner_turn_extract',
  owner_turn_reply: 'owner_turn_reply',
  'owner-turn-reply': 'owner_turn_reply',
  'owner-turn reply': 'owner_turn_reply',
  owner_reply: 'owner_turn_reply',
  owner_turn: 'owner_turn_reply',
  reply: 'owner_turn_reply',
  reask: 'owner_turn_reply',
  adequacy: 'owner_turn_reply',
  system: 'owner_turn_reply',
  strong_conductor: 'strong_conductor',
  'strong-conductor': 'strong_conductor',
  'strong conductor': 'strong_conductor',
  conductor: 'strong_conductor',
  steering: 'strong_conductor',
  live_research: 'live_research',
  'live-research': 'live_research',
  'live research': 'live_research',
  primer_research: 'live_research',
  'primer-research': 'live_research',
  research: 'live_research',
  search: 'live_research',
  report_writer: 'report_writer',
  'report-writer': 'report_writer',
  'report writer': 'report_writer',
  report: 'report_writer',
  writer: 'report_writer',
  producer: 'report_writer',
  summary: 'summary',
  summary_pdf: 'summary',
  'summary-pdf': 'summary',
  two_page_summary: 'summary',
  summary_writer: 'summary',
  video_script: 'video_script',
  'video-script': 'video_script',
  'video script': 'video_script',
  video: 'video_script',
  video_writer: 'video_script',
  primer_one_pager: 'primer_one_pager',
  'primer-one-pager': 'primer_one_pager',
  'primer one-pager': 'primer_one_pager',
  primer_one_pagers: 'primer_one_pager',
  primer_cheatsheet: 'primer_one_pager',
  primer_pdf: 'primer_one_pager',
  primer_pdfs: 'primer_one_pager',
  primer_writer: 'primer_one_pager',
  one_pager: 'primer_one_pager',
  primer: 'primer_one_pager',
});

const PLACEHOLDER_MODELS = new Set(['none', 'template', 'unavailable', 'unknown']);
const BANNED_MODEL_RE = /(?:openrouter|gateway)/i;

const clean = (value) => String(value ?? '').trim();

function cleanStrOrNull(value) {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  return s || null;
}

function cleanModelOrNull(value) {
  const s = cleanStrOrNull(value);
  if (!s || PLACEHOLDER_MODELS.has(s.toLowerCase())) return null;
  return s;
}

function nonNegInt(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return Number.isSafeInteger(value) ? value : Math.round(value);
}

export function normalizeUsageRole(raw) {
  const s = clean(raw).toLowerCase();
  if (!s) return 'unknown';
  if (Object.hasOwn(ROLE_ALIASES, s)) return ROLE_ALIASES[s];
  const snake = s.replace(/[\s-]+/g, '_');
  if (Object.hasOwn(ROLE_ALIASES, snake)) return ROLE_ALIASES[snake];
  return snake;
}

export function usageRoleLabel(role) {
  const key = normalizeUsageRole(role);
  if (Object.hasOwn(MODEL_USAGE_ROLES, key)) return MODEL_USAGE_ROLES[key];
  return key.replace(/_/g, ' ');
}

export function inferModelFamily(modelId) {
  const raw = clean(modelId).toLowerCase();
  if (!raw || BANNED_MODEL_RE.test(raw)) return null;
  if (/^(?:google\/)?gemini(?:[-.\s/]|$)/i.test(raw)) return 'gemini';
  if (/^(?:anthropic\/)?claude(?:[-.\s/]|$)/i.test(raw)) return 'claude';
  if (/^(?:openai\/)?(?:gpt|o\d)(?:[-.\s/]|$)/i.test(raw)) return 'gpt';
  if (/^(?:x-ai\/)?grok(?:[-.\s/]|$)/i.test(raw)) return 'grok';
  return null;
}

export function textLengthForInput(input) {
  if (typeof input === 'string') return input.length;
  if (Array.isArray(input)) {
    let chars = 0;
    for (const item of input) {
      if (typeof item === 'string') {
        chars += item.length;
      } else if (item && typeof item === 'object') {
        if (typeof item.role === 'string') chars += item.role.length + 2;
        if (typeof item.content === 'string') chars += item.content.length;
        else if (Array.isArray(item.content)) chars += textLengthForInput(item.content);
        else if (typeof item.text === 'string') chars += item.text.length;
      }
    }
    return chars;
  }
  if (input && typeof input === 'object' && typeof input.text === 'string') return input.text.length;
  return 0;
}

export function estimateTokensFromText(input) {
  const chars = textLengthForInput(input);
  if (chars <= 0) return 0;
  return Math.max(1, Math.ceil(chars / CHARS_PER_TOKEN));
}

export function extractExtraTokenCounts(rawUsage) {
  if (!rawUsage || typeof rawUsage !== 'object') {
    return { thinkingTokens: null, cachedTokens: null };
  }
  const thinkingTokens = nonNegInt(
    rawUsage.thinkingTokens
      ?? rawUsage.thinking_tokens
      ?? rawUsage.thoughtsTokenCount
      ?? rawUsage.thoughts_token_count
      ?? rawUsage.reasoningTokens
      ?? rawUsage.reasoning_tokens
      ?? rawUsage.completion_tokens_details?.reasoning_tokens
      ?? rawUsage.output_tokens_details?.reasoning_tokens,
  );
  const cachedTokens = nonNegInt(
    rawUsage.cachedTokens
      ?? rawUsage.cached_tokens
      ?? rawUsage.cachedContentTokenCount
      ?? rawUsage.cached_content_token_count
      ?? rawUsage.cache_read_input_tokens
      ?? rawUsage.cacheReadInputTokens
      ?? rawUsage.prompt_tokens_details?.cached_tokens
      ?? rawUsage.input_tokens_details?.cached_tokens,
  );
  return { thinkingTokens, cachedTokens };
}

function extractCoreTokenCounts(rawUsage) {
  if (!rawUsage || typeof rawUsage !== 'object') {
    return { inputTokens: null, outputTokens: null, thinkingTokens: null, cachedTokens: null };
  }
  const inputTokens = nonNegInt(
    rawUsage.inputTokens
      ?? rawUsage.input_tokens
      ?? rawUsage.prompt_tokens
      ?? rawUsage.promptTokenCount,
  );
  const outputTokens = nonNegInt(
    rawUsage.outputTokens
      ?? rawUsage.output_tokens
      ?? rawUsage.completion_tokens
      ?? rawUsage.candidatesTokenCount,
  );
  const { thinkingTokens, cachedTokens } = extractExtraTokenCounts(rawUsage);
  return { inputTokens, outputTokens, thinkingTokens, cachedTokens };
}

function normalizeFamilyOrNull(family, model) {
  const raw = clean(family).toLowerCase();
  if (raw === 'gemini' || raw === 'claude' || raw === 'gpt' || raw === 'grok') return raw;
  if (raw === 'neon' || raw === 'neon-agy') return 'gemini';
  if (raw === 'codex' || raw === 'openai') return 'gpt';
  if (raw === 'anthropic') return 'claude';
  return inferModelFamily(model);
}

export function buildModelUsageCall({
  id = null,
  role = 'unknown',
  model = null,
  family = null,
  lane = null,
  provider = null,
  rawUsage = null,
  inputText = '',
  outputText = '',
  turn = null,
  at = null,
} = {}) {
  const usageObj = rawUsage && typeof rawUsage === 'object' ? rawUsage : null;
  const counts = extractCoreTokenCounts(usageObj);
  let inputTokens = counts.inputTokens;
  let outputTokens = counts.outputTokens;

  const explicitSource = clean(usageObj?.usageSource ?? usageObj?.usage_source).toLowerCase();
  let estimated = explicitSource === 'estimated' || usageObj?.estimated === true;

  if (estimated && inputTokens === 0 && outputTokens === 0 && (textLengthForInput(inputText) > 0 || textLengthForInput(outputText) > 0)) {
    inputTokens = null;
    outputTokens = null;
  }

  if (inputTokens === null) {
    inputTokens = estimateTokensFromText(inputText);
    estimated = true;
  }
  if (outputTokens === null) {
    outputTokens = estimateTokensFromText(outputText);
    estimated = true;
  }

  const resolvedModel = cleanModelOrNull(model)
    || cleanModelOrNull(usageObj?.model)
    || null;
  const resolvedFamily = normalizeFamilyOrNull(
    family || usageObj?.family || usageObj?.relay?.family,
    resolvedModel,
  );
  const resolvedLane = cleanStrOrNull(lane)
    || cleanStrOrNull(usageObj?.lane)
    || cleanStrOrNull(usageObj?.relay?.lane)
    || cleanStrOrNull(provider)
    || cleanStrOrNull(usageObj?.provider)
    || null;
  const callId = cleanStrOrNull(id);
  const turnNum = Number.isInteger(turn) && turn >= 0 ? turn : null;
  const timestamp = cleanStrOrNull(at);

  return {
    ...(callId ? { id: callId } : {}),
    role: normalizeUsageRole(role),
    model: resolvedModel,
    family: resolvedFamily,
    lane: resolvedLane,
    inputTokens,
    outputTokens,
    ...(counts.thinkingTokens !== null ? { thinkingTokens: counts.thinkingTokens } : {}),
    ...(counts.cachedTokens !== null ? { cachedTokens: counts.cachedTokens } : {}),
    usageSource: estimated ? 'estimated' : 'reported',
    ...(turnNum !== null ? { turn: turnNum } : {}),
    ...(timestamp ? { at: timestamp } : {}),
  };
}

export function normalizeModelUsageCall(raw, defaults = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const counts = extractCoreTokenCounts(raw);
  const hasAnyTokens = counts.inputTokens !== null || counts.outputTokens !== null;
  const hasInputOutputText = Boolean(raw.inputText || raw.promptText || raw.outputText || raw.replyText);
  if (!hasAnyTokens && !hasInputOutputText) return null;
  return buildModelUsageCall({
    id: raw.id ?? defaults.id ?? null,
    role: raw.role ?? defaults.role ?? 'unknown',
    model: raw.model ?? defaults.model ?? null,
    family: raw.family ?? defaults.family ?? null,
    lane: raw.lane ?? raw.relay?.lane ?? defaults.lane ?? null,
    provider: raw.provider ?? defaults.provider ?? null,
    rawUsage: raw,
    inputText: raw.inputText ?? raw.promptText ?? '',
    outputText: raw.outputText ?? raw.replyText ?? '',
    turn: raw.turn ?? defaults.turn ?? null,
    at: raw.at ?? defaults.at ?? null,
  });
}

export function appendModelUsage(existing, additions) {
  const out = [];
  const idxById = new Map();
  const push = (item) => {
    const norm = normalizeModelUsageCall(item);
    if (!norm) return;
    if (norm.id) {
      if (idxById.has(norm.id)) {
        out[idxById.get(norm.id)] = norm;
        return;
      }
      idxById.set(norm.id, out.length);
    }
    out.push(norm);
  };
  for (const item of Array.isArray(existing) ? existing : []) push(item);
  for (const item of Array.isArray(additions) ? additions : (additions ? [additions] : [])) push(item);
  return out;
}

export function mergeModelUsage(freshList, mineList) {
  const out = [];
  const idxById = new Map();
  const seenKey = new Set();
  const add = (item, preferNew) => {
    const norm = normalizeModelUsageCall(item);
    if (!norm) return;
    if (norm.id) {
      if (idxById.has(norm.id)) {
        if (preferNew) out[idxById.get(norm.id)] = norm;
        return;
      }
      idxById.set(norm.id, out.length);
      out.push(norm);
      return;
    }
    const sig = JSON.stringify([norm.role, norm.model, norm.lane, norm.inputTokens, norm.outputTokens, norm.turn ?? null, norm.at ?? null]);
    if (seenKey.has(sig)) return;
    seenKey.add(sig);
    out.push(norm);
  };
  for (const item of Array.isArray(freshList) ? freshList : []) add(item, false);
  for (const item of Array.isArray(mineList) ? mineList : []) add(item, false);
  return out;
}

function extractRawCallsArray(container) {
  if (Array.isArray(container)) return container;
  if (container && typeof container === 'object' && Array.isArray(container.calls)) return container.calls;
  return [];
}

export function collectRunModelUsage(state, { explicit = null, writerTelemetry = null } = {}) {
  const collected = [];
  const seenIds = new Set();
  const addCall = (raw, defaults = {}) => {
    const norm = normalizeModelUsageCall(raw, defaults);
    if (!norm) return;
    if (norm.id) {
      if (seenIds.has(norm.id)) return;
      seenIds.add(norm.id);
    }
    collected.push(norm);
  };

  // 1. Explicit/saved per-call modelUsage list (primary source of truth).
  for (const entry of extractRawCallsArray(explicit?.modelUsage)) addCall(entry);
  for (const entry of extractRawCallsArray(state?.modelUsage)) addCall(entry);

  // 2. Owner-turn calls attached to chat/dialog turns (if not already in state.modelUsage).
  const turns = Array.isArray(state?.chat?.turns) && state.chat.turns.length
    ? state.chat.turns
    : (Array.isArray(explicit?.dialog?.turns) ? explicit.dialog.turns : (Array.isArray(state?.dialog?.turns) ? state.dialog.turns : []));
  for (let i = 0; i < turns.length; i += 1) {
    const turn = turns[i];
    if (!turn || typeof turn !== 'object') continue;
    const tNum = Number.isInteger(turn.t) ? turn.t : null;
    const perTurnCalls = Array.isArray(turn.telemetry?.modelUsageCalls) ? turn.telemetry.modelUsageCalls : [];
    for (let j = 0; j < perTurnCalls.length; j += 1) {
      addCall(perTurnCalls[j], {
        id: perTurnCalls[j]?.id || (tNum !== null ? `turn-${tNum}-call-${j}` : null),
        turn: tNum,
        at: turn.at || null,
      });
    }
  }

  // 3. Strong conductor jobs (if not already in state.modelUsage).
  const steeringJobs = Array.isArray(state?.steering?.jobs)
    ? state.steering.jobs
    : (Array.isArray(explicit?.steering?.jobs) ? explicit.steering.jobs : []);
  for (const job of steeringJobs) {
    if (!job?.usage || typeof job.usage !== 'object') continue;
    addCall(job.usage, {
      id: job.jobId ? `conductor:${job.jobId}` : null,
      role: 'strong_conductor',
      model: job.model || null,
      family: job.family || null,
      lane: job.lane || job.provider || null,
      at: job.finishedAt || null,
    });
  }

  // 4. Live research passes & Primer research modules (if not already in state.modelUsage).
  const lrPasses = Array.isArray(state?.liveResearch?.passes) ? state.liveResearch.passes : [];
  for (const pass of lrPasses) {
    if (!pass?.usage || typeof pass.usage !== 'object') continue;
    addCall(pass.usage, {
      id: pass.jobId ? `research:${pass.jobId}` : (pass.id ? `research:${pass.id}` : null),
      role: 'live_research',
      model: pass.model || null,
      family: pass.family || null,
      lane: pass.lane || pass.backend || null,
      at: pass.finishedAt || null,
    });
  }
  const prModules = state?.primerResearch?.modules && typeof state.primerResearch.modules === 'object'
    ? Object.values(state.primerResearch.modules)
    : [];
  for (const mod of prModules) {
    if (!mod?.usage || typeof mod.usage !== 'object') continue;
    addCall(mod.usage, {
      id: mod.jobId ? `research:${mod.jobId}` : null,
      role: 'live_research',
      model: mod.model || null,
      family: mod.family || null,
      lane: mod.lane || mod.backend || null,
      at: mod.finishedAt || null,
    });
  }

  // 5. Writer arms (if not already in state.modelUsage).
  const arms = state?.prepare?.writer?.arms && typeof state.prepare.writer.arms === 'object'
    ? Object.values(state.prepare.writer.arms)
    : [];
  for (const arm of arms) {
    if (!arm || typeof arm !== 'object') continue;
    const armCalls = Array.isArray(arm.modelUsage) ? arm.modelUsage : [];
    if (armCalls.length) {
      for (let idx = 0; idx < armCalls.length; idx += 1) {
        const entry = armCalls[idx];
        const role = normalizeUsageRole(entry?.role || 'report_writer');
        addCall(entry, {
          id: entry?.id || (arm.jobId ? `writer:${arm.jobId}:${role}:${idx}` : null),
          role,
          model: arm.model || null,
          family: arm.family || null,
          lane: arm.lane || null,
          at: arm.producedAt || null,
        });
      }
    } else if (arm.usage && typeof arm.usage === 'object') {
      addCall(arm.usage, {
        id: arm.jobId ? `writer:${arm.jobId}:report_writer:0` : null,
        role: 'report_writer',
        model: arm.model || null,
        family: arm.family || null,
        lane: arm.lane || null,
        at: arm.producedAt || null,
      });
    }
  }

  // 6. Fallback to normalized writerTelemetry only if no writer calls were recorded yet.
  const hasWriterCall = collected.some((c) => ['report_writer', 'summary', 'video_script', 'primer_one_pager'].includes(c.role));
  if (!hasWriterCall && Array.isArray(writerTelemetry)) {
    for (let i = 0; i < writerTelemetry.length; i += 1) {
      const w = writerTelemetry[i];
      if (!w || typeof w !== 'object') continue;
      if (w.input_tokens == null && w.output_tokens == null) continue;
      addCall({
        input_tokens: w.input_tokens ?? 0,
        output_tokens: w.output_tokens ?? 0,
        ...(w.thinking_tokens != null ? { thinking_tokens: w.thinking_tokens } : {}),
        ...(w.cached_tokens != null ? { cached_tokens: w.cached_tokens } : {}),
        ...(w.usageSource ? { usageSource: w.usageSource } : {}),
      }, {
        id: w.jobId ? `writer:${w.jobId}:report_writer:0` : `writer-telemetry:${w.arm || i}`,
        role: 'report_writer',
        model: w.model || null,
        family: w.family || null,
        lane: w.lane || null,
      });
    }
  }

  return collected;
}
