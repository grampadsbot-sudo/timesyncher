import { tripStateCapabilities } from './trip-state-action-registry.mjs';
import { tripStateActionsEnabled } from './trip-state-actions-enabled.mjs';
import { createTripStateActionStore } from './trip-state-action-store.mjs';
import { digestTripState, readTripStateSite, tripStateBacking, tripStateSiteLocked, withoutPreviousSystemPlan } from './trip-state-action-site.mjs';
import { allowsRemovedTarget, authorizedActionIndex, actionFailure, systemPlanAllows, validateActionArguments, validTripStateId } from './trip-state-action-input.mjs';
import { buildUndoSnapshot, siteActionWriters } from './trip-state-action-writes.mjs';
import { normalizeSearchCategory, normalizeSearchCriteria, searchTripStatePlaces } from './trip-state-proactive-research.mjs';
import { deriveTripStateSteering } from './trip-state-steering.mjs';

const batchOps = new Set(['add_named_item', 'add_from_search', 'place_on_day', 'remove_item', 'set_stay', 'set_time']);
const topLevelOps = new Set([...batchOps, 'hold_invite', 'invite_collaborator', 'search_places', 'undo', 'save_plan']);
const handleFields = ['item', 'hotel', 'replace_hotel'];

function statusOf(op, receipt, turn, { result, detail, refs }, authority) {
  return { op, receipt, result, detail, refs: [...new Set(refs)], turn, ...(authority ? { authority } : {}) };
}

function capabilitiesFor(context, site, env, read, serviceAvailable = true) {
  const trip = site?.trip ?? context.trip;
  const emailHeld = Boolean(context.emailHeld)
    || (site
      ? Object.values(site.invites || {}).some((row) => row?.status === 'held')
      : (context.state.capabilities?.email === 'held'
        || Object.values(context.state.saved?.invites || {}).some((row) => row?.status === 'held')));
  return tripStateCapabilities({
    env, trip, read, serviceAvailable, backing: site ? tripStateBacking(site.trip) : context.backing,
    grant: site ? 'owner' : context.grant,
    locked: site ? tripStateSiteLocked(site.trip) : context.locked,
    emailHeld,
    accessRights: context.state.capabilities?.access_rights,
    productFacts: context.state.capabilities?.product_facts,
  });
}

function collectTargets(saved) {
  const targets = new Map();
  for (const [id, item] of Object.entries(saved.items)) {
    targets.set(id, { item, stay: saved.lodging[id], flight: saved.flights[id], ride: saved.ground[id] });
  }
  for (const [day, { assigned }] of Object.entries(saved.days)) {
    for (const row of assigned) targets.set(row.id, { day, row });
  }
  for (const [id, invite] of Object.entries(saved.invites)) targets.set(id, { invite });
  return targets;
}

function withoutGoneAsks(state, saved, turn) {
  const prior = collectTargets(state.saved);
  const current = collectTargets(saved);
  const reopened = state.answered.filter((ask) => ask.status === 'done'
    && ask.refs.some((ref) => prior.has(ref) && !current.has(ref)));
  return {
    answered: state.answered.filter((ask) => !reopened.includes(ask)),
    open_asks: [...state.open_asks, ...reopened.map((ask) => ({ ...ask, status: 'open', outcome: null, turn }))],
  };
}

function publish(context, capabilities, saved, status, operations = [], action, promotions = [], extra = {}) {
  const { state, turn } = context;
  const actions = action ? [action] : [];
  const statuses = [status, ...operations];
  const receipts = new Set(statuses.map((entry) => entry.receipt));
  const updated = (section, source) => ({ section, source, turn });
  const refreshed = saved?.read === 'current';
  const asks = refreshed ? withoutGoneAsks(state, saved, turn) : { answered: state.answered, open_asks: state.open_asks };
  const candidates = extra.candidates ? { ...extra.candidates } : { ...state.candidates };
  for (const id of promotions) delete candidates[id];
  const nextResearch = extra.research || state.research;
  const proposalId = context.authority?.source === 'proposal' && context.authority.id;
  const accept = proposalId && status.op === 'save_plan' && ['applied', 'no_change'].includes(status.result)
    && state.proposals[proposalId]?.status === 'offered';
  const proposals = accept ? { ...state.proposals, [proposalId]: { ...state.proposals[proposalId], status: 'accepted' } } : state.proposals;
  const rawSaved = saved || state.saved;
  const proposedBy = (entry) => (entry?.proposed_by === 'customer' || entry?.proposed_by === 'system'
    ? entry.proposed_by
    : (entry?.via === 'customer_named' || entry?.via === 'chat_action' ? 'customer' : 'system'));
  const nextSaved = state.saved?.travelers !== undefined && rawSaved
    ? {
      ...rawSaved,
      travelers: rawSaved.travelers || state.saved.travelers || {},
      items: Object.fromEntries(Object.entries(rawSaved.items || {}).map(([id, item]) => [id, { ...item, proposed_by: proposedBy(item) }])),
      days: Object.fromEntries(Object.entries(rawSaved.days || {}).map(([id, day]) => [id, {
        ...day,
        assigned: (day.assigned || []).map((row) => ({ ...row, proposed_by: proposedBy(row) })),
      }])),
    }
    : rawSaved;
  const nextLastActions = [...state.last_actions, ...actions.filter((row) => !state.last_actions.some((old) => old.receipt === row.receipt))];
  const nextToolStatus = [...state.tool_status.filter((entry) => !receipts.has(entry.receipt)), ...statuses];
  const steering = refreshed || extra.candidates || extra.research
    ? deriveTripStateSteering({
      saved: nextSaved,
      capabilities,
      candidates,
      research: nextResearch,
      lastActions: nextLastActions,
      toolStatus: nextToolStatus,
      previousOpenAsks: asks.open_asks,
      previousAnswered: asks.answered,
      text: context.customerText || '',
      turn,
    })
    : { open_asks: asks.open_asks, answered: asks.answered, next_steps: state.next_steps };
  const updates = [
    ...state.updates, updated('capabilities', 'registry'), updated('tool_status', 'tool_result'),
    ...(saved ? [updated('saved', 'reconcile')] : []),
    ...(action ? [updated('last_actions', 'tool_result')] : []),
    ...(promotions.length ? [updated('candidates', 'reconcile')] : []),
    ...(extra.candidates ? [updated('candidates', 'vk_search')] : []),
    ...(extra.research ? [updated('research', 'vk_search')] : []),
    ...(accept ? [updated('proposals', 'reconcile')] : []),
    ...(digestTripState(steering.open_asks) !== digestTripState(state.open_asks) ? [updated('open_asks', 'reconcile')] : []),
    ...(digestTripState(steering.answered) !== digestTripState(state.answered) ? [updated('answered', 'reconcile')] : []),
    ...(digestTripState(steering.next_steps) !== digestTripState(state.next_steps) ? [updated('next_steps', 'planner')] : []),
  ];
  const account = state.account
    ? {
      ...state.account,
      invites: {
        ...state.account.invites,
        held: Object.values(nextSaved?.invites || {}).filter((row) => row?.status === 'held').length,
        pending: Object.values(nextSaved?.invites || {}).filter((row) => row?.status === 'queued' || row?.status === 'sent').length,
        accepted: Object.values(nextSaved?.collaborators || {}).filter((row) => row?.status === 'active').length,
      },
    }
    : undefined;
  return {
    status, operations, actions,
    state: {
      ...state,
      open_asks: steering.open_asks,
      answered: steering.answered,
      next_steps: steering.next_steps,
      phase: 'planning', updated_turn: turn, revision: state.revision + 1,
      ...(account ? { account } : {}),
      saved: nextSaved, capabilities, candidates, research: nextResearch, proposals,
      last_actions: nextLastActions,
      tool_status: nextToolStatus,
      updates: [...new Map(updates.map((entry) => [digestTripState(entry), entry])).values()],
    },
  };
}

function planOperation({ op, args, site, saved, context, handles, authorized }) {
  if (!validateActionArguments(op, args)) return actionFailure('needs_info', 'Supply valid action arguments.');
  if (!authorized) return actionFailure('denied', 'This action needs matching authorization.');
  const resolved = { ...args };
  for (const key of handleFields) {
    if (typeof resolved[key] !== 'string' || !resolved[key].startsWith('$')) continue;
    const value = handles.get(resolved[key].slice(1));
    if (!value) return actionFailure('needs_info', 'Resolve the result handle from an earlier successful operation.');
    resolved[key] = value;
  }
  for (const key of [...handleFields, 'day', 'check_in', 'check_out', 'candidate']) {
    if (resolved[key] != null && !validTripStateId(resolved[key])) return actionFailure('needs_info', 'Supply IDs from this trip.');
  }
  const draft = structuredClone(site);
  const result = siteActionWriters[op](draft, saved, context, resolved);
  if (result.result === 'applied') {
    site.things = draft.things;
    site.invites = draft.invites;
  }
  return result;
}

function planBatch(args, site, saved, context, receipt) {
  if (!validateActionArguments('save_plan', args) || !validTripStateId(args.authority)
    || !Array.isArray(args.operations) || !args.operations.length || args.operations.length > 32) {
    return { outcome: actionFailure('needs_info', 'Supply authority and one to 32 ordered save operations.'), children: [] };
  }
  const system = systemPlanAllows(context.authority, 'save_plan', saved);
  if (args.authority !== context.authority?.id || (!system && !['customer', 'proposal'].includes(context.authority?.source))) {
    return { outcome: actionFailure('denied', 'The plan needs matching authorization.'), children: [] };
  }
  if (args.operations.some((entry) => !batchOps.has(entry?.op)
    || Object.keys(entry).some((key) => !['op', 'args', 'as'].includes(key)))) {
    return { outcome: actionFailure('denied', 'The plan contains an unsupported operation.'), children: [] };
  }
  const handles = new Map();
  const children = [];
  let current = saved;
  let previous = -1;
  for (const child of args.operations) {
    const { op, args: command, as } = child;
    const index = authorizedActionIndex(context.authority, op, command, context.state, { after: previous, as });
    if (index >= 0) previous = index;
    const outcome = as != null && (!validTripStateId(as) || handles.has(as))
      ? actionFailure('needs_info', 'Use a unique valid result handle.')
      : planOperation({
        op, args: command, site, saved: current, context, handles,
        authorized: system ? systemPlanAllows(context.authority, op, current) : index >= 0,
      });
    if (as && outcome.item) handles.set(as, outcome.item);
    if (outcome.result === 'applied') current = readTripStateSite(site, saved, context.turn);
    children.push({ op, receipt: `${receipt}-${children.length + 1}`, outcome, candidate: command?.candidate });
  }
  return { children, outcome: summarizeBatch(children.map((entry) => entry.outcome)) };
}

function summarizeBatch(results) {
  const applied = results.filter((row) => row.result === 'applied');
  const satisfied = results.filter((row) => ['applied', 'no_change'].includes(row.result));
  if (satisfied.length && satisfied.length !== results.length) {
    return { result: 'partial', detail: 'Some plan operations are verified. Other operations still need attention.', refs: satisfied.flatMap((row) => row.refs) };
  }
  if (satisfied.length && !applied.length) return { result: 'no_change', detail: 'The saved plan already matches.', refs: satisfied.flatMap((row) => row.refs) };
  if (applied.length) return { result: 'applied', detail: 'Verified the requested plan on the site.', refs: applied.flatMap((row) => row.refs) };
  return results.find((row) => row.result === 'pending_readback') || results[0];
}

function planRecord(op, args, site, saved, context, receipt, signature) {
  const system = systemPlanAllows(context.authority, op, saved) && (op !== 'save_plan' || args?.authority === context.authority.id);
  const planKey = system && op === 'save_plan' ? context.authority.planKey : null;
  let next = structuredClone(planKey ? withoutPreviousSystemPlan(site, planKey) : site);
  const planSaved = planKey ? readTripStateSite(next, saved, context.turn) : saved;
  const planned = op === 'save_plan' ? planBatch(args, next, planSaved, context, receipt)
    : { outcome: planOperation({
      op, args, site: next, saved, context, handles: new Map(),
      authorized: system || authorizedActionIndex(context.authority, op, args, context.state) >= 0,
    }), children: [] };
  if (planKey && !['applied', 'no_change', 'partial'].includes(planned.outcome.result)) next = site;
  const final = readTripStateSite(next, saved, context.turn);
  const before = collectTargets(saved);
  const after = collectTargets(final);
  const results = planned.children.length ? planned.children.map((row) => row.outcome) : [planned.outcome];
  const refs = new Set(results.filter((row) => ['applied', 'no_change'].includes(row.result)).flatMap((row) => row.refs));
  const proof = Object.fromEntries([...refs].map((ref) => [ref, digestTripState(after.get(ref) ?? null)]));
  const order = Object.fromEntries(next.things.flatMap((row) => row.metadata?.tripState?.occurrences || [])
    .filter((row) => row.before && refs.has(row.id) && final.days[row.day]?.assigned.some((entry) => entry.id === row.before))
    .map((row) => [row.id, row.before]));
  const changes = Object.fromEntries([...refs].filter((ref) => digestTripState(before.get(ref) ?? null) !== proof[ref])
    .map((ref) => [ref, { before: before.get(ref) ?? null, after: after.get(ref) ?? null }]));
  const changedRefs = Object.keys(changes);
  const undo = changedRefs.length ? buildUndoSnapshot(site, next, changedRefs) : null;
  return {
    next,
    record: {
      ...planned, op, receipt, signature, proof, changes, order, turn: context.turn,
      ...(undo ? { undo } : {}),
      ...(system ? { authority: 'system_plan' } : {}),
    },
  };
}

function verifyRecord(record, saved, replay, op, args) {
  const actual = saved ? collectTargets(saved) : new Map();
  function verify(outcome, verifiedOp = op) {
    if (!['applied', 'no_change'].includes(outcome.result)) return outcome;
    function matches(id) {
      const target = actual.get(id) ?? null;
      if (record.proof[id] !== digestTripState(target)) return false;
      if (!target) return allowsRemovedTarget(record, verifiedOp, id);
      const before = record.order?.[id];
      if (!before) return true;
      const rows = saved.days[target.day].assigned;
      return rows.findIndex((row) => row.id === before) > rows.findIndex((row) => row.id === id);
    }
    if (!saved || !outcome.refs.length || !outcome.refs.every(matches)) {
      return actionFailure('pending_readback', 'Site readback could not yet confirm the requested targets.');
    }
    return outcome;
  }
  const children = record.children.map((child) => ({ ...child, outcome: verify(child.outcome, child.op) }));
  const original = children.length ? summarizeBatch(children.map((child) => child.outcome)) : verify(record.outcome);
  const results = children.length ? children : [{ op, outcome: original, candidate: args?.candidate }];
  const mutations = results.filter((result) => result.outcome.result === 'applied').flatMap((result) => result.outcome.refs)
    .filter((id) => Object.hasOwn(record.changes, id));
  const promotions = results.filter((result) => result.op === 'add_from_search' && ['applied', 'no_change'].includes(result.outcome.result))
    .map((result) => result.candidate);
  function repeated(outcome) {
    return replay && outcome.result === 'applied'
      ? { ...outcome, result: 'no_change', detail: 'The original receipt is already recorded and verified.' } : outcome;
  }
  return { outcome: repeated(original), children: children.map((child) => ({ ...child, outcome: repeated(child.outcome) })), mutations, promotions };
}

export function createTripStateActions({
  env = process.env,
  store = createTripStateActionStore({ env }),
  searchImpl = searchTripStatePlaces,
  fetchImpl = globalThis.fetch,
} = {}) {
  const receiptLog = new Map();
  async function executeSearchPlaces({ context, args, receipt, initial, done }) {
    const { tripId, turn, state } = context;
    if (!validateActionArguments('search_places', args)) {
      return done(actionFailure('needs_info', 'Supply area, category, and criteria for place search.'));
    }
    const area = typeof args.area === 'string' ? args.area.trim().slice(0, 280) : '';
    const category = normalizeSearchCategory(args.category);
    const criteria = normalizeSearchCriteria(args.criteria);
    if (!area || !category || !criteria.length) {
      return done(actionFailure('needs_info', 'Supply a valid area, category, and criteria for place search.'));
    }
    if (context.authority?.source === 'app_reply') {
      return done(actionFailure('denied', 'This action needs matching authorization.'));
    }
    let site;
    try {
      site = await store.read(context);
    } catch (error) {
      return done(actionFailure('failed', error?.message || 'Unable to read site before place search.'), initial);
    }
    if (!site) {
      const noGrant = capabilitiesFor({ ...context, grant: 'none' }, null, env, state.saved.read, store.available);
      return done(actionFailure('denied', 'no_grant'), noGrant);
    }
    const capabilities = capabilitiesFor(context, site, env, 'current', store.available);
    if (!capabilities.actions.search_places.enabled) {
      return done(actionFailure('denied', capabilities.actions.search_places.reason), capabilities);
    }
    const currentSaved = readTripStateSite(site, state.saved, turn);
    const searchKey = state.research?.key || `search-${digestTripState([tripId, area, category, criteria]).slice(0, 40)}`;
    let researched;
    try {
      researched = await searchImpl({
        area,
        category,
        criteria,
        start: currentSaved.trip.start || '',
        end: currentSaved.trip.end || '',
        turn,
        key: searchKey,
        env,
        fetchImpl,
      });
    } catch (error) {
      const failedResearch = {
        ...(state.research || { key: searchKey, state: 'failed', turn, areas: [], gaps: [] }),
        key: searchKey,
        state: 'failed',
        turn,
        areas: [...new Set([...(state.research?.areas || []), area])],
        gaps: [...new Set([...(state.research?.gaps || []), `${category}: search unavailable`])],
        provider_unavailable: true,
      };
      return publish(
        context, capabilities, currentSaved,
        statusOf('search_places', receipt, turn, actionFailure('failed', error?.message || 'Place search failed.')),
        [], undefined, [], { research: failedResearch },
      );
    }
    const foundCandidates = researched?.candidates && typeof researched.candidates === 'object' ? researched.candidates : {};
    const foundIds = Object.keys(foundCandidates);
    const mergedCandidates = { ...state.candidates, ...foundCandidates };
    const mergedAreas = [...new Set([...(state.research?.areas || []), ...(researched?.research?.areas || []), area].filter(Boolean))];
    const researchState = foundIds.length
      ? (researched?.research?.gaps?.length ? 'partial' : 'complete')
      : (researched?.research?.state === 'failed' ? 'failed' : 'empty');
    const nextResearch = {
      key: searchKey,
      state: researchState,
      turn,
      areas: mergedAreas,
      gaps: Array.isArray(researched?.research?.gaps) ? researched.research.gaps : [],
      ...(researched?.research?.provider_unavailable ? { provider_unavailable: true } : {}),
      ...(state.research?.build ? { build: state.research.build } : {}),
    };
    const outcome = foundIds.length
      ? { result: 'found', detail: `Found ${foundIds.length} verified ${category} option${foundIds.length === 1 ? '' : 's'} in ${area}.`, refs: foundIds }
      : researchState === 'failed'
        ? actionFailure('failed', 'Place search provider was unavailable.')
        : { result: 'empty', detail: `No verified ${category} options matched in ${area}.`, refs: [] };
    return publish(
      context, capabilities, currentSaved,
      statusOf('search_places', receipt, turn, outcome),
      [], undefined, [],
      { research: nextResearch, candidates: mergedCandidates },
    );
  }
  return {
    capabilities: (context) => capabilitiesFor(context, null, env, context.state.saved.read, store.available),
    async read(context) {
      if (context.trip && !tripStateActionsEnabled({ env, trip: context.trip })) return null;
      const site = await store.read(context);
      if (!site || tripStateBacking(site.trip) !== 'intake') return null;
      if (!tripStateActionsEnabled({ env, trip: site.trip })) return null;
      return readTripStateSite(site, context.state.saved, context.turn);
    },
    async execute({ context, op, args = {} }) {
      const { tripId, requestId, actorId, operationKey, turn, state, siteRevision } = context || {};
      if (!topLevelOps.has(op) || ![tripId, requestId, actorId, operationKey, siteRevision].every(validTripStateId)
        || state?.trip_id !== tripId || state?.version !== '1.0' || state?.scope?.mode !== 'full'
        || !Number.isSafeInteger(turn) || turn < state.updated_turn) {
        throw new TypeError('Invalid Trip State action envelope.');
      }
      const receipt = `r-${digestTripState([tripId, requestId, operationKey]).slice(0, 48)}`;
      const signature = digestTripState([actorId, turn, op, args]);
      const initial = capabilitiesFor(context, null, env, state.saved.read, store.available);
      const done = (outcome, capabilities = initial, saved) => publish(context, capabilities, saved, statusOf(op, receipt, turn, outcome));
      if (!tripStateActionsEnabled({ env, trip: context.trip })) return done(actionFailure('denied', 'not_wired'));
      if (op === 'invite_collaborator' && initial.actions[op].reason === 'on_hold') return done(actionFailure('denied', 'on_hold'));
      if (store.available === false) return done(actionFailure('denied', 'service_unavailable'));
      if (op === 'search_places') return executeSearchPlaces({ context, args, receipt, initial, done });
      const execContext = { ...context, undoRecords: receiptLog };
      let observed, saved, committed, transactionError, replay = false, rejected;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          committed = await store.transact(context, (site) => {
            const capabilities = capabilitiesFor(context, site, env, 'current');
            if (!capabilities.actions[op].enabled) {
              rejected = done(actionFailure('denied', capabilities.actions[op].reason), capabilities);
              return { record: null };
            }
            if (site.record) {
              replay = true;
              return { record: site.record };
            }
            const before = readTripStateSite(site, state.saved, turn);
            if (before.site_revision !== siteRevision || state.saved.read !== 'current') {
              rejected = done(actionFailure('conflict', 'The site changed. Refresh the plan from the current trip.'), capabilities, before);
              return { record: null };
            }
            return planRecord(op, args, site, before, execContext, receipt, signature);
          });
          if (rejected) return rejected;
          if (!committed) {
            const capabilities = capabilitiesFor({ ...context, grant: 'none' }, null, env, state.saved.read, store.available);
            return done(actionFailure('denied', 'no_grant'), capabilities);
          }
          if (committed?.undo) receiptLog.set(receipt, structuredClone(committed));
          transactionError = null;
          break;
        } catch (error) {
          transactionError = error;
          if (error?.code !== '40001' && error?.code !== '23505') break;
        }
      }
      try {
        observed = await store.read(context);
        if (observed && tripStateBacking(observed.trip) === 'intake' && !tripStateSiteLocked(observed.trip)) {
          saved = readTripStateSite(observed, state.saved, turn);
        }
      } catch (error) {
        observed = undefined;
      }
      const capabilities = capabilitiesFor(context, observed, env, saved ? 'current' : 'stale', store.available);
      const record = observed?.record || committed;
      if (!record) {
        const result = transactionError?.code === '40001' || transactionError?.code === '23505' ? 'conflict' : 'pending_readback';
        if (saved && result !== 'conflict') return done(actionFailure('failed', 'The transaction did not save the requested change.'), capabilities, saved);
        return done(actionFailure(result, 'The transaction could not be confirmed.'), capabilities, saved || { ...state.saved, read: 'stale' });
      }
      if (record.signature !== signature) return done(actionFailure('conflict', 'This operation key already belongs to different arguments.'), capabilities, saved);
      const verified = verifyRecord(record, observed?.record && saved, replay, op, args);
      const { authority } = record;
      const operations = verified.children.map((child) => statusOf(child.op, child.receipt, turn, child.outcome, authority));
      const recover = !replay || state.tool_status.some((row) => row.receipt === receipt && row.result === 'pending_readback');
      const action = recover && verified.mutations.length
        ? { op, receipt, refs: [...new Set(verified.mutations)], turn, ...(authority ? { authority } : {}) }
        : undefined;
      return publish(context, capabilities, saved || { ...state.saved, read: 'stale' },
        statusOf(op, receipt, turn, verified.outcome, authority), operations, action,
        context.authority?.planKey ? [] : verified.promotions);
    },
  };
}
