// Pure, zero-dependency, data-driven goal configuration engine for shared
// Conversation Managers across apps.
// Zero network calls, zero environment reads, zero hard-coded app/vertical names.

export function deepFreeze(value) {
  if (!value || typeof value !== 'object') return value;
  for (const child of Object.values(value)) {
    deepFreeze(child);
  }
  return Object.freeze(value);
}

export function normalizeConfigGoalEntry(raw, bucket, source) {
  const runtimeRaw = Array.isArray(raw?.runtime_goals)
    ? raw.runtime_goals
    : Array.isArray(raw?.runtimeGoals)
      ? raw.runtimeGoals
      : [];
  const fieldsRaw = Array.isArray(raw?.fields) ? raw.fields : [];
  const liveHint = raw?.live_research_hint ?? raw?.liveResearchHint ?? null;
  const entry = {
    id: String(raw.id),
    bucket: String(bucket),
    source: String(source),
    goal: String(raw.goal || raw.label || raw.id),
    hint: String(raw.hint || raw.goal || raw.label || raw.id),
    liveResearchHint: liveHint ? String(liveHint) : null,
    runtimeGoals: Object.freeze([...runtimeRaw]),
    fields: Object.freeze([...fieldsRaw]),
  };
  if (typeof raw?.priority === 'number' && Number.isFinite(raw.priority)) {
    entry.priority = raw.priority;
  }
  return Object.freeze(entry);
}

function defaultResolvePackIds(context) {
  if (!context || typeof context !== 'object') return [];
  if (Array.isArray(context.packIds)) {
    return context.packIds.map((v) => String(v || '').trim()).filter(Boolean);
  }
  if (typeof context.packId === 'string' && context.packId.trim()) {
    return [context.packId.trim()];
  }
  return [];
}

function defaultTextValue(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'object' && !Array.isArray(value)) {
    if (value.none || value.unsure) return '';
    return typeof value.value === 'string' ? value.value.trim() : '';
  }
  return '';
}

function defaultResolveMatchText(context) {
  if (typeof context === 'string') {
    const s = context.trim();
    return s ? [s] : [];
  }
  if (!context || typeof context !== 'object') return [];
  const out = [];
  for (const [k, v] of Object.entries(context)) {
    if (k === 'goalOverrides' || k === 'midRunGoals') continue;
    const text = defaultTextValue(v);
    if (text) out.push(text);
  }
  return out;
}

function toStringArray(value) {
  if (Array.isArray(value)) {
    return value.map((v) => String(v || '').trim()).filter(Boolean);
  }
  if (typeof value === 'string' && value.trim()) {
    return [value.trim()];
  }
  return [];
}

function extractAdjustments(context, explicit = null) {
  const ctxObj = context && typeof context === 'object' ? context : null;
  const expObj = explicit && typeof explicit === 'object' ? explicit : null;

  const hasExplicitWrapper = Boolean(
    expObj && (
      Object.prototype.hasOwnProperty.call(expObj, 'goalOverrides') ||
      Object.prototype.hasOwnProperty.call(expObj, 'midRunGoals')
    ),
  );

  const rawOverrides = hasExplicitWrapper
    ? (expObj.goalOverrides && typeof expObj.goalOverrides === 'object' ? expObj.goalOverrides : {})
    : (expObj || (ctxObj?.goalOverrides && typeof ctxObj.goalOverrides === 'object' ? ctxObj.goalOverrides : null));

  const rawMidRunList = [
    ...(Array.isArray(ctxObj?.midRunGoals) ? ctxObj.midRunGoals : []),
    ...(Array.isArray(expObj?.midRunGoals) ? expObj.midRunGoals : []),
    ...(Array.isArray(rawOverrides?.addGoals) ? rawOverrides.addGoals : []),
    ...(Array.isArray(rawOverrides?.addedGoals) ? rawOverrides.addedGoals : []),
    ...(Array.isArray(rawOverrides?.midRunGoals) ? rawOverrides.midRunGoals : []),
  ].filter((g) => g && typeof g === 'object' && g.id);

  const hasOverlayOverride = Boolean(
    rawOverrides && (
      (Object.prototype.hasOwnProperty.call(rawOverrides, 'overlay') && rawOverrides.overlay !== undefined) ||
      (Object.prototype.hasOwnProperty.call(rawOverrides, 'vertical') && rawOverrides.vertical !== undefined)
    ),
  );
  const overlayOverride = hasOverlayOverride
    ? (rawOverrides.overlay !== undefined ? rawOverrides.overlay : rawOverrides.vertical)
    : undefined;

  const pauseIds = [
    ...toStringArray(rawOverrides?.pauseGoalIds),
    ...toStringArray(rawOverrides?.pausedGoalIds),
    ...toStringArray(rawOverrides?.paused),
  ];

  const prioritizeIds = [
    ...toStringArray(rawOverrides?.prioritizeGoalIds),
    ...toStringArray(rawOverrides?.priorityGoalIds),
    ...toStringArray(rawOverrides?.prioritized),
  ];

  const goalPatches =
    rawOverrides?.goals && typeof rawOverrides.goals === 'object' && !Array.isArray(rawOverrides.goals)
      ? rawOverrides.goals
      : null;

  if (goalPatches) {
    for (const [gid, patch] of Object.entries(goalPatches)) {
      if (!patch || typeof patch !== 'object') continue;
      if (patch.paused === true && !pauseIds.includes(gid)) pauseIds.push(gid);
      if (
        (patch.prioritized === true || (typeof patch.priority === 'number' && patch.priority > 0)) &&
        !prioritizeIds.includes(gid)
      ) {
        prioritizeIds.push(gid);
      }
    }
  }

  const dedupPause = [...new Set(pauseIds)];
  const dedupPrioritize = [...new Set(prioritizeIds)];
  const hasAdjustments = Boolean(
    hasOverlayOverride ||
    dedupPause.length > 0 ||
    dedupPrioritize.length > 0 ||
    rawMidRunList.length > 0 ||
    (goalPatches && Object.keys(goalPatches).length > 0),
  );

  return {
    hasAdjustments,
    hasOverlayOverride,
    overlayOverride,
    pauseIds: dedupPause,
    prioritizeIds: dedupPrioritize,
    midRunGoals: rawMidRunList,
    goalPatches,
  };
}

function applyGoalPatch(goal, patch) {
  if (!patch || typeof patch !== 'object') return goal;
  const next = {
    ...goal,
    ...(patch.goal ? { goal: String(patch.goal) } : {}),
    ...(patch.hint ? { hint: String(patch.hint) } : {}),
    ...(patch.liveResearchHint !== undefined || patch.live_research_hint !== undefined
      ? { liveResearchHint: (patch.liveResearchHint ?? patch.live_research_hint) ? String(patch.liveResearchHint ?? patch.live_research_hint) : null }
      : {}),
    ...(Array.isArray(patch.fields) ? { fields: Object.freeze([...patch.fields]) } : {}),
    ...(Array.isArray(patch.runtimeGoals || patch.runtime_goals)
      ? { runtimeGoals: Object.freeze([...(patch.runtimeGoals || patch.runtime_goals)]) }
      : {}),
    ...(typeof patch.priority === 'number' && Number.isFinite(patch.priority) ? { priority: patch.priority } : {}),
  };
  return Object.freeze(next);
}

function orderByPriority(goals, prioritizeIds) {
  if (!prioritizeIds.length || goals.length <= 1) return goals;
  const rank = new Map(prioritizeIds.map((id, i) => [id, i]));
  return [...goals].sort((a, b) => {
    const ra = rank.has(a.id) ? rank.get(a.id) : Number.POSITIVE_INFINITY;
    const rb = rank.has(b.id) ? rank.get(b.id) : Number.POSITIVE_INFINITY;
    if (ra !== rb) return ra - rb;
    const pa = typeof a.priority === 'number' ? a.priority : 0;
    const pb = typeof b.priority === 'number' ? b.priority : 0;
    return pb - pa;
  });
}

function scoreGoal(goal, { primaryField, companionFields, activeGoalId, prioritizeRank }) {
  let score = 0;
  if (primaryField) {
    const fieldIdx = goal.fields.indexOf(primaryField);
    if (fieldIdx >= 0) {
      score += 100 + Math.max(0, 10 - fieldIdx);
    }
  }
  for (const field of companionFields) {
    if (goal.fields.includes(field)) {
      score += 20;
    }
  }
  if (activeGoalId) {
    const runtimeIdx = goal.runtimeGoals.indexOf(activeGoalId);
    if (runtimeIdx >= 0) {
      score += 30 + Math.max(0, 5 - runtimeIdx);
    } else if (goal.id === activeGoalId) {
      score += 36;
    }
  }
  if (score > 0 && prioritizeRank && prioritizeRank.has(goal.id)) {
    score += 50 + Math.max(0, 10 - prioritizeRank.get(goal.id));
  }
  if (score > 0 && typeof goal.priority === 'number' && goal.priority > 0) {
    score += Math.min(40, goal.priority);
  }
  return score;
}

function pickTopGoal(goals, matchCtx) {
  let best = null;
  let bestScore = 0;
  for (const goal of goals) {
    const score = scoreGoal(goal, matchCtx);
    if (score > bestScore) {
      best = goal;
      bestScore = score;
    }
  }
  return best;
}

function guidanceSentenceFor(goal, liveResearch) {
  if (!goal) return '';
  return liveResearch && goal.liveResearchHint ? goal.liveResearchHint : goal.hint;
}

export function createGoalConfigResolver(
  rawConfig,
  {
    resolveMatchText = defaultResolveMatchText,
    resolvePackIds = defaultResolvePackIds,
  } = {},
) {
  const GOAL_CONFIG = deepFreeze(structuredClone(rawConfig || {}));
  const rawBuckets = GOAL_CONFIG.core_buckets || {};
  const rawOverlays = GOAL_CONFIG.vertical_overlays || GOAL_CONFIG.overlays || {};
  const BUCKET_IDS = Object.freeze(Object.keys(rawBuckets));
  const OVERLAY_IDS = Object.freeze(Object.keys(rawOverlays));

  const COMPILED_OVERLAY_MATCHERS = Object.freeze(
    OVERLAY_IDS.map((overlayId) => {
      const overlay = rawOverlays[overlayId];
      const match = overlay?.match || {};
      const packsSrc = Array.isArray(match.industry_packs)
        ? match.industry_packs
        : Array.isArray(match.packs)
          ? match.packs
          : [];
      const packs = Object.freeze([...packsSrc]);
      const patterns = Object.freeze(
        (Array.isArray(match.patterns) ? match.patterns : []).map((src) =>
          src instanceof RegExp ? src : new RegExp(src, 'i'),
        ),
      );
      return Object.freeze({ overlayId, packs, patterns });
    }),
  );

  function buildResolvedConfig(overlayId, adjustments = null) {
    const overlay = overlayId ? rawOverlays[overlayId] || null : null;
    const resolvedOverlay = overlay ? overlayId : null;
    const hasAdj = Boolean(adjustments?.hasAdjustments);
    const pauseSet = new Set(hasAdj ? adjustments.pauseIds : []);
    const prioritizeIds = hasAdj ? adjustments.prioritizeIds : [];
    const goalPatches = hasAdj ? adjustments.goalPatches : null;

    const midRunByBucket = new Map();
    const allMidRunGoals = [];
    if (hasAdj && adjustments.midRunGoals.length) {
      const seenMidRun = new Set();
      const defaultBucket = BUCKET_IDS[0] || 'custom';
      for (const raw of adjustments.midRunGoals) {
        const id = String(raw.id || '').trim();
        if (!id || seenMidRun.has(id) || pauseSet.has(id)) continue;
        seenMidRun.add(id);
        const bucketId = String(raw.bucket || defaultBucket).trim() || defaultBucket;
        let entry = normalizeConfigGoalEntry(raw, bucketId, raw.source || 'mid_run');
        if (goalPatches?.[id]) entry = applyGoalPatch(entry, goalPatches[id]);
        if (!midRunByBucket.has(bucketId)) midRunByBucket.set(bucketId, []);
        midRunByBucket.get(bucketId).push(entry);
        allMidRunGoals.push(entry);
      }
    }

    const bucketOrder = [...BUCKET_IDS];
    for (const dynamicBucket of midRunByBucket.keys()) {
      if (!bucketOrder.includes(dynamicBucket)) bucketOrder.push(dynamicBucket);
    }

    const buckets = [];
    const coreGoals = [];
    const overlayGoals = [];

    for (const bucketId of bucketOrder) {
      const bucketDef = rawBuckets[bucketId];
      let bucketCore = (bucketDef?.goals || [])
        .map((g) => normalizeConfigGoalEntry(g, bucketId, 'core'))
        .filter((g) => !pauseSet.has(g.id))
        .map((g) => (goalPatches?.[g.id] ? applyGoalPatch(g, goalPatches[g.id]) : g));
      let bucketOverlay = overlay
        ? (overlay.buckets?.[bucketId] || [])
            .map((g) => normalizeConfigGoalEntry(g, bucketId, resolvedOverlay))
            .filter((g) => !pauseSet.has(g.id))
            .map((g) => (goalPatches?.[g.id] ? applyGoalPatch(g, goalPatches[g.id]) : g))
        : [];
      let bucketMidRun = midRunByBucket.get(bucketId) || [];

      if (prioritizeIds.length) {
        bucketCore = orderByPriority(bucketCore, prioritizeIds);
        bucketOverlay = orderByPriority(bucketOverlay, prioritizeIds);
        bucketMidRun = orderByPriority(bucketMidRun, prioritizeIds);
      }

      coreGoals.push(...bucketCore);
      overlayGoals.push(...bucketOverlay);

      const combinedBucketGoals = prioritizeIds.length
        ? orderByPriority([...bucketCore, ...bucketOverlay, ...bucketMidRun], prioritizeIds)
        : [...bucketCore, ...bucketOverlay, ...bucketMidRun];

      const bucketObj = {
        id: bucketId,
        label: String(bucketDef?.label || bucketId),
        coreGoals: Object.freeze(bucketCore),
        overlayGoals: Object.freeze(bucketOverlay),
        ...(bucketMidRun.length ? { midRunGoals: Object.freeze(bucketMidRun) } : {}),
        goals: Object.freeze(combinedBucketGoals),
      };
      buckets.push(Object.freeze(bucketObj));
    }

    const orderedCore = prioritizeIds.length ? orderByPriority(coreGoals, prioritizeIds) : coreGoals;
    const orderedOverlay = prioritizeIds.length ? orderByPriority(overlayGoals, prioritizeIds) : overlayGoals;
    const orderedMidRun = prioritizeIds.length ? orderByPriority(allMidRunGoals, prioritizeIds) : allMidRunGoals;
    const frozenCore = Object.freeze(orderedCore);
    const frozenOverlay = Object.freeze(orderedOverlay);
    const frozenMidRun = Object.freeze(orderedMidRun);
    const frozenBuckets = Object.freeze(bucketOrder);
    const allCombined = prioritizeIds.length
      ? orderByPriority([...frozenCore, ...frozenOverlay, ...frozenMidRun], prioritizeIds)
      : [...frozenCore, ...frozenOverlay, ...frozenMidRun];

    const summary = Object.freeze({
      version: GOAL_CONFIG.version,
      vertical: resolvedOverlay,
      buckets: frozenBuckets,
      coreCount: frozenCore.length,
      overlayCount: frozenOverlay.length,
      overlayIds: Object.freeze(frozenOverlay.map((g) => g.id)),
      ...(frozenMidRun.length
        ? { midRunCount: frozenMidRun.length, midRunIds: Object.freeze(frozenMidRun.map((g) => g.id)) }
        : {}),
      ...(pauseSet.size ? { pausedGoalIds: Object.freeze([...pauseSet]) } : {}),
      ...(prioritizeIds.length ? { prioritizedGoalIds: Object.freeze([...prioritizeIds]) } : {}),
      ...(hasAdj && adjustments.hasOverlayOverride ? { overlayOverride: resolvedOverlay } : {}),
    });

    const result = {
      version: GOAL_CONFIG.version,
      approvedAt: GOAL_CONFIG.approved_at || null,
      northStar: GOAL_CONFIG.north_star,
      vertical: resolvedOverlay,
      verticalLabel: overlay ? String(overlay.label || resolvedOverlay) : null,
      buckets: Object.freeze(buckets),
      coreGoals: frozenCore,
      overlayGoals: frozenOverlay,
      allGoals: Object.freeze(allCombined),
      summary,
      ...(frozenMidRun.length ? { midRunGoals: frozenMidRun } : {}),
      ...(pauseSet.size ? { pausedGoalIds: Object.freeze([...pauseSet]) } : {}),
      ...(prioritizeIds.length ? { prioritizedGoalIds: Object.freeze([...prioritizeIds]) } : {}),
    };

    return Object.freeze(result);
  }

  const RESOLVED_CACHE = Object.freeze(
    Object.fromEntries([
      ['__none__', buildResolvedConfig(null)],
      ...OVERLAY_IDS.map((id) => [id, buildResolvedConfig(id)]),
    ]),
  );

  function loadGoalConfig() {
    return GOAL_CONFIG;
  }

  function resolveOverlayId(context, overrides = null) {
    const adj = extractAdjustments(context, overrides);
    if (adj.hasOverlayOverride) {
      const requested = adj.overlayOverride ? String(adj.overlayOverride).trim() : null;
      return requested && rawOverlays[requested] ? requested : null;
    }
    if (context == null) return null;
    if (typeof context !== 'object' && typeof context !== 'string') return null;

    const packIds = toStringArray(resolvePackIds(context));
    if (packIds.length) {
      const byPack = COMPILED_OVERLAY_MATCHERS.find((m) =>
        packIds.some((pid) => m.packs.includes(pid)),
      );
      if (byPack) return byPack.overlayId;
    }

    const probes = toStringArray(resolveMatchText(context));
    if (!probes.length) return null;

    for (const text of probes) {
      for (const matcher of COMPILED_OVERLAY_MATCHERS) {
        if (matcher.patterns.some((re) => re.test(text))) {
          return matcher.overlayId;
        }
      }
    }
    return null;
  }

  function resolveActiveGoalConfig(context, overrides = null) {
    const adj = extractAdjustments(context, overrides);
    const overlayId = resolveOverlayId(context, overrides);
    if (!adj.hasAdjustments) {
      return RESOLVED_CACHE[overlayId || '__none__'] || RESOLVED_CACHE.__none__;
    }
    return buildResolvedConfig(overlayId, adj);
  }

  function selectGoalGuidanceForTurn({
    context = undefined,
    intake = null,
    primaryField = null,
    combinedFields = [],
    activeGoalId = null,
    liveResearch = false,
    goalOverrides = null,
    midRunGoals = null,
  } = {}) {
    const ctx = context !== undefined ? context : intake;
    const explicitAdj =
      goalOverrides !== null || midRunGoals !== null
        ? { goalOverrides, midRunGoals }
        : null;
    const active = resolveActiveGoalConfig(ctx, explicitAdj);
    const primary = primaryField ? String(primaryField).trim() : null;
    const combined = Array.isArray(combinedFields)
      ? combinedFields.map((f) => String(f || '').trim()).filter(Boolean)
      : [];
    const companionFields = combined.filter((f) => f !== primary);
    const runtimeGoalId = activeGoalId ? String(activeGoalId).trim() : null;
    const hasMidRun = Array.isArray(active.midRunGoals) && active.midRunGoals.length > 0;

    if (!primary && !companionFields.length && !runtimeGoalId) {
      return Object.freeze({
        vertical: active.vertical,
        coreGoal: null,
        overlayGoal: null,
        ...(hasMidRun ? { midRunGoal: null } : {}),
        sentences: Object.freeze([]),
        text: '',
      });
    }

    const prioritizeRank = Array.isArray(active.prioritizedGoalIds) && active.prioritizedGoalIds.length
      ? new Map(active.prioritizedGoalIds.map((id, i) => [id, i]))
      : null;
    const matchCtx = { primaryField: primary, companionFields, activeGoalId: runtimeGoalId, prioritizeRank };
    const coreGoal = pickTopGoal(active.coreGoals, matchCtx);
    const overlayGoal = active.overlayGoals.length ? pickTopGoal(active.overlayGoals, matchCtx) : null;
    const midRunGoal = hasMidRun ? pickTopGoal(active.midRunGoals, matchCtx) : null;

    const sentences = [];
    const pushSentence = (s) => {
      if (s && !sentences.includes(s)) sentences.push(s);
    };
    pushSentence(guidanceSentenceFor(coreGoal, Boolean(liveResearch)));
    pushSentence(guidanceSentenceFor(overlayGoal, Boolean(liveResearch)));
    pushSentence(guidanceSentenceFor(midRunGoal, Boolean(liveResearch)));

    return Object.freeze({
      vertical: active.vertical,
      coreGoal: coreGoal
        ? Object.freeze({ id: coreGoal.id, bucket: coreGoal.bucket, goal: coreGoal.goal })
        : null,
      overlayGoal: overlayGoal
        ? Object.freeze({ id: overlayGoal.id, bucket: overlayGoal.bucket, goal: overlayGoal.goal })
        : null,
      ...(hasMidRun
        ? {
            midRunGoal: midRunGoal
              ? Object.freeze({ id: midRunGoal.id, bucket: midRunGoal.bucket, goal: midRunGoal.goal })
              : null,
          }
        : {}),
      sentences: Object.freeze(sentences),
      text: sentences.join(' '),
    });
  }

  return Object.freeze({
    loadGoalConfig,
    resolveOverlayId,
    resolveVerticalOverlayId: resolveOverlayId,
    resolveActiveGoalConfig,
    selectGoalGuidanceForTurn,
  });
}
