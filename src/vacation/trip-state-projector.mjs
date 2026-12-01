import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { tripStateCapabilities } from './trip-state-action-registry.mjs';
import { allowsRemovedTarget } from './trip-state-action-input.mjs';
import { digestTripState, readTripStateSite, sanitizeCustomerTripTitle, tripStateBacking, tripStateSiteLocked } from './trip-state-action-site.mjs';
import { deriveTripStateSteering } from './trip-state-steering.mjs';
import { isGenericTravelerDescriptor } from './trip-state-traveler-filter.mjs';
import { intId } from './intake-shared-trip.mjs';
import schema from './trip-state.schema.json' with { type: 'json' };

const ajv = new Ajv2020({ strictRequired: false, strictTypes: false });
addFormats(ajv);
const validState = ajv.compile(schema);
const validSaved = ajv.compile({ ...schema.$defs.saved, $defs: schema.$defs });
const validFact = ajv.compile(schema.$defs.fact);
const validTraveler = ajv.compile({ ...schema.$defs.traveler, $defs: schema.$defs });
const validInvite = ajv.compile({ ...schema.$defs.invite, $defs: schema.$defs });
const validStatus = ajv.compile({ ...schema.$defs.status, $defs: schema.$defs });
const validResearch = ajv.compile({ ...schema.$defs.research, $defs: schema.$defs });
const validCandidate = ajv.compile({ ...schema.$defs.candidate, $defs: schema.$defs });
const validStep = ajv.compile({ ...schema.$defs.step, $defs: schema.$defs });
const actions = new Set(schema.$defs.action.properties.op.enum);
const idPattern = new RegExp(schema.$defs.id.pattern);
const isoDate = /^\d{4}-\d{2}-\d{2}$/;
const budgetDisclosure = /(?:\$|USD\s*)\d[\d,]*(?:\.\d\d)?|\b(?:on a budget|budget-friendly|inexpensive|low-cost)\b/i;
const paceDisclosure = /\b(?:slow|relaxed|easy|leisurely|low[- ]key)\s+(?:pace|days|trip)|\b(?:take it easy|don't pack|downtime|one (?:activity|thing) per day)\b/i;
const RELATION_WORDS = 'husband|wife|spouse|partner|son|daughter|child|kid|mother|mom|father|dad|parent|sister|brother|grandmother|grandma|grandfather|grandpa|aunt|uncle|cousin|niece|nephew|fiance|fiancee|friend';
const SPOUSE_RELATIONS = new Set(['husband', 'wife', 'spouse', 'partner']);
const CHILD_RELATIONS = new Set(['child', 'son', 'daughter']);
const UNNAMED_SPOUSE_RE = /\b(?:my|our)\s+(husband|wife|spouse|partner)\b/i;
const CHILD_CONTEXT_RE = /\b(?:kids?|children|sons?|daughters?|\d{1,2}[- ]year[- ]olds?)\b/i;
const CHILD_AGE_PATTERNS = [
  /\b(?:kids?|children|sons?|daughters?)\s*(?:,\s*)?(?:ages?\s+)?(\d{1,2})(?:\s*(?:and|,|&)\s*(\d{1,2}))?(?:\s*(?:and|,|&)\s*(\d{1,2}))?\b/gi,
  /\bages?\s+(\d{1,2})(?:\s*(?:and|,|&)\s*(\d{1,2}))?(?:\s*(?:and|,|&)\s*(\d{1,2}))?\b/gi,
  /\b(\d{1,2})[- ]year[- ]olds?\b/gi,
];

function escapeRegExp(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function nameTokens(value) {
  return String(value || '').normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}]+/gu) || [];
}

function namesMatchFirstOrFull(left, right) {
  const a = nameTokens(left);
  const b = nameTokens(right);
  if (!a.length || !b.length) return false;
  if (a.join(' ') === b.join(' ')) return true;
  return (a.length === 1 || b.length === 1) && a[0] === b[0];
}

function preferFullName(existing, incoming) {
  const a = String(existing || '').trim();
  const b = String(incoming || '').trim();
  if (!a) return b || null;
  if (!b) return a || null;
  const aTokens = nameTokens(a);
  const bTokens = nameTokens(b);
  if (bTokens.length !== aTokens.length) return bTokens.length > aTokens.length ? b : a;
  return b.length > a.length ? b : a;
}

function normalizeRelation(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw || raw.length > 80) return null;
  if (raw === 'kid') return 'child';
  return raw;
}

function relationForNameInText(name, text) {
  const source = String(text || '');
  const trimmed = String(name || '').trim();
  if (!source || !trimmed) return null;
  const first = trimmed.split(/\s+/)[0];
  const forms = first && first.toLowerCase() !== trimmed.toLowerCase() ? [trimmed, first] : [trimmed];
  for (const form of forms) {
    const escaped = escapeRegExp(form);
    const before = source.match(new RegExp(`\\b(?:my|our)\\s+(${RELATION_WORDS})(?:\\s*,)?\\s+${escaped}\\b`, 'i'));
    if (before) return normalizeRelation(before[1]);
    const after = source.match(new RegExp(`\\b${escaped}\\b\\s*(?:,|\\(|is\\s+|as\\s+)?\\s*(?:my|our)\\s+(${RELATION_WORDS})\\b`, 'i'));
    if (after) return normalizeRelation(after[1]);
    const paren = source.match(new RegExp(`\\b${escaped}\\b\\s*\\(\\s*(${RELATION_WORDS})\\s*\\)`, 'i'));
    if (paren) return normalizeRelation(paren[1]);
  }
  return null;
}

function ageForNameInText(name, text) {
  const source = String(text || '');
  const trimmed = String(name || '').trim();
  if (!source || !trimmed) return null;
  const first = trimmed.split(/\s+/)[0];
  const forms = first && first.toLowerCase() !== trimmed.toLowerCase() ? [trimmed, first] : [trimmed];
  for (const form of forms) {
    const escaped = escapeRegExp(form);
    const after = source.match(new RegExp(`\\b${escaped}\\b\\s*(?:is\\s+|,\\s*|\\(\\s*)(?:age\\s+)?(\\d{1,2})(?:\\s*[- ]?year[- ]?old)?\\b`, 'i'));
    if (after) {
      const value = Number(after[1]);
      if (value >= 0 && value <= 17) return String(value);
    }
    const before = source.match(new RegExp(`\\b(\\d{1,2})[- ]year[- ]old\\s+${escaped}\\b`, 'i'));
    if (before) {
      const value = Number(before[1]);
      if (value >= 0 && value <= 17) return String(value);
    }
  }
  return null;
}

function childAgesInText(text) {
  const source = String(text || '');
  if (!CHILD_CONTEXT_RE.test(source)) return [];
  const ages = [];
  for (const pattern of CHILD_AGE_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of source.matchAll(pattern)) {
      for (const group of match.slice(1)) {
        if (!group) continue;
        const num = Number(group);
        if (Number.isInteger(num) && num >= 0 && num <= 17) ages.push(String(num));
      }
    }
  }
  return [...new Set(ages)];
}

function relationsConflict(left, right) {
  if (!left || !right || left === right) return false;
  if (CHILD_RELATIONS.has(left) && CHILD_RELATIONS.has(right)) return false;
  if (SPOUSE_RELATIONS.has(left) && SPOUSE_RELATIONS.has(right)) return false;
  return true;
}

function sameTraveler(existing, incoming) {
  if (existing.name && incoming.name) {
    if (!namesMatchFirstOrFull(existing.name, incoming.name)) return false;
    if (relationsConflict(existing.relation, incoming.relation)) return false;
    if (existing.age && incoming.age && existing.age !== incoming.age) return false;
    return true;
  }
  if (existing.relation === 'self' && incoming.relation === 'self') return true;
  if (SPOUSE_RELATIONS.has(existing.relation) && SPOUSE_RELATIONS.has(incoming.relation)) {
    return !existing.name || !incoming.name || namesMatchFirstOrFull(existing.name, incoming.name);
  }
  if (CHILD_RELATIONS.has(existing.relation) && CHILD_RELATIONS.has(incoming.relation)
    && existing.age && incoming.age && existing.age === incoming.age) {
    return !existing.name || !incoming.name || namesMatchFirstOrFull(existing.name, incoming.name);
  }
  return false;
}

function mergeTravelerRecord(existing, incoming) {
  const name = preferFullName(existing.name, incoming.name);
  const relation = existing.relation === 'self' || incoming.relation === 'self'
    ? 'self'
    : (existing.relation || incoming.relation || null);
  const age = existing.age || incoming.age || null;
  const changed = name !== existing.name || relation !== existing.relation || age !== existing.age;
  return {
    name,
    relation,
    age,
    via: existing.via || incoming.via,
    turn: changed ? Math.max(existing.turn, incoming.turn) : existing.turn,
  };
}

function mergeTravelers(previous, incoming, validate) {
  const merged = [];
  for (const source of [previous || {}, incoming || {}]) {
    for (const [id, raw] of Object.entries(source)) {
      if (!idPattern.test(id) || !validate(raw)) continue;
      const entry = {
        ...raw,
        name: raw.name ? String(raw.name).trim() : null,
        relation: normalizeRelation(raw.relation),
        age: raw.age ? String(raw.age).trim() : null,
      };
      if (!validate(entry)) continue;
      const matchIndex = merged.findIndex(([, existing]) => sameTraveler(existing, entry));
      if (matchIndex >= 0) {
        const [existingId, existing] = merged[matchIndex];
        const combined = mergeTravelerRecord(existing, entry);
        if (validate(combined)) merged[matchIndex] = [existingId, combined];
      } else {
        merged.push([id, entry]);
      }
    }
  }
  return Object.fromEntries(merged);
}

function mergeInvites(previousInvites, siteInvites, collaborators) {
  const activeCollaboratorNames = Object.values(collaborators || {})
    .filter((member) => member?.status === 'active' && member?.name)
    .map((member) => member.name);
  const isActiveCollaborator = (name) => Boolean(name && activeCollaboratorNames.some((active) => namesMatchFirstOrFull(active, name)));
  const entries = [];
  const put = (id, invite, allowOverwrite = true) => {
    if (!idPattern.test(id) || !validInvite(invite)) return;
    const exactIndex = entries.findIndex(([existingId]) => existingId === id);
    if (exactIndex >= 0) {
      if (allowOverwrite) entries[exactIndex] = [id, invite];
      return;
    }
    if (invite.status === 'held' && invite.name) {
      const heldIndex = entries.findIndex(([, existing]) => existing.status === 'held' && namesMatchFirstOrFull(existing.name, invite.name));
      if (heldIndex >= 0) {
        if (allowOverwrite) {
          const [existingId, existing] = entries[heldIndex];
          entries[heldIndex] = [existingId, {
            ...invite,
            name: preferFullName(existing.name, invite.name),
            turn: Math.max(existing.turn, invite.turn),
          }];
        }
        return;
      }
    }
    entries.push([id, invite]);
  };
  for (const [id, invite] of Object.entries(previousInvites || {})) {
    if (invite?.status !== 'held') continue;
    if (isActiveCollaborator(invite.name)) continue;
    put(id, invite, false);
  }
  for (const [id, invite] of Object.entries(siteInvites || {})) {
    put(id, invite, true);
  }
  return Object.fromEntries(entries);
}

export function assertTripState(state) {
  if (!validState(state)) throw new TypeError(`Invalid Trip State: ${ajv.errorsText(validState.errors)}`);
}

function emptySaved(turn) {
  return {
    site_revision: 'unavailable', read: 'unavailable',
    trip: { title: null, destination: null, start: null, end: null, via: 'legacy_site', turn },
    days: {}, items: {}, unassigned: [], lodging: {}, flights: {}, ground: {},
    travelers: {}, collaborators: {}, invites: {},
  };
}

function proposedBy(value, entry) {
  if (value === 'customer' || value === 'system') return value;
  return entry.via === 'customer_named' || entry.via === 'chat_action' ? 'customer' : 'system';
}

function unreadSaved(previous, turn, travelers) {
  const saved = previous || emptySaved(turn);
  return { ...saved, read: saved.read === 'unavailable' ? 'unavailable' : 'stale', travelers };
}

function projectSaved(site, previous, turn, travelers) {
  if (!site || tripStateBacking(site.trip) !== 'intake') return unreadSaved(previous, turn, travelers);
  const read = readTripStateSite(site, previous, turn);
  const items = { ...read.items };
  const days = { ...read.days };
  const metadata = new Map(site.things.map((thing) => [String(intId(thing.id)), thing.metadata?.tripState]));
  const occurrences = new Map(site.things.flatMap((thing) =>
    (thing.metadata?.tripState?.occurrences || []).map((row) => [row.id, row])));
  for (const [id, item] of Object.entries(items)) {
    items[id] = { ...item, proposed_by: proposedBy(metadata.get(id)?.proposed_by, item) };
  }
  for (const [id, day] of Object.entries(days)) {
    days[id] = { ...day, assigned: day.assigned.map((row) => ({
      ...row, proposed_by: proposedBy(occurrences.get(row.id)?.proposed_by, row),
    })) };
  }
  const collaborators = site.collaborators || {};
  const invites = mergeInvites(previous?.invites, site.invites, collaborators);
  const trip = { ...read.trip, title: sanitizeCustomerTripTitle(read.trip.title) };
  const saved = {
    ...read, trip, items, days, travelers, collaborators, invites,
  };
  return validSaved(saved) ? saved : unreadSaved(previous, turn, travelers);
}

function turnDisclosures({ classification, text, turn, savedTrip, previousTravelers }) {
  if (classification?.ok !== true || !text) return {};
  const request = text.toLowerCase();
  const accessRequest = classification.inviteeName || classification.understanding?.intent?.asksAccess
    || classification.understanding?.intent?.pullsAccess;
  const relations = { owner: 'self', child: 'child', ...(accessRequest ? {} : { collaborator: null }) };
  const roster = (classification.roster || []).filter(({ role, name }) => Object.hasOwn(relations, role)
    && typeof name === 'string' && name.trim() && !isGenericTravelerDescriptor(name) && request.includes(name.toLowerCase()));
  const travelers = {};
  for (const entry of roster) {
    const name = entry.name.trim();
    const statedRelation = normalizeRelation(entry.relation) || relationForNameInText(name, text);
    const relation = entry.role === 'owner'
      ? 'self'
      : entry.role === 'child'
        ? 'child'
        : statedRelation;
    const age = Number.isFinite(entry.age) ? String(entry.age) : ageForNameInText(name, text);
    const id = `traveler-${digestTripState(name.toLowerCase()).slice(0, 24)}`;
    travelers[id] = { name, relation, age, via: 'intake', turn };
  }
  if (accessRequest && previousTravelers) {
    for (const [id, existing] of Object.entries(previousTravelers)) {
      if (!existing?.name || existing.relation) continue;
      const statedRelation = relationForNameInText(existing.name, text);
      if (statedRelation) {
        travelers[id] = { ...existing, relation: statedRelation, turn };
      }
    }
  }
  const existingAndCurrent = [...Object.values(previousTravelers || {}), ...Object.values(travelers)];
  const unnamedSpouse = UNNAMED_SPOUSE_RE.exec(text)?.[1]?.toLowerCase() || null;
  if (unnamedSpouse && !existingAndCurrent.some((entry) => SPOUSE_RELATIONS.has(entry?.relation))) {
    travelers[`traveler-${unnamedSpouse}`] = { name: null, relation: unnamedSpouse, age: null, via: 'intake', turn };
  }
  const coveredChildAges = new Set(
    existingAndCurrent.filter((entry) => CHILD_RELATIONS.has(entry?.relation) && entry?.age).map((entry) => String(entry.age)),
  );
  for (const age of childAgesInText(text)) {
    if (coveredChildAges.has(age)) continue;
    coveredChildAges.add(age);
    travelers[`traveler-child-${age}`] = { name: null, relation: 'child', age, via: 'intake', turn };
  }
  const facts = Object.fromEntries(Object.entries(travelers)
    .filter(([, entry]) => Boolean(entry.name))
    .map(([id, { name }]) => [id, { kind: 'party', value: name, turn }]));
  const { destination, hasDates, startDate, endDate } = classification;
  if (destination && request.includes(destination.toLowerCase())) facts.dest = { kind: 'destination', value: destination, turn };
  const validDates = hasDates === true && isoDate.test(String(startDate || '')) && isoDate.test(String(endDate || '')) && startDate <= endDate;
  const textYears = [...new Set([...String(text).matchAll(/\b(20\d{2})\b/g)].map((match) => match[1]))];
  const yearsMatchText = !textYears.length
    || (textYears.includes(String(startDate).slice(0, 4)) && textYears.includes(String(endDate).slice(0, 4)));
  const matchesSavedDates = !savedTrip?.start || !savedTrip?.end
    || (startDate === savedTrip.start && endDate === savedTrip.end);
  if (validDates && yearsMatchText && matchesSavedDates) {
    facts.dates = { kind: 'dates', value: `${startDate} – ${endDate}`, turn };
  }
  const party = String(classification.planningParty || '').trim();
  if (party && request.includes(party.toLowerCase())) facts.party = { kind: 'party', value: party.slice(0, 280), turn };
  for (const entry of (Array.isArray(classification.planningWants) ? classification.planningWants : []).slice(0, 8)) {
    const value = String(entry?.value || '').trim();
    if (!value || !request.includes(value.toLowerCase())) continue;
    const category = entry.category;
    const id = `want-${digestTripState([category, value.toLowerCase()]).slice(0, 24)}`;
    facts[id] = { kind: 'preference', value: value.slice(0, 280), category, turn };
  }
  const budgetMatch = text.match(budgetDisclosure)?.[0];
  if (budgetMatch) facts.budget = { kind: 'budget', value: budgetMatch.slice(0, 280), turn };
  const paceMatch = text.match(paceDisclosure)?.[0];
  if (paceMatch) facts.pace = { kind: 'pace', value: paceMatch.slice(0, 280), turn };
  return { travelers, facts };
}

function mergeDisclosures(previous, delta, validate) {
  return { ...previous, ...Object.fromEntries(Object.entries(delta || {})
    .filter(([id, value]) => idPattern.test(id) && validate(value))) };
}

function targetIndex(saved) {
  const targets = new Map(Object.entries(saved.items).map(([id, item]) => [id, {
    item, stay: saved.lodging[id], flight: saved.flights[id], ride: saved.ground[id],
  }]));
  for (const [day, { assigned }] of Object.entries(saved.days)) {
    for (const row of assigned) targets.set(row.id, { day, row });
  }
  for (const [id, invite] of Object.entries(saved.invites)) targets.set(id, { invite });
  return targets;
}

function verifiedTarget(targets, saved, record, ref, entryOp) {
  const target = targets.get(ref);
  if (!target) return allowsRemovedTarget(record, entryOp || record.op, ref) && record.proof?.[ref] === digestTripState(null);
  const observed = digestTripState(target);
  const legacyTarget = structuredClone(target);
  if (legacyTarget.row) delete legacyTarget.row.proposed_by;
  if (legacyTarget.item) delete legacyTarget.item.proposed_by;
  if (![observed, digestTripState(legacyTarget)].includes(record.proof?.[ref])) return false;
  const anchor = record.order?.[ref];
  if (!anchor) return true;
  const assigned = saved.days[target.day]?.assigned || [];
  return assigned.findIndex(({ id }) => id === anchor) > assigned.findIndex(({ id }) => id === ref);
}

function projectReceipts({ receipts, saved, tripId, requestId, turn }) {
  const targets = saved.read === 'current' ? targetIndex(saved) : new Map();
  const statuses = new Map();
  const mutations = new Map();
  function add(entry, record) {
    if (!actions.has(entry.op) || !entry.outcome) return;
    const { detail, result, refs } = entry.outcome;
    if (!Array.isArray(refs)) return;
    const verified = [...new Set(refs)].filter((id) => verifiedTarget(targets, saved, record, id, entry.op));
    const success = ['applied', 'no_change', 'partial'].includes(result);
    const status = {
      op: entry.op, receipt: entry.receipt, turn,
      result: success && verified.length === 0 ? 'pending_readback'
        : success && verified.length < new Set(refs).size ? 'partial' : result,
      detail: success && verified.length !== new Set(refs).size ? 'Site readback did not confirm every receipt target.' : detail,
      refs: success ? verified : [...new Set(refs)],
    };
    if (!validStatus(status)) return;
    statuses.set(status.receipt, status);
    return result === 'applied' || result === 'partial'
      ? verified.filter((id) => Object.hasOwn(record.changes || {}, id)) : [];
  }
  for (const { operation_key: operationKey, record } of receipts) {
    if (!record) continue;
    const children = record.children || [];
    const receipt = `r-${digestTripState([tripId, requestId, operationKey]).slice(0, 48)}`;
    const op = record.op || (children.length ? 'save_plan' : null);
    const topLevelRefs = add({ op, receipt, outcome: record.outcome }, record) || [];
    const refs = children.length
      ? [...new Set(children.flatMap((child) => add(child, record) || []))]
      : topLevelRefs;
    if (op && refs.length) mutations.set(receipt, { op, receipt, refs, turn });
  }
  return { last_actions: [...mutations.values()], tool_status: [...statuses.values()] };
}

function placedBuildCounts(saved, actions) {
  const refs = new Set(actions.filter(({ op }) => op === 'save_plan').flatMap(({ refs }) => refs));
  const items = new Set(Object.values(saved.days).flatMap(({ assigned }) => assigned)
    .filter(({ id }) => refs.has(id)).map(({ item }) => item));
  const counts = {};
  for (const id of items) {
    const item = saved.items[id];
    if (!item || item.basis === 'plan_block' || item.basis === 'placeholder') continue;
    counts[item.type] = (counts[item.type] || 0) + 1;
  }
  return counts;
}

export function projectTripState({
  trip, site, requestId, turn, revision, phase = 'reply_ready', previous,
  receipts = [], disclosures, travelers, classification, text, grant, env,
  research, candidates, nextSteps,
}) {
  const activeTrip = site?.trip || trip;
  const savedTrip = {
    start: activeTrip?.start_date || previous?.saved?.trip?.start || null,
    end: activeTrip?.end_date || previous?.saved?.trip?.end || null,
  };
  const turnFacts = turnDisclosures({
    classification, text, turn, savedTrip, previousTravelers: previous?.saved?.travelers,
  });
  const newTravelers = { ...turnFacts.travelers, ...travelers };
  const newDisclosures = { ...turnFacts.facts, ...disclosures };
  const saved = projectSaved(site, previous?.saved, turn,
    mergeTravelers(previous?.saved?.travelers, newTravelers, validTraveler));
  const disclosed = mergeDisclosures(previous?.disclosed, newDisclosures, validFact);
  const { last_actions, tool_status } = projectReceipts({ receipts, saved, tripId: trip.id, requestId, turn });
  const capabilities = tripStateCapabilities({
    env, trip: site?.trip || trip, grant,
    backing: tripStateBacking(site?.trip || trip), locked: tripStateSiteLocked(site?.trip || trip),
    read: saved.read, emailHeld: Object.values(saved.invites).some(({ status }) => status === 'held'),
  });
  const hasResearch = Boolean(research && validResearch(research));
  const nextResearch = hasResearch ? research : (previous?.research || { key: null, state: 'waiting', turn, areas: [], gaps: [] });
  const measuredResearch = hasResearch && research.build
    ? { ...research, build: { ...research.build, items_by_type: placedBuildCounts(saved, last_actions) } }
    : nextResearch;
  const hasCandidates = candidates != null && typeof candidates === 'object' && !Array.isArray(candidates);
  const nextCandidates = hasCandidates
    ? Object.fromEntries(Object.entries(candidates).filter(([id, value]) => idPattern.test(id) && validCandidate(value)))
    : (previous?.candidates || {});
  const hasNextSteps = Array.isArray(nextSteps) && nextSteps.length > 0 && nextSteps.length <= 3
    && nextSteps.every((step) => validStep(step));
  const steering = deriveTripStateSteering({
    saved, capabilities, candidates: nextCandidates, research: measuredResearch,
    lastActions: last_actions, toolStatus: tool_status,
    previousOpenAsks: previous?.open_asks || [], previousAnswered: previous?.answered || [],
    text, turn, explicitNextSteps: hasNextSteps ? nextSteps : null,
  });
  const steps = steering.next_steps.every((step) => validStep(step)) ? steering.next_steps
    : [{ kind: 'ask', task: 'Ask the customer what to plan or update next.', refs: [] }];
  const updates = [
    { section: 'saved', source: 'site_read', turn },
    { section: 'capabilities', source: 'registry', turn },
    { section: 'last_actions', source: last_actions.length ? 'tool_result' : 'turn_reset', turn },
    { section: 'tool_status', source: tool_status.length ? 'tool_result' : 'turn_reset', turn },
  ];
  if (Object.keys(newDisclosures).length) updates.push({ section: 'disclosed', source: 'customer_turn', turn });
  if (hasResearch) updates.push({ section: 'research', source: research.key ? 'vk_search' : 'planner', turn });
  if (hasCandidates) updates.push({ section: 'candidates', source: 'vk_search', turn });
  if (digestTripState(steering.open_asks) !== digestTripState(previous?.open_asks || [])) updates.push({ section: 'open_asks', source: 'customer_turn', turn });
  if (digestTripState(steering.answered) !== digestTripState(previous?.answered || [])) updates.push({ section: 'answered', source: 'reconcile', turn });
  updates.push({ section: 'next_steps', source: 'planner', turn });
  return {
    version: '1.0', trip_id: trip.id, updated_turn: turn, revision, phase, capabilities, saved, disclosed,
    candidates: nextCandidates,
    research: measuredResearch,
    proposals: previous?.proposals || {}, open_asks: steering.open_asks, answered: steering.answered,
    said: previous?.said || [], last_actions, tool_status,
    next_steps: steps,
    scope: { mode: 'full', omitted: {} }, updates,
  };
}
