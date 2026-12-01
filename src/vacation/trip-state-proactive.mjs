import { createTripStateActions } from './trip-state-actions.mjs';
import { tripStateActionsEnabled } from './trip-state-actions-enabled.mjs';
import { readTripStateSite, sanitizeCustomerTripTitle, withoutPreviousSystemPlan } from './trip-state-action-site.mjs';
import { createTripStateActionStore } from './trip-state-action-store.mjs';
import { buildProactivePlan, proactiveCriteria, proactiveResearchKey } from './trip-state-proactive-plan.mjs';
import { searchProactiveItinerary } from './trip-state-proactive-research.mjs';
import { createTripStateRevisionStore } from './trip-state-revision-store.mjs';

const isoDate = /^\d{4}-\d{2}-\d{2}$/;
const EXPLICIT_DATE_CHANGE_RE = /\b(?:move|change|shift|push|reschedule|update|switch|adjust|extend|shorten|cut|trim|shrink)\s+(?:the\s+|our\s+|my\s+)?(?:trip|vacation|dates|stay|itinerary|check-?in|check-?out|start\s+date|end\s+date|return\s+date|arrival|departure|it)\b|\b(?:new|different)\s+dates\b|\bchanged\s+(?:the\s+|our\s+|my\s+)?dates\b|\bconfirm(?:ed|ing)?\s+(?:the\s+|a\s+)?(?:new\s+)?(?:date|dates|trip\s+dates?)\s+change\b|\bactually\b[^.!?]{0,40}\b(?:let(?:'|’)s|let\s+us|move|change|switch|make\s+it|do|go)\b|\binstead\s+of\b/i;
const EXPLICIT_SINGLE_DAY_RE = /\b(?:1|one)[- ]day\b|\bsingle[- ]day\b|\bday\s+trip\b|\b(?:just|only)\s+(?:1|one)\s+day\b|\bshorten(?:ed|ing)?\b[^.!?]{0,40}\b(?:1|one)\s+day\b|\bsame[- ]day\s+(?:trip|return)\b/i;

function explicitYearsInText(text) {
  return [...new Set([...String(text || '').matchAll(/\b(20\d{2})\b/g)].map((match) => match[1]))];
}

export function verifiedHeaderDelta(classification, text) {
  if (classification?.ok !== true) return {};
  const rawText = String(text || '');
  const request = rawText.toLowerCase();
  const rawDest = String(classification.destination || '').trim().slice(0, 180);
  const destination = rawDest && request.includes(rawDest.toLowerCase()) ? rawDest : null;
  const startDate = String(classification.startDate || '').trim();
  const endDate = String(classification.endDate || '').trim();
  const statedYears = explicitYearsInText(rawText);
  const yearMatchesText = !statedYears.length
    || (statedYears.includes(startDate.slice(0, 4)) && statedYears.includes(endDate.slice(0, 4)));
  const validDates = classification.hasDates === true
    && isoDate.test(startDate)
    && isoDate.test(endDate)
    && startDate <= endDate
    && yearMatchesText;
  return {
    destination,
    startDate: validDates ? startDate : null,
    endDate: validDates ? endDate : null,
    confirmDateChange: validDates && EXPLICIT_DATE_CHANGE_RE.test(rawText),
    confirmSingleDay: validDates && EXPLICIT_SINGLE_DAY_RE.test(rawText),
    statedYears,
  };
}

function combinedHistory(history, turn, text, things) {
  const byTurn = new Map();
  for (const row of Array.isArray(history) ? history : []) {
    const rowTurn = Number(row?.turn);
    if (!Number.isInteger(rowTurn) || rowTurn < 1 || rowTurn >= turn) continue;
    byTurn.set(rowTurn, {
      turn: rowTurn,
      text: String(row.text || ''),
      things: Array.isArray(row.things) ? row.things : [],
    });
  }
  byTurn.set(turn, {
    turn,
    text: String(text || ''),
    things: Array.isArray(things) ? things : [],
  });
  return [...byTurn.values()].sort((a, b) => a.turn - b.turn);
}

function normalizedResearch(raw, { key, turn, destination, extraGaps = [] }) {
  const area = String(destination || '').trim().slice(0, 280);
  const areas = Array.isArray(raw?.areas) && raw.areas.length
    ? raw.areas.map((entry) => String(entry || '').trim().slice(0, 280)).filter(Boolean)
    : (area ? [area] : []);
  const gaps = [...new Set([
    ...(Array.isArray(raw?.gaps) ? raw.gaps : []),
    ...extraGaps,
  ].map((entry) => String(entry || '').trim().slice(0, 280)).filter(Boolean))];
  const state = ['waiting', 'running', 'complete', 'partial', 'empty', 'failed'].includes(raw?.state)
    ? raw.state : 'failed';
  return { key, state, turn, areas, gaps, ...(raw?.provider_unavailable ? { provider_unavailable: true } : {}) };
}

export async function prepareProactiveTripState({
  trip, requestId, turn, actorId, classification, text = '',
  history = [], wantedThings, disclosures, travelers, grant,
  firstCustomerStartedMs = Date.now(),
  env = process.env, pool, fetchImpl = globalThis.fetch,
  searchImpl = searchProactiveItinerary,
}) {
  if (!trip?.id || !tripStateActionsEnabled({ env, trip })) return null;
  const revisionStore = createTripStateRevisionStore({ env, pool });
  const existingReady = await revisionStore.getForRequest({ tripId: trip.id, requestId, phase: 'reply_ready' });
  if (existingReady) return existingReady;

  const delta = verifiedHeaderDelta(classification, text);
  const titleNeedsClean = Boolean(trip.title && sanitizeCustomerTripTitle(trip.title) !== String(trip.title).trim());
  let activeTrip = trip;
  if (delta.destination || delta.startDate || delta.endDate || titleNeedsClean) {
    const synced = await revisionStore.syncHeader({ tripId: trip.id, actorId, ...delta });
    if (!synced) return null;
    activeTrip = synced;
  }

  const baseArgs = {
    trip: activeTrip, requestId, turn, actorId, classification, text, disclosures, travelers, grant,
  };
  const planningRow = await revisionStore.prepare({ ...baseArgs, phase: 'planning' });
  if (!planningRow) return null;
  const planningState = JSON.parse(planningRow.state_json);
  const effectiveTurn = planningState.updated_turn;
  const researchKey = proactiveResearchKey({
    id: planningState.trip_id,
    destination: planningState.saved.trip.destination,
    start_date: planningState.saved.trip.start,
    end_date: planningState.saved.trip.end,
  });
  const currentThings = Array.isArray(wantedThings)
    ? wantedThings
    : (classification?.ok === true && Array.isArray(classification.things) ? classification.things : []);
  const turnHistory = combinedHistory(history, effectiveTurn, text, currentThings);
  const criteria = proactiveCriteria(planningState, turnHistory);
  const readyArgs = { ...baseArgs, turn: effectiveTurn, phase: 'reply_ready' };
  const canSave = planningState.capabilities.actions.save_plan.enabled;
  if (canSave && !planningState.research.key && criteria.missing.length) {
    return revisionStore.prepare({
      ...readyArgs,
      research: { ...planningState.research, turn: effectiveTurn, gaps: criteria.missing },
      nextSteps: [{ kind: 'ask', task: 'Ask one question to collect the missing vacation planning inputs.',
        refs: [], missing_inputs: criteria.missing }],
    });
  }
  if (!researchKey || !canSave || criteria.missing.length) {
    return revisionStore.prepare(readyArgs);
  }
  const { research } = planningState;
  const retryKey = `${researchKey}-retry`;
  const sameResearch = research.key === researchKey;
  const retry = sameResearch && research.turn === 1 && effectiveTurn === 2
    && research.build && Object.keys(research.build.items_by_type).length === 0;
  if ((sameResearch && !retry) || research.key === retryKey) {
    return revisionStore.prepare(readyArgs);
  }
  const key = retry ? retryKey : researchKey;

  const buildStarted = Date.now();
  const researched = await searchImpl({
    destination: planningState.saved.trip.destination,
    start: planningState.saved.trip.start,
    end: planningState.saved.trip.end,
    criteria: criteria.search,
    targets: criteria.targets,
    turn: effectiveTurn,
    key,
    env,
    fetchImpl,
  });
  const candidates = researched?.candidates && typeof researched.candidates === 'object' ? researched.candidates : {};
  const baseResearch = normalizedResearch(researched?.research, {
    key,
    turn: effectiveTurn,
    destination: planningState.saved.trip.destination,
  });

  const actionStore = createTripStateActionStore({ env, pool });
  const actions = createTripStateActions({ env, store: actionStore });
  const site = await actionStore.read({ tripId: planningState.trip_id, actorId, requestId, operationKey: key });
  const cleanSaved = site
    ? readTripStateSite(withoutPreviousSystemPlan(site, key), planningState.saved, effectiveTurn)
    : planningState.saved;
  const planState = { ...planningState, research: baseResearch, candidates };
  const plan = buildProactivePlan({ state: planState, saved: cleanSaved, history: turnHistory, criteria, key });
  const finalResearch = normalizedResearch(baseResearch, {
    key,
    turn: effectiveTurn,
    destination: planningState.saved.trip.destination,
    extraGaps: plan.gaps,
  });

  let actionRefs = [];
  if (plan.operations.length > 0) {
    const executed = await actions.execute({
      context: {
        trip: site?.trip || activeTrip,
        tripId: planningState.trip_id,
        actorId,
        requestId,
        operationKey: key,
        turn: effectiveTurn,
        state: planState,
        siteRevision: planningState.saved.site_revision,
        authority: plan.authority,
        customerText: text,
        priorTurns: turnHistory
          .filter((row) => row.turn < effectiveTurn)
          .map((row) => ({ turn: row.turn, role: 'customer', text: row.text })),
      },
      op: 'save_plan',
      args: { authority: plan.authority.id, operations: plan.operations },
    });
    actionRefs = executed.actions.flatMap((entry) => entry.refs || []);
  }

  const nextSteps = actionRefs.length
    ? [{
      kind: 'ask',
      task: 'Invite the customer to review the proposed first-pass itinerary and adjust any item, day, or time.',
      refs: [...new Set(actionRefs)].slice(0, 12),
    }]
    : undefined;

  return revisionStore.prepare({
    ...readyArgs,
    trip: site?.trip || activeTrip,
    research: { ...finalResearch, build: {
      started_offset_ms: Math.max(0, buildStarted - firstCustomerStartedMs),
      duration_ms: Math.max(0, Date.now() - buildStarted),
      items_by_type: {},
    } },
    candidates,
    nextSteps,
  });
}
