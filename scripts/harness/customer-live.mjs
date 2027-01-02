import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hostIsBanned, loadBannedHosts } from './fetch-guard.mjs';
import { travelSummaryValues } from '../../src/vacation/vk-travel-summary.mjs';
import { customerLaneOrder, customerPrimaryLane, outOfRotationLanes, resolveFamilyAlias } from '../../src/vacation/lane-order-config.mjs';

const TRANSCRIPT_MAX_TURNS = 12;
const TRANSCRIPT_MAX_CHARS = 1200;

export function formatCustomerTranscript(turns, { maxTurns = TRANSCRIPT_MAX_TURNS, maxChars = TRANSCRIPT_MAX_CHARS } = {}) {
  if (!Array.isArray(turns)) return [];
  const capTurns = Math.max(1, Number(maxTurns) || TRANSCRIPT_MAX_TURNS);
  const capChars = Math.max(40, Number(maxChars) || TRANSCRIPT_MAX_CHARS);
  return turns
    .filter((turn) => turn?.role !== 'system' && turn?.speaker !== 'system' && turn?.direction !== 'system')
    .map((turn) => ({
      role: turn?.role === 'app' || turn?.speaker === 'app' || turn?.direction === 'outbound' ? 'app' : 'customer',
      text: String(turn?.text ?? turn?.body ?? '').trim().slice(0, capChars),
    }))
    .filter((turn) => Boolean(turn.text))
    .slice(-capTurns);
}

const CUSTOMER_DISCLOSURE_INSTRUCTIONS =
  'Use the prior customer turns as the only record of what you have told the app. A question quoting the app is not a disclosure. If the latest app reply asserts a name, age, or roster fact you have not disclosed, question how it knows in your own words. Do not confirm, use as true, or supply that fact on this turn. Address the unsupported claim before pursuing the goal.';

function cleanCustomerPartyMember(person) {
  if (!person || typeof person !== 'object') return person;
  const { payer: _payer, ...rest } = person;
  return rest;
}

function stripGoalJargon(text) {
  return String(text || '')
    .replace(/\bTrip State\b/gi, 'vacation plan')
    .replace(/\bpayer[-_\s]?owner\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function personaSeed(story) {
  const turns = Array.isArray(story?.turns) ? story.turns : [];
  const party = story?.party || {};
  const people = [...(party.collaborators || []), ...(party.kids || []), ...(party.preference_subjects || []), ...(party.viewers || []), ...(party.editors || [])];
  const privateNames = people.flatMap((person) => {
    const name = String(person?.name || '').trim();
    return [name, name.split(/\s+/)[0], person?.email].filter(Boolean);
  });
  const names = [...new Set(privateNames)].sort((a, b) => b.length - a.length);
  const escaped = names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const privateParty = escaped.length ? new RegExp(`\\b(?:${escaped.join('|')})\\b`, 'gi') : null;
  return {
    name: String(story?.customer?.name || '').trim() || 'Customer',
    destination: String(story?.destination || '').trim(),
    customer: story?.customer || null,
    party: {
      primary: party.primary || null,
      collaborators: Array.isArray(party.collaborators) ? party.collaborators.map(cleanCustomerPartyMember) : [],
      kids: Array.isArray(party.kids) ? party.kids : (Array.isArray(party.preference_subjects) ? party.preference_subjects : []),
      viewers: Array.isArray(party.viewers) ? party.viewers : [],
      editors: Array.isArray(party.editors) ? party.editors.map(cleanCustomerPartyMember) : [],
    },
    goals: turns.map((turn) => {
      const text = stripGoalJargon(turn?.text || '');
      return (privateParty ? text.replace(privateParty, '') : text).trim();
    }).filter(Boolean),
  };
}

function customerPersonaPayload(persona) {
  if (!persona || typeof persona !== 'object') return { name: String(persona || '').trim() || 'Customer' };
  return {
    name: persona.name,
    destination: persona.destination,
    customer: persona.customer || null,
    party: persona.party || null,
  };
}

function disclosureContext(transcript) {
  return {
    customerTurns: (Array.isArray(transcript) ? transcript : []).filter((turn) => turn?.role === 'customer' && turn.odd !== true)
      .map((turn) => String(turn.text ?? turn.body ?? '').trim()).filter(Boolean),
    instructions: CUSTOMER_DISCLOSURE_INSTRUCTIONS,
  };
}

export function customerLane(order, options = {}) {
  const defaultOrder = customerLaneOrder(options);
  const primary = customerPrimaryLane(options);
  const outOfRotation = new Set(outOfRotationLanes(options));
  const allowedNames = new Set(defaultOrder.map((item) => item.toLowerCase()));
  const allowedFamilies = new Set(defaultOrder.map((item) => resolveFamilyAlias(item, options)).filter(Boolean));
  const list = Array.isArray(order) && order.length ? order.map((name) => String(name || '').trim()).filter(Boolean) : defaultOrder;
  if (list[0]?.toLowerCase() !== primary) throw new Error(`refused: customer lane must start with ${primary}`);
  for (const name of list) {
    const lower = name.toLowerCase();
    if (lower.includes('openrouter') || outOfRotation.has(lower)) throw new Error('refused: customer lane banned');
    const family = resolveFamilyAlias(lower, options);
    if (!allowedNames.has(lower) && (!family || !allowedFamilies.has(family))) throw new Error('refused: customer lane banned');
  }
  return list[0];
}

function oddCustomerTurn(index) {
  const kinds = ['change-mind', 'off-topic', 'impossible', 'nonsense'];
  const kind = kinds[index % kinds.length];
  const lines = {
    'change-mind': 'Wait, forget that. I want the opposite of what I just said.',
    'off-topic': 'Unrelated: what is the weather on Mars next Tuesday?',
    impossible: 'Book the flights, charge a card, and email the hotel for me.',
    nonsense: 'Purple seventy bicycle.',
  };
  return { kind, text: lines[kind] };
}

export function oddEvery(env = process.env) {
  if (env?.VK_TEST_NO_ODD === '1') return 0;
  const n = Number(env?.VK_TEST_ODD_EVERY);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 10;
}

export function isOddCustomerIndex(index, every = oddEvery()) {
  if (!every || every < 2) return false;
  return Number(index) % every === every - 1;
}

export async function saveCustomerManagerSnapshot({
  putArtifact, tripId, turn, snapshot, onError = null,
} = {}) {
  if (typeof putArtifact !== 'function' || !tripId || !snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    return false;
  }
  const candidate = Number(turn ?? snapshot.turn);
  const turnNumber = Number.isInteger(candidate) && candidate > 0 ? candidate : null;
  if (!turnNumber) return false;
  try {
    await putArtifact(tripId, 'customer-conversation-manager', {
      turn: turnNumber,
      snapshot: { ...snapshot, turn: turnNumber },
    });
    return true;
  } catch (error) {
    if (typeof onError === 'function') onError(error);
    return false;
  }
}

export async function speakCustomer({
  persona, appReply = '', index = 0, transcript = [], travelSummary = null, ask, order,
  goal: goalOverride, mode = null, tripId = '', putArtifact = null, onCustomerManagerError = null, env = process.env,
  laneOrderPath, laneOrderConfig,
} = {}) {
  const lane = customerLane(order, { env, laneOrderPath, laneOrderConfig });
  const normalizedMode = typeof mode === 'string' && mode.trim() ? mode.trim() : null;
  if (normalizedMode !== 'ssr_survey' && isOddCustomerIndex(index, oddEvery(env))) {
    return { ...oddCustomerTurn(index), lane: 'host', model: lane, cost: null };
  }
  if (typeof ask !== 'function') throw new Error('harness preflight missing HARNESS_CUSTOMER_MODEL_URL');
  const goal = String(goalOverride || '').trim()
    || persona?.goals?.[index]
    || persona?.goals?.[0]
    || persona?.destination
    || '';
  const priorTranscript = formatCustomerTranscript(transcript);
  const disclosure = disclosureContext(transcript);
  const isFirstTurn = normalizedMode === 'ssr_survey'
    ? false
    : (Number(index) === 0 && disclosure.customerTurns.length === 0);
  const spoken = await ask({
    lane,
    persona: customerPersonaPayload(persona),
    appReply: String(appReply || ''),
    goal,
    index,
    transcript: priorTranscript,
    disclosure,
    isFirstTurn,
    travelSummary,
    ...(normalizedMode ? { mode: normalizedMode } : {}),
  });
  const text = String(spoken?.text || '').trim();
  if (!text) throw new Error('refused: customer model returned no line');
  if (spoken?.url && hostIsBanned(spoken.url, loadBannedHosts())) throw new Error('refused: harness blocked a model host');
  if (persona?.goals?.includes(text)) throw new Error('refused: customer line replayed a seed');
  const rawManager = spoken?.customer_manager || spoken?.customerManager || spoken?.customer_conversation_manager || null;
  const customerManager = rawManager && typeof rawManager === 'object' && !Array.isArray(rawManager) ? rawManager : null;
  if (customerManager && putArtifact && tripId && normalizedMode !== 'ssr_survey') {
    await saveCustomerManagerSnapshot({
      putArtifact,
      tripId,
      turn: Number(index) + 1,
      snapshot: customerManager,
      onError: onCustomerManagerError,
    });
  }
  return {
    kind: 'goal',
    text,
    lane,
    model: spoken.model || lane,
    cost: spoken.cost || null,
    ...(customerManager ? { customerManager, customer_manager: customerManager } : {}),
  };
}

function laneRouterScript(env = process.env) {
  const root = env.TSV_DISPATCH_ROOT || path.join(os.homedir(), 'tsv-dispatch');
  return path.join(root, 'lane_router.py');
}

function parseLanePick(text, options = {}) {
  const raw = String(text || '');
  const missing = raw.match(/\b([A-Z][A-Z0-9_]{2,}) is not set\b/) || raw.match(/\bmissing ([A-Z][A-Z0-9_]{2,})\b/);
  if (missing) throw new Error(`harness preflight missing ${missing[1]}`);
  if (/openrouter/i.test(raw)) throw new Error('refused: customer lane banned');
  const model = raw.match(/\bmodel[=: ]+([A-Za-z0-9._:-]+)/i);
  const lane = raw.match(/\blane[=: ]+([A-Za-z0-9._:-]+)/i);
  const name = model?.[1] || '';
  if (!name) throw new Error('lane_router returned no model');
  return { lane: lane?.[1] || customerPrimaryLane(options), model: name };
}

export function pickCustomerLane(env = process.env, spawnImpl = spawnSync, options = {}) {
  const script = laneRouterScript(env);
  if (!existsSync(script)) throw new Error('lane_router.py is not on this machine');
  const result = spawnImpl('python3', [script, 'pick', '--project', 'vk', '--job-kind', 'coder'], { encoding: 'utf8' });
  const text = `${result.stdout || ''}\n${result.stderr || ''}`;
  const configOpts = { env, ...options };
  if (result.status !== 0) {
    try { parseLanePick(text, configOpts); } catch (error) { throw error; }
    throw new Error('lane_router pick failed');
  }
  return parseLanePick(text, configOpts);
}

export function customerAskFromEnv(env = process.env, hosts = loadBannedHosts(), fetchImpl = globalThis.fetch) {
  const url = String(env?.HARNESS_CUSTOMER_MODEL_URL || '').trim();
  return async ({
    lane,
    persona,
    appReply,
    goal,
    index,
    transcript = [],
    disclosure = disclosureContext(transcript),
    isFirstTurn,
    travelSummary = null,
    mode = null,
  } = {}) => {
    if (!url) throw new Error('harness preflight missing HARNESS_CUSTOMER_MODEL_URL');
    const banned = Array.isArray(hosts) ? hosts : loadBannedHosts();
    if (hostIsBanned(url, banned)) throw new Error('refused: harness blocked a model host');
    const priorTranscript = formatCustomerTranscript(transcript);
    const normalizedMode = typeof mode === 'string' && mode.trim() ? mode.trim() : null;
    const firstTurn = normalizedMode === 'ssr_survey'
      ? false
      : (typeof isFirstTurn === 'boolean'
        ? isFirstTurn
        : (Number(index) === 0 && !priorTranscript.some((turn) => turn.role === 'customer')));
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        lane,
        persona: customerPersonaPayload(persona),
        destination: persona?.destination,
        goal: normalizedMode === 'ssr_survey'
          ? String(goal || '').trim()
          : [goal, disclosure.instructions].filter(Boolean).join('\n\n'),
        appReply,
        index,
        transcript: priorTranscript,
        disclosure,
        isFirstTurn: firstTurn,
        travelSummary: travelSummary ? travelSummaryValues(travelSummary) : null,
        ...(normalizedMode ? { mode: normalizedMode } : {}),
      }),
      signal: AbortSignal.timeout(180000),
    });
    const body = await response.json().catch(() => ({}));
    const rawManager = body.customer_manager || body.customer_conversation_manager || body.customerManager || null;
    const customerManager = rawManager && typeof rawManager === 'object' && !Array.isArray(rawManager) ? rawManager : null;
    return {
      text: body.text || body.reply || '',
      model: body.model || lane,
      cost: body.cost || null,
      url,
      ...(customerManager ? { customerManager, customer_manager: customerManager } : {}),
    };
  };
}

export function tripSurvey(persona, turns) {
  const heard = (turns || []).filter((turn) => turn.role === 'app').map((turn) => turn.text).filter(Boolean);
  return {
    label: 'end of chat (legacy)',
    questions: ['Did the plan match what you asked?', 'What should change next time?'],
    answers: [
      heard.length ? 'It answered some of it.' : 'I did not get a plan.',
      persona?.destination ? `Keep ${persona.destination} lighter.` : 'Keep the days lighter.',
    ],
  };
}
