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

export function defaultResolvePackIds(context) {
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

export function defaultResolveMatchText(context) {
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

export function toStringArray(value) {
  if (Array.isArray(value)) {
    return value.map((v) => String(v || '').trim()).filter(Boolean);
  }
  if (typeof value === 'string' && value.trim()) {
    return [value.trim()];
  }
  return [];
}

export function extractAdjustments(context, explicit = null) {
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

export function applyGoalPatch(goal, patch) {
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

export function orderByPriority(goals, prioritizeIds) {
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

export function pickTopGoal(goals, matchCtx) {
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

export function guidanceSentenceFor(goal, liveResearch) {
  if (!goal) return '';
  return liveResearch && goal.liveResearchHint ? goal.liveResearchHint : goal.hint;
}
