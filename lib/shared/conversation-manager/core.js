import {
  goalCountsAsDone,
  normalizeGoalEntry,
  normalizeOpenThreads,
} from './primitives.js';

export {
  GOAL_STATUSES,
  THREAD_STATUSES,
  clipText,
  isManagerEnabled,
  goalCountsAsDone,
  normalizeGoalEntry,
  buildOpenThread,
  normalizeOpenThreads,
  isExplicitStopPhrase,
  isPureStopPhrase,
} from './primitives.js';

export {
  buildGenericAppManagerSnapshot,
  sanitizeCustomerManagerState,
  buildGenericCustomerManagerSnapshot,
  buildGenericManagerTimeline,
} from './snapshots.js';

function toIdList(val) {
  if (Array.isArray(val)) return val.map((v) => String(v || '').trim()).filter(Boolean);
  if (typeof val === 'string' && val.trim()) return [val.trim()];
  return [];
}

export function selectNextGoalGap({
  goals = [],
  missingFields = [],
  deferredFields = [],
  openThreads = [],
  goalFieldMap = {},
  goalOrder = null,
  engagement = null,
  goalOverrides = null,
  midRunGoals = null,
  skipGoalIds = [],
  deprioritizeFields = [],
  preferInProgress = true,
  prerequisites = null,
} = {}) {
  if (engagement?.shouldMoveToReadback || engagement?.wantsToStop) {
    return {
      goal: null,
      goalId: null,
      field: null,
      thread: null,
      reason: 'wrap_up',
      stopRecommended: true,
    };
  }

  const overrides = goalOverrides && typeof goalOverrides === 'object' ? goalOverrides : {};
  const pauseSet = new Set([
    ...toIdList(overrides.pauseGoalIds),
    ...toIdList(overrides.pausedGoalIds),
    ...toIdList(overrides.paused),
    ...toIdList(skipGoalIds),
  ]);
  const prioritizeIds = [
    ...new Set([
      ...toIdList(overrides.prioritizeGoalIds),
      ...toIdList(overrides.priorityGoalIds),
      ...toIdList(overrides.prioritized),
    ]),
  ];
  const goalPatches =
    overrides.goals && typeof overrides.goals === 'object' && !Array.isArray(overrides.goals)
      ? overrides.goals
      : null;
  if (goalPatches) {
    for (const [gid, patch] of Object.entries(goalPatches)) {
      if (!patch || typeof patch !== 'object') continue;
      if (patch.paused === true) pauseSet.add(gid);
      if (
        (patch.prioritized === true || (typeof patch.priority === 'number' && patch.priority > 0)) &&
        !prioritizeIds.includes(gid)
      ) {
        prioritizeIds.push(gid);
      }
    }
  }

  const normalizedGoals = [];
  const seenIds = new Set();
  const pushGoal = (raw) => {
    const g = normalizeGoalEntry(raw);
    if (!g || !g.id || seenIds.has(g.id)) return;
    seenIds.add(g.id);
    if (g.paused === true) pauseSet.add(g.id);
    normalizedGoals.push(g);
  };

  for (const raw of Array.isArray(goals) ? goals : []) pushGoal(raw);
  const addedRaw = [
    ...(Array.isArray(midRunGoals) ? midRunGoals : []),
    ...(Array.isArray(overrides.addGoals) ? overrides.addGoals : []),
    ...(Array.isArray(overrides.addedGoals) ? overrides.addedGoals : []),
    ...(Array.isArray(overrides.midRunGoals) ? overrides.midRunGoals : []),
  ];
  for (const raw of addedRaw) pushGoal(raw);

  const effectiveFieldMap = { ...(goalFieldMap && typeof goalFieldMap === 'object' ? goalFieldMap : {}) };
  for (const g of normalizedGoals) {
    if (Array.isArray(g.fields) && g.fields.length && !effectiveFieldMap[g.id]) {
      effectiveFieldMap[g.id] = g.fields;
    }
  }

  const prioritizeRank = new Map(prioritizeIds.map((id, i) => [id, i]));
  const explicitOrder = Array.isArray(goalOrder) && goalOrder.length
    ? new Map(goalOrder.map((id, i) => [String(id), i]))
    : null;

  const activeGoals = normalizedGoals
    .filter((g) => !pauseSet.has(g.id) && !goalCountsAsDone(g))
    .map((g, index) => ({ g, index }))
    .sort((a, b) => {
      const pa = prioritizeRank.has(a.g.id) ? prioritizeRank.get(a.g.id) : Number.POSITIVE_INFINITY;
      const pb = prioritizeRank.has(b.g.id) ? prioritizeRank.get(b.g.id) : Number.POSITIVE_INFINITY;
      if (pa !== pb) return pa - pb;
      if (explicitOrder) {
        const oa = explicitOrder.has(a.g.id) ? explicitOrder.get(a.g.id) : Number.POSITIVE_INFINITY;
        const ob = explicitOrder.has(b.g.id) ? explicitOrder.get(b.g.id) : Number.POSITIVE_INFINITY;
        if (oa !== ob) return oa - ob;
      }
      const ga = typeof a.g.priority === 'number' ? a.g.priority : 0;
      const gb = typeof b.g.priority === 'number' ? b.g.priority : 0;
      if (ga !== gb) return gb - ga;
      return a.index - b.index;
    })
    .map(({ g }) => g);

  const missingList = Array.isArray(missingFields)
    ? missingFields.map((f) => String(f || '').trim()).filter(Boolean)
    : [];
  const deferredSet = new Set(toIdList(deferredFields));
  const deprioritizeSet = new Set(toIdList(deprioritizeFields));
  const fresh = missingList.filter((f) => !deferredSet.has(f));
  const primaryPool = fresh.filter((f) => !deprioritizeSet.has(f));
  const candidatePool = primaryPool.length ? primaryPool : fresh.length ? fresh : missingList;
  const candidateSet = new Set(candidatePool);

  const normalizedThreads = normalizeOpenThreads(openThreads, { sort: true, includeResolved: false });
  const matchThreadFor = (goalId, field) => (
    normalizedThreads.find((t) => (goalId && t.goalId === goalId) || (field && t.field === field)) || null
  );

  const pickFieldForGoal = (goal) => {
    const fields = Array.isArray(effectiveFieldMap[goal.id]) ? effectiveFieldMap[goal.id] : [];
    const candidate = fields.find((f) => candidateSet.has(f)) || null;
    if (!candidate) return null;
    if (prerequisites && Array.isArray(prerequisites[candidate])) {
      const prereq = prerequisites[candidate].find((p) => candidateSet.has(p));
      if (prereq) return prereq;
    }
    return candidate;
  };

  for (const goal of activeGoals) {
    if (!prioritizeRank.has(goal.id)) continue;
    const field = pickFieldForGoal(goal);
    if (field || !candidatePool.length || !Array.isArray(effectiveFieldMap[goal.id])) {
      return {
        goal,
        goalId: goal.id,
        field,
        thread: matchThreadFor(goal.id, field),
        reason: 'prioritized_goal',
        stopRecommended: false,
      };
    }
  }

  for (const goal of activeGoals) {
    if (goal.status !== 'partial') continue;
    const fields = Array.isArray(effectiveFieldMap[goal.id]) ? effectiveFieldMap[goal.id] : [];
    let field =
      goal.targetField && (!fields.length || fields.includes(goal.targetField))
        ? goal.targetField
        : fields.find((f) => candidateSet.has(f)) || fields[0] || null;
    if (field && prerequisites && Array.isArray(prerequisites[field])) {
      const prereq = prerequisites[field].find((p) => candidateSet.has(p));
      if (prereq) field = prereq;
    }
    if (field || !fields.length) {
      return {
        goal,
        goalId: goal.id,
        field,
        thread: matchThreadFor(goal.id, field),
        reason: 'partial_goal',
        stopRecommended: false,
      };
    }
  }

  if (preferInProgress) {
    for (const goal of activeGoals) {
      if (goal.status !== 'in_progress') continue;
      const field = pickFieldForGoal(goal);
      if (field) {
        return {
          goal,
          goalId: goal.id,
          field,
          thread: matchThreadFor(goal.id, field),
          reason: 'in_progress_goal',
          stopRecommended: false,
        };
      }
    }
  }

  for (const goal of activeGoals) {
    const field = pickFieldForGoal(goal);
    if (field) {
      return {
        goal,
        goalId: goal.id,
        field,
        thread: matchThreadFor(goal.id, field),
        reason: 'next_unmet_goal',
        stopRecommended: false,
      };
    }
  }

  const activeThread = normalizedThreads.find((t) => {
    if (t.status !== 'active' && t.status !== 'open') return false;
    if (t.goalId && pauseSet.has(t.goalId)) return false;
    return true;
  });
  if (activeThread) {
    const linkedGoal = activeThread.goalId
      ? activeGoals.find((g) => g.id === activeThread.goalId) || null
      : activeGoals[0] || null;
    const field = activeThread.field && candidateSet.has(activeThread.field)
      ? activeThread.field
      : candidatePool[0] || null;
    return {
      goal: linkedGoal,
      goalId: linkedGoal?.id || activeThread.goalId || null,
      field,
      thread: activeThread,
      reason: 'open_thread',
      stopRecommended: false,
    };
  }

  if (candidatePool.length) {
    return {
      goal: activeGoals[0] || null,
      goalId: activeGoals[0]?.id || null,
      field: candidatePool[0],
      thread: null,
      reason: 'remaining_field',
      stopRecommended: false,
    };
  }

  if (activeGoals.length) {
    const top = activeGoals[0];
    return {
      goal: top,
      goalId: top.id,
      field: null,
      thread: matchThreadFor(top.id, null),
      reason: 'unmet_goal',
      stopRecommended: false,
    };
  }

  return {
    goal: null,
    goalId: null,
    field: null,
    thread: null,
    reason: 'all_met',
    stopRecommended: false,
  };
}
