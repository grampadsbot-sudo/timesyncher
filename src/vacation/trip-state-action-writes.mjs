import { randomUUID } from 'node:crypto';
import { findPlaceAssignment, placeAssignmentsOnDay } from './chat-itinerary-edit-assignment.mjs';
import { intId } from './intake-shared-trip.mjs';
import { digestTripState, tripItemKinds } from './trip-state-action-site.mjs';
import { actionFailure, hasExplicitAccessGrant, hasExplicitInviteSend, isValidTripStateItemLabel, itemEvidence, proactivePlanBlocks, typedItemDetails, validatedTime, validTripStateId } from './trip-state-action-input.mjs';
import { normalizeTripThingName } from './trip-thing-name-shape.mjs';

const needs = (detail) => actionFailure('needs_info', detail);
const conflict = (detail) => actionFailure('conflict', detail);
const denied = (detail) => actionFailure('denied', detail);
const changed = (refs, item) => ({ result: 'applied', detail: 'Verified requested site changes.', refs, item });
const unchanged = (refs, item) => ({ result: 'no_change', detail: 'Requested site targets already match.', refs, item });
const equal = (a, b) => digestTripState(a) === digestTripState(b);

function storedThing(site, item) {
  return site.things.find((row) => String(intId(row.id)) === item);
}

function savedOccurrences(saved, item) {
  return Object.entries(saved.days).flatMap(([day, { assigned }]) => assigned.flatMap((row, index) => {
    if (row.item !== item) return [];
    const { id, role, time, turn, via, proposed_by } = row;
    const before = assigned[index + 1]?.id;
    return [{ id, day, role, time, via, turn, ...(proposed_by ? { proposed_by } : {}), ...(before ? { before } : {}) }];
  }));
}

function saveOccurrences(site, item, rows) {
  const thing = storedThing(site, item);
  const metadata = { ...thing.metadata };
  delete metadata.customerWhen;
  delete metadata.whenLabel;
  metadata.tripState = { ...metadata.tripState, occurrences: rows };
  thing.metadata = metadata;
}

function persistItem(site, row, type, label, info) {
  if (!row) {
    row = { id: randomUUID(), category: type, title: label, metadata: {}, source: 'customer' };
    site.things.push(row);
  }
  row.title = label;
  row.metadata = {
    ...row.metadata,
    ...(type === 'hotel' ? { customerStatedLodging: true } : {}),
    tripState: { ...row.metadata.tripState, ...info, type },
  };
  return String(intId(row.id));
}

function matchingItems(saved, args, details) {
  const name = normalizeTripThingName(args.label);
  const sameName = Object.entries(saved.items).filter(([, item]) => normalizeTripThingName(item.title) === name);
  const sameType = sameName.filter(([key, item]) => item.type === args.type
    && (!details.flight || !saved.flights[key] || saved.flights[key].direction === details.flight.direction));
  return { sameType, wrongType: sameName.some(([, item]) => item.type !== args.type) };
}

function newNamedItem(site, saved, context, args) {
  const { day, role, time, time_evidence } = args;
  const planKey = context.authority.planKey;
  if (!planKey && [day, role, time, time_evidence].some((value) => value !== undefined)) {
    return denied('Use a placement operation for an existing item.');
  }
  const planBlock = planKey && Object.hasOwn(proactivePlanBlocks, args.label) && proactivePlanBlocks[args.label] === args.type;
  if (!planBlock && !isValidTripStateItemLabel(args.label)) return denied('A valid customer place or approved plan block is required.');
  const basis = planBlock ? 'plan_block' : itemEvidence(context, args);
  if (!basis) return denied('A customer place or approved plan block is required.');
  const details = typedItemDetails(args.type, args.details, context);
  if (!details) return needs('Supply the grounded details for this item type.');
  const { sameType, wrongType } = matchingItems(saved, args, details);
  if (wrongType) return conflict('The matching site item has a different type.');
  if (sameType.length > 1) return needs('Identify the exact existing site item.');
  const existing = sameType[0]?.[0];
  const id = existing || persistItem(site, null, args.type, args.label.trim(), {
    via: planBlock ? 'chat_action' : 'customer_named', turn: context.turn, basis, ...details,
    ...(planBlock ? { proposed_by: 'system' } : {}),
  });
  if (!day && !role && time === undefined) return existing ? unchanged([id], id) : changed([id], id);
  return placeSavedItem(site, saved, context, { item: id, day, role, time, time_evidence, type: args.type, title: args.label, created: !existing });
}

function placeSavedItem(site, saved, context, { item, day, role, time, time_evidence, type, title, created }) {
  const place = visitOnDay(site, { ...saved, items: { ...saved.items, [item]: saved.items[item] || { type, title } } },
    context, { item, day, role, time, time_evidence });
  if (place.result !== 'applied' && place.result !== 'no_change') return place;
  return created || place.result === 'applied' ? changed([item, ...place.refs], item) : unchanged([item, ...place.refs], item);
}

function visitOnDay(site, saved, context, args, requireExisting = false) {
  const { item, day, before, move, occurrence } = args;
  const entity = Object.hasOwn(saved.items, item) && saved.items[item];
  if (!entity || !Object.hasOwn(saved.days, day)) return needs('Identify an existing item and a day on this trip.');
  if (!Object.hasOwn(proactivePlanBlocks, entity.title) && !isValidTripStateItemLabel(entity.title)) return denied('The existing item needs a valid name.');
  const assignments = Object.fromEntries(Object.entries(saved.days).map(([key, value]) => [key, value.assigned]));
  const onDay = placeAssignmentsOnDay({ assignments }, item, day);
  const role = args.role ?? (requireExisting && (move ? onDay.find((entry) => entry.id === move)?.role
    : onDay.length === 1 ? onDay[0].role : undefined));
  if (!role) return needs('Identify which occurrence role to update.');
  const permitted = entity.type === 'hotel' ? ['visit', 'check_in', 'check_out']
    : entity.type === 'flight_option' ? ['leg'] : entity.type === 'ground_ride' ? ['ride'] : ['visit'];
  if (!permitted.includes(role)) return conflict('The occurrence role does not match the item type.');
  if ([before, move, occurrence].some((value) => value != null && !validTripStateId(value))) return needs('Identify an occurrence on this trip.');
  const row = storedThing(site, item);
  const rows = row.metadata?.tripState?.occurrences || savedOccurrences(saved, item);
  const sameRole = onDay.filter((entry) => entry.role === role);
  if (!move && !occurrence && sameRole.length > 1) return needs('Identify which occurrence to update.');
  const source = move && findPlaceAssignment({ assignments }, item, (entry) => entry.id === move);
  const current = move ? rows.find((entry) => entry.id === source?.assignmentId)
    : occurrence ? rows.find((entry) => entry.selector === occurrence && entry.day === day && entry.role === role)
      : rows.find((entry) => entry.id === sameRole[0]?.id);
  if (move && (!current || current.role !== role || (occurrence && current.selector !== occurrence))) return conflict('The source occurrence no longer matches.');
  if (requireExisting && current?.day !== day) return needs('Identify the existing occurrence to time on this day.');
  if (['check_in', 'check_out'].includes(role) && (!current || current.day !== day)) return needs('Use set_stay to change the stay endpoints.');
  if (before && (before === current?.id || !saved.days[day].assigned.some((entry) => entry.id === before))) return needs('Identify a different order anchor on the target day.');
  const explicit = site.things.flatMap((thing) => thing.metadata?.tripState?.occurrences || []);
  const anchors = new Map([...explicit, ...rows].filter((entry) => entry.day === day).map((entry) => [entry.id, entry.before]));
  const visited = new Set([current?.id]);
  for (let anchor = before; anchor; anchor = anchors.get(anchor)) {
    if (visited.has(anchor)) return conflict('The requested order creates a cycle.');
    visited.add(anchor);
  }
  const time = args.time === undefined ? current?.time || null : validatedTime(context, args.time, args.time_evidence, !requireExisting);
  if (time === undefined || (requireExisting && !time)) return denied('Supply a valid proposed clock time or a time supported by customer wording.');
  const anchor = before || (current?.day === day ? current.before : undefined);
  const system = context.authority.source === 'system_plan';
  const planKey = system ? context.authority.planKey : null;
  const proposedBy = system && !(planKey && args.time_evidence) ? 'system' : 'customer';
  const samePlacement = current?.day === day && equal(current.time, time) && anchor === current.before;
  if (samePlacement && (system || current.proposed_by !== 'system')) return unchanged([current.id], item);
  if (system && current && current.proposed_by !== 'system') return denied('Customer or existing site placements take precedence.');
  const id = current?.id || String(intId(randomUUID()));
  const selector = occurrence || current?.selector;
  const next = { id, day, role, time, turn: context.turn, proposed_by: proposedBy,
    ...(planKey && proposedBy === 'system' ? { plan_key: planKey } : {}),
    ...(anchor ? { before: anchor } : {}), ...(selector ? { selector } : {}) };
  saveOccurrences(site, item, current ? rows.map((entry) => entry.id === id ? next : entry) : [...rows, next]);
  return changed([id], item);
}

function saveStay(site, saved, context, args) {
  const { hotel, check_in, check_out } = args;
  if (!Object.hasOwn(saved.items, hotel) || !Object.hasOwn(saved.days, check_in) || !Object.hasOwn(saved.days, check_out)) return needs('Identify the hotel and both stay days on this trip.');
  if (saved.items[hotel].type !== 'hotel') return conflict('The existing item is not a hotel.');
  if (!isValidTripStateItemLabel(saved.items[hotel].title)) return denied('The existing hotel needs a valid name.');
  if (saved.days[check_in].date > saved.days[check_out].date) return conflict('Check-out falls before check-in.');
  const row = storedThing(site, hotel);
  const info = row.metadata?.tripState;
  if (info?.stay?.turn > context.turn) return conflict('A later turn already updated this stay.');
  const rows = info?.occurrences || savedOccurrences(saved, hotel);
  const planKey = context.authority.source === 'system_plan' ? context.authority.planKey : null;
  const next = [...rows];
  const refs = [], updated = [];
  for (const role of ['check_in', 'check_out']) {
    const day = args[role];
    const matching = next.filter((entry) => entry.role === role);
    if (matching.length > 1) return conflict('Multiple existing stay endpoints need reconciliation.');
    const current = matching[0];
    if (planKey && current && current.proposed_by !== 'system') return denied('Customer or existing stay endpoints take precedence.');
    const time = args[`${role}_time`] === undefined ? current?.time || null
      : validatedTime(context, args[`${role}_time`], args[`${role}_evidence`], Boolean(planKey));
    if (time === undefined) return denied('The requested stay time needs matching customer wording.');
    const id = current?.id || String(intId(randomUUID()));
    refs.push(id);
    if (current?.day === day && equal(time, current.time)) continue;
    const occurrence = { id, day, role, time, turn: context.turn,
      ...(planKey ? { proposed_by: 'system', plan_key: planKey } : {}),
    };
    if (current) next[next.indexOf(current)] = occurrence;
    else next.push(occurrence);
    updated.push(id);
  }
  if (!updated.length && info?.stay?.check_in === check_in && info.stay.check_out === check_out) return unchanged(refs, hotel);
  saveOccurrences(site, hotel, next);
  row.metadata.tripState.stay = { check_in, check_out, via: 'chat_action', turn: context.turn,
    ...(planKey ? { plan_key: planKey } : {}),
  };
  return changed([hotel, ...updated], hotel);
}

function promoteSearch(site, saved, context, args) {
  const { candidate, day, role, time, time_evidence, replace_hotel: replacement } = args;
  const system = context.authority.source === 'system_plan';
  if (!validTripStateId(candidate) || (!system && !context.authority.selectedCandidates?.includes(candidate))) {
    return needs('Identify an authorized search candidate.');
  }
  if (time != null && (day == null || role == null)) return needs('Supply a day and role for the time.');
  const selection = context.state.candidates?.[candidate];
  const scoped = context.state.research?.key && context.authority.researchKey === context.state.research.key;
  if (replacement && (!Object.hasOwn(saved.items, replacement) || saved.items[replacement].type !== 'hotel')) return conflict('The replacement target is not an existing hotel.');
  if (!scoped && (system || !selection)) return conflict('The selected candidate is outside the current search scope.');
  const existing = Object.entries(saved.items).find(([, item]) => item.candidate_id === candidate)?.[0];
  if (existing && !isValidTripStateItemLabel(saved.items[existing].title)) return denied('The existing item needs a valid name.');
  let item = existing;
  let created = false;
  if (replacement && item && replacement !== item) return conflict('The selected candidate is already saved as another item.');
  if (!item) {
    if (!scoped || !['vk_search', 'tavily'].includes(selection?.source) || !validTripStateId(selection.result_id)
      || !tripItemKinds.has(selection.type)
      || !context.state.research.areas.some((area) => normalizeTripThingName(area) === normalizeTripThingName(selection.area))) {
      return conflict('The selected candidate is outside the current search scope.');
    }
    const { result_id: providerId, type, title } = selection;
    if (!isValidTripStateItemLabel(title)) return denied('The selected search result needs a valid place name.');
    const provider = site.things.find((row) => row.metadata?.tripState?.provider === providerId);
    if (provider) item = String(intId(provider.id));
    const { sameType, wrongType } = matchingItems(saved, { type, label: title }, {});
    if (wrongType || (provider && saved.items[item]?.type !== type)) return conflict('The matching site item has a different type.');
    if (!item && !replacement && sameType.length > 1) return needs('Identify the exact existing site item.');
    if (!item && !replacement && sameType.length === 1) {
      const named = sameType[0][0];
      if (!storedThing(site, named).metadata?.tripState?.provider) item = named;
    }
    if (replacement && (type !== 'hotel' || saved.items[replacement].basis !== 'placeholder'
      || (item && item !== replacement) || sameType.some(([key]) => key !== replacement))) return conflict('Select an unambiguous hotel placeholder to enrich.');
    const target = item || replacement;
    if (provider && !replacement) {
      item = String(intId(provider.id));
    } else {
      item = persistItem(site, target ? storedThing(site, target) : null, type, title, {
        via: 'search', turn: context.turn, basis: 'verified_place', candidate_id: candidate, provider: providerId,
      });
      created = true;
    }
  }
  if (day != null || role != null) {
    return placeSavedItem(site, saved, context, { item, day, role, time, time_evidence,
      type: selection?.type, title: selection?.title, created });
  }
  return created ? changed([item], item) : unchanged([item], item);
}

function personNameTokens(value) {
  return String(value || '').normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}]+/gu) || [];
}

function matchingHeldInviteName(left, right) {
  const a = personNameTokens(left);
  const b = personNameTokens(right);
  if (!a.length || !b.length) return false;
  if (a.join(' ') === b.join(' ')) return true;
  return (a.length === 1 || b.length === 1) && a[0] === b[0];
}

function preferFullPersonName(existingName, incomingName) {
  const a = String(existingName || '').trim();
  const b = String(incomingName || '').trim();
  if (!a) return b;
  if (!b) return a;
  const aTokens = personNameTokens(a);
  const bTokens = personNameTokens(b);
  if (bTokens.length !== aTokens.length) return bTokens.length > aTokens.length ? b : a;
  return b.length > a.length ? b : a;
}

function heldInviteId(tripId, name) {
  return `hold-${digestTripState([tripId, normalizeTripThingName(name)]).slice(0, 40)}`;
}

export function upsertHeldInvite(invites, { tripId, name, access, turn }) {
  const map = invites && typeof invites === 'object' ? invites : {};
  const trimmed = String(name || '').trim();
  const existingEntry = Object.entries(map).find(([, entry]) => entry?.status === 'held' && matchingHeldInviteName(entry.name, trimmed));
  const id = existingEntry ? existingEntry[0] : heldInviteId(tripId, trimmed);
  const current = map[id];
  if (current?.turn > turn) return { status: 'conflict', id };
  const mergedName = preferFullPersonName(current?.name, trimmed);
  if (current?.status === 'held' && current.access === access && current.name === mergedName) {
    return { status: 'no_change', id, record: current };
  }
  const record = { name: mergedName, access, status: 'held', via: 'chat_action', turn };
  map[id] = record;
  return { status: 'applied', id, record };
}

function holdInvite(site, saved, context, args) {
  const { name, access } = args;
  if (typeof name !== 'string' || name.length > 280 || !['view', 'edit', 'collaborator'].includes(access)) return needs('Supply a name and access level.');
  if (!hasExplicitAccessGrant(context, name, access)) return denied('An explicit access request from the owner is required.');
  site.invites = site.invites && typeof site.invites === 'object' ? site.invites : {};
  const outcome = upsertHeldInvite(site.invites, { tripId: context.tripId, name, access, turn: context.turn });
  if (outcome.status === 'conflict') return conflict('A later turn already updated this held invite.');
  if (outcome.status === 'no_change') return unchanged([outcome.id]);
  return changed([outcome.id]);
}

const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function inviteCollaborator(site, saved, context, args) {
  const { name, email, access, send_request: sendRequest } = args;
  if (typeof name !== 'string' || !name.trim() || name.length > 280
    || !['view', 'edit', 'collaborator'].includes(access)
    || typeof sendRequest !== 'boolean') {
    return needs('Supply name, email, access level, and send_request flag.');
  }
  site.invites = site.invites && typeof site.invites === 'object' ? site.invites : {};
  const trimmedName = name.trim();
  if (!sendRequest) {
    if (!hasExplicitAccessGrant(context, trimmedName, access) && !hasExplicitInviteSend(context, trimmedName, email, access)) {
      return denied('An explicit access request from the owner is required.');
    }
    const outcome = upsertHeldInvite(site.invites, { tripId: context.tripId, name: trimmedName, access, turn: context.turn });
    if (outcome.status === 'conflict') return conflict('A later turn already updated this held invite.');
    if (outcome.status === 'no_change') return unchanged([outcome.id]);
    return changed([outcome.id]);
  }
  const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!normalizedEmail || normalizedEmail.length > 180 || !SIMPLE_EMAIL_RE.test(normalizedEmail)) {
    return needs('Supply a valid recipient email address to send an invite.');
  }
  if (!hasExplicitInviteSend(context, trimmedName, normalizedEmail, access)) {
    return denied('An explicit send request from the owner with recipient name and email is required.');
  }
  const existingEntry = Object.entries(site.invites).find(([, entry]) => entry?.name && matchingHeldInviteName(entry.name, trimmedName));
  const id = existingEntry ? existingEntry[0]
    : `invite-${digestTripState([context.tripId, normalizeTripThingName(trimmedName), normalizedEmail]).slice(0, 40)}`;
  const current = site.invites[id];
  if (current?.turn > context.turn) return conflict('A later turn already updated this invite.');
  const mergedName = preferFullPersonName(current?.name, trimmedName);
  if (['queued', 'sent'].includes(current?.status) && current.access === access && current.name === mergedName) {
    return unchanged([id]);
  }
  site.invites[id] = { name: mergedName, access, status: 'queued', via: 'chat_action', turn: context.turn };
  return changed([id]);
}

function thingUndoShape(row) {
  if (!row) return null;
  return {
    id: row.id,
    category: row.category ?? null,
    title: row.title ?? null,
    metadata: row.metadata ?? {},
    source: row.source ?? 'customer',
  };
}

export function buildUndoSnapshot(beforeSite, afterSite, refs) {
  const beforeThings = new Map((beforeSite.things || []).map((row) => [row.id, row]));
  const afterThings = new Map((afterSite.things || []).map((row) => [row.id, row]));
  const modifiedThings = [];
  const addedThings = [];
  for (const [id, before] of beforeThings) {
    const after = afterThings.get(id) ?? null;
    if (!equal(thingUndoShape(before), thingUndoShape(after))) {
      modifiedThings.push({ id, before: structuredClone(before), after: thingUndoShape(after) });
    }
  }
  for (const [id, after] of afterThings) {
    if (!beforeThings.has(id)) addedThings.push({ id, after: thingUndoShape(after) });
  }
  const beforeInvites = beforeSite.invites || {};
  const afterInvites = afterSite.invites || {};
  const modifiedInvites = [];
  const addedInvites = [];
  for (const [id, before] of Object.entries(beforeInvites)) {
    const after = Object.hasOwn(afterInvites, id) ? afterInvites[id] : null;
    if (!equal(before, after)) modifiedInvites.push({ id, before: structuredClone(before), after: structuredClone(after) });
  }
  for (const [id, after] of Object.entries(afterInvites)) {
    if (!Object.hasOwn(beforeInvites, id)) addedInvites.push({ id, after: structuredClone(after) });
  }
  return {
    refs: [...new Set(refs)],
    modifiedThings,
    addedThings,
    modifiedInvites,
    addedInvites,
  };
}

function undoAction(site, saved, context, args) {
  const { edit_id: editId } = args;
  if (!validTripStateId(editId)) return needs('Supply a valid edit receipt ID to undo.');
  const target = site.receipts?.[editId] || context.undoRecords?.get?.(editId) || null;
  if (!target) return needs('Identify a supported edit receipt on this trip.');
  const undo = target.undo;
  if (!undo || !Array.isArray(undo.refs) || !undo.refs.length) return conflict('This edit cannot be undone.');
  const byThingId = new Map((site.things || []).map((row) => [row.id, row]));
  const invites = site.invites && typeof site.invites === 'object' ? site.invites : {};
  let anyPending = false;
  for (const entry of undo.modifiedThings || []) {
    const current = thingUndoShape(byThingId.get(entry.id) ?? null);
    if (equal(current, thingUndoShape(entry.before))) continue;
    if (!equal(current, thingUndoShape(entry.after))) return conflict('A later edit changed this item.');
    anyPending = true;
  }
  for (const entry of undo.addedThings || []) {
    const current = thingUndoShape(byThingId.get(entry.id) ?? null);
    if (current === null) continue;
    if (!equal(current, thingUndoShape(entry.after))) return conflict('A later edit changed this item.');
    anyPending = true;
  }
  for (const entry of undo.modifiedInvites || []) {
    const current = Object.hasOwn(invites, entry.id) ? invites[entry.id] : null;
    if (equal(current, entry.before)) continue;
    if (!equal(current, entry.after)) return conflict('A later edit changed this invite.');
    anyPending = true;
  }
  for (const entry of undo.addedInvites || []) {
    const current = Object.hasOwn(invites, entry.id) ? invites[entry.id] : null;
    if (current === null) continue;
    if (!equal(current, entry.after)) return conflict('A later edit changed this invite.');
    anyPending = true;
  }
  if (!anyPending) return unchanged(undo.refs);
  const removedThingIds = new Set((undo.addedThings || []).map(({ id }) => id));
  const restoredById = new Map((undo.modifiedThings || []).map(({ id, before }) => [id, before]));
  const nextThings = [];
  for (const row of site.things || []) {
    if (removedThingIds.has(row.id)) continue;
    if (restoredById.has(row.id)) {
      const before = restoredById.get(row.id);
      restoredById.delete(row.id);
      if (before) nextThings.push(structuredClone(before));
    } else {
      nextThings.push(row);
    }
  }
  for (const before of restoredById.values()) {
    if (before) nextThings.push(structuredClone(before));
  }
  site.things = nextThings;
  site.invites = { ...invites };
  for (const { id } of undo.addedInvites || []) delete site.invites[id];
  for (const { id, before } of undo.modifiedInvites || []) {
    if (before) site.invites[id] = structuredClone(before);
    else delete site.invites[id];
  }
  return changed(undo.refs);
}

function clearDanglingAnchors(site, removedIds) {
  if (!removedIds.size) return;
  for (const row of site.things) {
    const occs = row.metadata?.tripState?.occurrences;
    if (!Array.isArray(occs) || !occs.some((entry) => removedIds.has(entry.before))) continue;
    row.metadata = {
      ...row.metadata,
      tripState: {
        ...row.metadata.tripState,
        occurrences: occs.map((entry) => {
          if (!removedIds.has(entry.before)) return entry;
          const { before, ...kept } = entry;
          return kept;
        }),
      },
    };
  }
}

function removeItem(site, saved, context, args) {
  const { item, day, occurrence } = args;
  if (!Object.hasOwn(saved.items, item)) return needs('Identify an existing item on this trip to remove.');
  if (day != null && !Object.hasOwn(saved.days, day)) return needs('Identify a day on this trip.');
  if (occurrence != null && !validTripStateId(occurrence)) return needs('Identify an occurrence on this trip.');
  const thing = storedThing(site, item);
  if (!thing) return needs('Identify an existing item on this trip to remove.');
  const rows = thing.metadata?.tripState?.occurrences || savedOccurrences(saved, item);
  if (day != null || occurrence != null) {
    const matched = rows.filter((entry) => (occurrence == null || entry.id === occurrence || entry.selector === occurrence)
      && (day == null || entry.day === day));
    if (!matched.length) return unchanged([item], item);
    const removedIds = new Set(matched.map((entry) => entry.id));
    const remaining = rows.filter((entry) => !removedIds.has(entry.id));
    saveOccurrences(site, item, remaining);
    if (thing.metadata?.tripState?.stay && !remaining.some((entry) => entry.role === 'check_in' || entry.role === 'check_out')) {
      delete thing.metadata.tripState.stay;
    }
    clearDanglingAnchors(site, removedIds);
    return changed([...removedIds], item);
  }
  const removedIds = new Set(savedOccurrences(saved, item).map((entry) => entry.id));
  site.things = site.things.filter((row) => row !== thing);
  clearDanglingAnchors(site, removedIds);
  return changed([item, ...removedIds], item);
}

export const siteActionWriters = {
  place_on_day: visitOnDay,
  remove_item: removeItem,
  set_time: (site, saved, context, args) => visitOnDay(site, saved, context, args, true),
  set_stay: saveStay,
  add_named_item: newNamedItem,
  add_from_search: promoteSearch,
  hold_invite: holdInvite,
  invite_collaborator: inviteCollaborator,
  undo: undoAction,
};
