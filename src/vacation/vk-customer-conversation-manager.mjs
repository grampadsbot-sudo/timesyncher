import {
  buildGenericCustomerManagerSnapshot,
  buildGenericManagerTimeline,
  buildOpenThread,
  clipText,
  normalizeOpenThreads,
  sanitizeCustomerManagerState,
} from '../../lib/shared/conversation-manager/index.js';

export function buildVkCustomerManagerFromEval({
  session = null,
  turnNumber = 1,
  turnId = null,
  incomingCustomerManager = null,
  evaluation,
  now = new Date().toISOString(),
} = {}) {
  const turn = Number.isInteger(turnNumber) && turnNumber > 0 ? turnNumber : 1;

  if (incomingCustomerManager && typeof incomingCustomerManager === 'object' && !Array.isArray(incomingCustomerManager)) {
    const sanitized = sanitizeCustomerManagerState({
      ...incomingCustomerManager,
      turn: Number.isInteger(incomingCustomerManager.turn) ? incomingCustomerManager.turn : turn,
      updatedAt: incomingCustomerManager.updatedAt || now,
      ...(incomingCustomerManager.activeGoalId === undefined && evaluation.activeGoalId
        ? { activeGoalId: evaluation.activeGoalId }
        : {}),
      ...(incomingCustomerManager.activeLabel === undefined && evaluation.activeLabel
        ? { activeLabel: evaluation.activeLabel }
        : {}),
      ...(incomingCustomerManager.goalConfig === undefined && evaluation.activeConfig?.summary
        ? { goalConfig: evaluation.activeConfig.summary }
        : {}),
    });
    const built = buildGenericCustomerManagerSnapshot(sanitized);
    return {
      ...built,
      turn: Number.isInteger(built.turn) ? built.turn : turn,
      ...(turnId ? { turnId } : {}),
    };
  }

  const { signals, snapshot: appSnap, activeConfig } = evaluation;
  const servedGoalId = [...signals.currentMatches][0] || appSnap.activeGoalId || null;
  const servedGoal = (appSnap.goals || []).find((g) => g.id === servedGoalId) || null;
  const servedLabel = servedGoal?.label || appSnap.activeLabel || null;

  const travelerGoals = (appSnap.goals || []).map((g) => ({
    id: g.id,
    label: g.label,
    status: g.status,
    doneWhen: g.doneWhen || '',
    bucket: g.bucket,
  }));

  const travelerThreads = [];
  if (signals.currentText.includes('?')) {
    travelerThreads.push(buildOpenThread({
      id: `traveler_question:t${turn}`,
      label: clipText(signals.currentText, 160),
      status: 'active',
      priority: 90,
      ...(servedGoalId ? { goalId: servedGoalId } : {}),
    }));
  }
  for (const gripe of signals.gripes) {
    travelerThreads.push(buildOpenThread({
      id: `gripe:${clipText(gripe, 40)}`,
      label: gripe,
      status: 'active',
      priority: 95,
      ...(servedGoalId ? { goalId: servedGoalId } : {}),
    }));
  }
  for (const thread of (appSnap.openThreads || []).slice(0, 4)) {
    travelerThreads.push(thread);
  }

  const travelerName = String(
    session?.display_name || session?.displayName || [session?.first_name, session?.last_name].filter(Boolean).join(' ') || 'Traveler',
  ).trim();

  const rawCustomer = {
    version: 1,
    turn,
    mode: signals.stopRequested ? 'wrap_up' : (signals.gripes.length ? 'mid_trip_change' : 'planning'),
    model: 'deterministic-vk-customer-manager',
    persona: {
      name: travelerName,
      location: signals.destination || '',
      tone: signals.sentiment?.label || 'neutral',
      role: 'traveler',
    },
    disclosedFacts: signals.disclosedFacts,
    privateFacts: {},
    goalChecklist: travelerGoals.map((g) => `${g.label} (${g.status})`),
    goals: travelerGoals,
    openThreads: normalizeOpenThreads(travelerThreads, { limit: 10, sort: true, includeResolved: false }),
    activeGoalId: servedGoalId,
    activeLabel: servedLabel,
    pushback: signals.gripes,
    gripes: signals.gripes,
    sentiment: signals.sentiment,
    newlyDisclosed: signals.newlyDisclosed,
    runningSummary: signals.currentText
      ? `Turn ${turn}: ${clipText(signals.currentText, 180)}`
      : `Turn ${turn} traveler state`,
    lastDecision: servedGoal
      ? `Traveler turn served ${servedGoal.label} (${servedGoal.id})`
      : 'Traveler turn recorded.',
    goalConfig: activeConfig.summary,
    updatedAt: now,
  };

  const built = buildGenericCustomerManagerSnapshot(sanitizeCustomerManagerState(rawCustomer));
  return {
    ...built,
    turn,
    ...(turnId ? { turnId } : {}),
  };
}

export function buildVkConversationManagerTimeline({
  turns = [],
  appSnapshots = [],
  customerSnapshots = [],
} = {}) {
  const appByTurn = new Map();
  const appByTurnId = new Map();
  for (const snap of Array.isArray(appSnapshots) ? appSnapshots : []) {
    if (!snap || typeof snap !== 'object') continue;
    if (Number.isInteger(snap.turn)) appByTurn.set(snap.turn, snap);
    if (snap.turnId) appByTurnId.set(snap.turnId, snap);
  }
  const custByTurn = new Map();
  const custByTurnId = new Map();
  for (const snap of Array.isArray(customerSnapshots) ? customerSnapshots : []) {
    if (!snap || typeof snap !== 'object') continue;
    if (Number.isInteger(snap.turn)) custByTurn.set(snap.turn, snap);
    if (snap.turnId) custByTurnId.set(snap.turnId, snap);
  }

  const customerTurns = (Array.isArray(turns) ? turns : []).filter(
    (t) => t && (t.direction === 'inbound' || t.speaker === 'customer'),
  );
  const timelineRows = [];
  const usedTurns = new Set();

  customerTurns.forEach((turn, idx) => {
    const turnNum = idx + 1;
    const appSnap = (turn.turnId && appByTurnId.get(turn.turnId)) || appByTurn.get(turnNum) || null;
    const custSnap = (turn.turnId && custByTurnId.get(turn.turnId)) || custByTurn.get(turnNum) || null;
    if (!appSnap && !custSnap) return;
    const resolvedTurn = Number.isInteger(appSnap?.turn)
      ? appSnap.turn
      : (Number.isInteger(custSnap?.turn) ? custSnap.turn : turnNum);
    usedTurns.add(turnNum);
    usedTurns.add(resolvedTurn);
    if (Number.isInteger(appSnap?.turn)) usedTurns.add(appSnap.turn);
    if (Number.isInteger(custSnap?.turn)) usedTurns.add(custSnap.turn);
    timelineRows.push({
      turn: resolvedTurn,
      at: turn.at || appSnap?.updatedAt || custSnap?.updatedAt || null,
      speaker: 'CUSTOMER',
      message: turn.body || turn.text || '',
      appManager: appSnap,
      customerManager: custSnap,
      servedGoalId: custSnap?.activeGoalId || custSnap?.active_focus?.id || appSnap?.activeGoalId || null,
    });
  });

  const extraTurnNums = [...new Set([...appByTurn.keys(), ...custByTurn.keys()])]
    .filter((n) => !usedTurns.has(n))
    .sort((a, b) => a - b);
  for (const turnNum of extraTurnNums) {
    const appSnap = appByTurn.get(turnNum) || null;
    const custSnap = custByTurn.get(turnNum) || null;
    timelineRows.push({
      turn: turnNum,
      at: appSnap?.updatedAt || custSnap?.updatedAt || null,
      speaker: 'CUSTOMER',
      message: custSnap?.runningSummary || appSnap?.runningSummary || '',
      appManager: appSnap,
      customerManager: custSnap,
      servedGoalId: custSnap?.activeGoalId || custSnap?.active_focus?.id || appSnap?.activeGoalId || null,
    });
  }

  const latestApp = appSnapshots?.length ? appSnapshots[appSnapshots.length - 1] : null;
  const latestCustomer = customerSnapshots?.length ? customerSnapshots[customerSnapshots.length - 1] : null;
  return buildGenericManagerTimeline({
    turns: timelineRows,
    latestApp,
    latestCustomer,
    appSpeaker: ['APP', 'ASSISTANT'],
    customerSpeaker: ['CUSTOMER', 'OWNER', 'USER'],
  });
}
