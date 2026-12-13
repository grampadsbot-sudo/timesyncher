import {
  applyGoalPatch,
  deepFreeze,
  defaultResolveMatchText,
  defaultResolvePackIds,
  extractAdjustments,
  guidanceSentenceFor,
  normalizeConfigGoalEntry,
  orderByPriority,
  pickTopGoal,
  toStringArray,
} from './goal-config-helpers.js';

export { deepFreeze, normalizeConfigGoalEntry } from './goal-config-helpers.js';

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
