import { customerAsksAccessChoice, customerAsksPrice } from '../src/vacation/live-app-turn.mjs';
import { renderMinimalTextPdf } from '../src/vacation/minimal-text-pdf.mjs';
import { postIntakeCollabCopyMissing } from '../src/vacation/post-intake-collab-copy.mjs';

function cleanBeatList(raw) {
  const list = Array.isArray(raw) ? raw : (typeof raw === 'string' ? raw.split(',') : []);
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const value = String(item || '').replace(/\s+/g, ' ').trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

export function orderedDialogTurns(turns) {
  const rows = Array.isArray(turns) ? turns : [];
  if (rows.length <= 1) return [...rows];
  const indexed = rows.map((turn, position) => ({
    turn,
    position,
    n: Number(turn?.turnIndex),
  }));
  const allIndexed = indexed.every((row) => Number.isFinite(row.n) && row.n > 0);
  if (!allIndexed) return [...rows];
  indexed.sort((left, right) => (left.n - right.n) || (left.position - right.position));
  return indexed.map((row) => row.turn);
}

function explicitTurnBeats(turn) {
  const fromTurn = cleanBeatList(turn?.beats);
  if (fromTurn.length) return fromTurn;
  return cleanBeatList(turn?.model?.beats);
}

function derivedTurnBeats(turn, priorCustomer) {
  const beats = [];
  const push = (value) => {
    const clean = String(value || '').replace(/\s+/g, ' ').trim();
    if (clean && !beats.includes(clean)) beats.push(clean);
  };
  const text = String(turn?.text || '');
  if (priorCustomer?.intake === true) push('intake');
  if (/build(?:ing)? (?:the|your) itinerary/i.test(text) && !postIntakeCollabCopyMissing(text)) {
    push('post_intake_collab');
  }
  if (
    (priorCustomer && customerAsksPrice(priorCustomer.text, priorCustomer.intent))
    || (/\$\s*\d/.test(text) && /\b(?:plan|household|seat|collaborat\w*|per\s+year|annual)\b/i.test(text))
  ) {
    push('pricing');
  }
  if (
    (priorCustomer && customerAsksAccessChoice(priorCustomer.text, priorCustomer.intent))
    || (/\bview access\b/i.test(text) && /\bedit access\b/i.test(text))
  ) {
    push('collaborator_access');
  }
  if (turn?.quality?.rewritten === true) push('rewrite');
  const route = String(turn?.jev?.routeType || '').trim();
  if (route) push(route);
  return beats;
}

export function turnBeatLabel(turn, priorCustomer = null) {
  const explicit = explicitTurnBeats(turn);
  if (explicit.length) return explicit.join(',');
  if (turn?.role === 'app' && turn?.jev?.jevRan === true) {
    const derived = derivedTurnBeats(turn, priorCustomer);
    return derived.length ? derived.slice(0, 2).join(',') : 'live';
  }
  if (turn?.role === 'customer' && turn?.intake === true) return 'intake';
  return 'open';
}

export function collectPriorityBeatIndex(doc) {
  const turns = orderedDialogTurns(doc?.turns);
  const explicitMap = new Map();
  const derivedMap = new Map();
  const add = (map, beat, turnIndex) => {
    const label = String(beat || '').replace(/\s+/g, ' ').trim();
    if (!label) return;
    if (!map.has(label)) map.set(label, new Set());
    if (Number.isFinite(Number(turnIndex)) && Number(turnIndex) > 0) {
      map.get(label).add(Number(turnIndex));
    }
  };
  for (const beat of cleanBeatList(doc?.priorityBeats || doc?.beats)) {
    add(explicitMap, beat, null);
  }
  let priorCustomer = null;
  for (const turn of turns) {
    if (turn?.role === 'customer') {
      priorCustomer = turn;
      continue;
    }
    if (turn?.role !== 'app') continue;
    const explicit = explicitTurnBeats(turn);
    for (const beat of explicit) add(explicitMap, beat, turn.turnIndex);
    const isGenerated = turn.jev?.jevRan === true && turn.fixedOpener !== true;
    if (isGenerated) {
      for (const beat of derivedTurnBeats(turn, priorCustomer)) {
        add(derivedMap, beat, turn.turnIndex);
      }
    }
  }
  const chosen = explicitMap.size ? explicitMap : derivedMap;
  return [...chosen.entries()].map(([beat, set]) => ({
    beat,
    turns: [...set].sort((left, right) => left - right),
  }));
}

export function formatPriorityBeatIndex(doc) {
  const entries = collectPriorityBeatIndex(doc);
  if (!entries.length) return '(none stored)';
  return entries
    .map(({ beat, turns }) => (turns.length ? `${beat} (${turns.map((n) => `T${n}`).join(', ')})` : beat))
    .join(', ');
}

export function renderFallbackStoredDialogPdf(doc, {
  failed = false,
  title = 'Vacay Keepsake Dialog',
  redact = (value) => String(value ?? ''),
} = {}) {
  const turns = orderedDialogTurns(doc?.turns);
  const flagged = Array.isArray(doc?.flaggedTurns) ? doc.flaggedTurns : [];
  const beatIndex = formatPriorityBeatIndex({ ...doc, turns });
  const lines = [
    failed
      ? 'Run stopped early. This PDF shows the full stored conversation.'
      : 'Stored conversation. The Dialog verification checks did not pass.',
    `Turns stored: ${turns.length}${flagged.length ? ` (plus ${flagged.length} flagged)` : ''}`,
    `Priority beats covered: ${beatIndex}`,
    ...turns.map((turn, index) => {
      const turnNumber = Number.isFinite(Number(turn?.turnIndex)) && Number(turn.turnIndex) > 0
        ? Number(turn.turnIndex)
        : (index + 1);
      const speaker = turn?.role === 'app' ? 'APP' : 'Customer';
      const model = turn?.role === 'app' && (turn.shippedModel || turn.modelId || turn.model?.responseModel);
      const cost = turn?.cost;
      const measured = cost?.status === 'measured' && cost.currency === 'USD' && Number.isFinite(cost.dollars);
      const details = [model, measured ? `USD ${cost.dollars}` : ''].filter(Boolean);
      return redact(`Turn ${turnNumber} (T${turnNumber}) ${speaker}${details.length ? ` (${details.join(', ')})` : ''}\n${turn?.text || ''}`);
    }),
    ...flagged.map((turn) => redact(
      `Customer line ${turn.n} FLAG: ${turn.reason}${turn.code ? ` (${turn.code})` : ''}\n${turn.text || ''}`,
    )),
    `Beat index: ${beatIndex}`,
  ];
  return renderMinimalTextPdf({ title, lines });
}
