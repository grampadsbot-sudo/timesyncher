// Competitor-name list for the per-run analysis (#330, #335).
// Pure module shared between server and browser — zero model calls, zero side effects.
// Names come only from saved run data: steering notes, live research candidates,
// and the "Name: description" lead of saved research findings. The list keeps
// business names only: a short name is replaced by the full sourced business
// name when one exists, the same business is listed once, and place fragments,
// publishers, plan names, and generic phrases are dropped.

import { extractCompetitorCandidates } from './live-research-analysis-signals.js';
import { clean } from './run-analysis-text.js';
import { containsPhrase } from './live-research-analysis-text.js';

const NOT_A_COMPETITOR_RE = /\b(directory|directories|assist|quickbooks|google|yelp|angi|bbb|reddit|reviews?|list|best|top \d+|guide|software|app|template)\b/i;
// A title whose later segment reads like a listicle names a publisher, not a competitor.
const LISTICLE_RE = /\b(top|best|directory|guide|recommendations?|feedback|companies|contractors)\b/i;
// Words that mark a business name (trade or company words). Matched as word stems.
const BUSINESS_STEM_RE = /^(heat|cool|air$|conditioning|hvac|plumb|mechanical|furnace|electric|roof|pool|spa$|services?$|company$|co$|inc$|llc$|pros?$|care$|repair|contractors?$)/i;
const COMMON_WORDS = new Set(['customer', 'customers', 'comfort', 'home', 'local', 'service', 'services', 'care', 'best', 'top', 'plan', 'plans', 'club', 'peer', 'peers', 'the', 'and']);
const TAIL_RE = /\s+(?:(?:home\s+services\s+)?profile|maintenance\s+plans?|comfort\s+club|membership(?:\s+plans?)?|reviews?)\s*$/i;
const REGION_TAIL_RE = /\s+(?:west|east|north|south|greater|central|southwest|southeast|northwest|northeast)\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?\s*$/;
const LEGAL_RE = /\b(inc|llc|co|company|corp|ltd)\b\.?/g;

const words = (s) => clean(s).split(/\s+/).filter(Boolean);
const tokenOf = (w) => w.toLowerCase().replace(/[^a-z0-9]/g, '');
// Normal form for comparing names: lower case, & = and, no punctuation, no legal suffix.
const norm = (s) => clean(s).toLowerCase().replace(/&/g, ' and ').replace(LEGAL_RE, ' ').replace(/[^a-z0-9]+/g, ' ').trim();

function placeKit(run) {
  const loc = clean(run?.intake?.location?.value);
  const city = loc.split(',')[0].trim();
  const cityWords = words(city);
  const compact = new Set();
  if (cityWords.length) {
    compact.add(cityWords.map(tokenOf).join(''));
    if (cityWords.length > 1) compact.add(cityWords.slice(0, -1).map((w) => tokenOf(w)[0]).join('') + tokenOf(cityWords.at(-1)));
  }
  const cityTail = city ? new RegExp(`\\s+${city.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s*\\/.*)?\\s*$`, 'i') : null;
  return { compact, cityTail };
}

function trimName(raw, place) {
  let name = clean(raw).replace(/^["'“”]+|["'“”]+$/g, '').replace(/\s*\([^)]*\)\s*$/, '').trim();
  name = name.replace(/\s+\/\s+.*$/, '');
  for (let i = 0; i < 3; i += 1) {
    const before = name;
    name = name.replace(TAIL_RE, '').replace(REGION_TAIL_RE, '');
    if (place.cityTail) name = name.replace(place.cityTail, '');
    name = name.trim();
    if (name === before) break;
  }
  return name.replace(/[,;:\s]+$/, '');
}

const hasBusinessWord = (name) => words(name).map(tokenOf).some((w) => BUSINESS_STEM_RE.test(w));

// A distinctive word is a proper name the transcript never uses in lower case.
function hasDistinctiveWord(name, lowerWords) {
  return words(name).some((w) => {
    const t = tokenOf(w);
    return t.length >= 4 && /^[A-Z]/.test(w) && !COMMON_WORDS.has(t) && !lowerWords.has(t);
  });
}

function publisherLeads(sources) {
  const set = new Set();
  for (const src of sources) {
    const segments = clean(src?.title).split(/\s*(?:\||—|–| - )\s*/).filter(Boolean);
    if (segments.length > 1 && segments.slice(1).some((s) => LISTICLE_RE.test(s))) set.add(norm(segments[0]));
  }
  return set;
}

function steeringNames(run) {
  const directives = run?.steering?.directives || run?.conversationManagers?.steering?.directives || [];
  const names = [];
  for (const d of directives) {
    for (const group of clean(d?.note).matchAll(/\(([^)]{3,200})\)/g)) {
      for (const part of group[1].split(/,|\band\b|;/)) {
        const name = part.replace(/^\s*(incl\.?|including|with|e\.g\.)\s*/i, '').trim();
        if (/^[A-Z][\w'&.-]*(\s+[A-Z&][\w'&.-]*){0,3}$/.test(name)) names.push(name);
      }
    }
  }
  return names;
}

// "Godwin Heating & Cooling: Grand Rapids HVAC contractor ..." -> "Godwin Heating & Cooling".
function findingLeadNames(findings) {
  const names = [];
  for (const f of findings) {
    const m = clean(f?.observation || f?.text || f?.fact).match(/^([A-Z0-9][\w'’&.,-]*(?:\s+(?:&|and|of|by|[A-Z0-9][\w'’&.,-]*)){0,6}):\s/);
    if (m) names.push(m[1]);
  }
  return names;
}

export function competitorNameList(run) {
  const lr = run?.conversationManagers?.liveResearch || run?.liveResearch || null;
  const sources = Array.isArray(lr?.sources) ? lr.sources : [];
  const findings = Array.isArray(lr?.findings) ? lr.findings : [];
  const place = placeKit(run);
  const publishers = publisherLeads(sources);
  const corpus = [
    ...(Array.isArray(run?.dialog?.turns) ? run.dialog.turns.map((t) => t?.text) : []),
    ...(Array.isArray(run?.conversationManagers?.turns) ? run.conversationManagers.turns.map((t) => t?.message) : []),
  ].map(clean).join(' ');
  const lowerWords = new Set((corpus.match(/\b[a-z][a-z'-]+\b/g) || []).map(tokenOf));

  const candidates = lr ? extractCompetitorCandidates(run, { sources, findings, discovered: lr.discovered || [], passes: lr.passes || [] }) : [];
  // Full business names backed by a saved source, used to expand short names.
  const sourced = [...findingLeadNames(findings), ...candidates.map((c) => c.name)]
    .map((n) => trimName(n, place))
    .filter((n) => n && hasBusinessWord(n) && !NOT_A_COMPETITOR_RE.test(n) && !publishers.has(norm(n)));
  const expand = (name) => {
    const key = norm(name);
    if (!key) return null;
    return sourced.find((full) => norm(full) !== key && norm(full).startsWith(`${key} `)) || null;
  };

  const keep = (name, fromTitle) => {
    if (!name || NOT_A_COMPETITOR_RE.test(name) || publishers.has(norm(name))) return false;
    if (place.compact.has(norm(name).replace(/\s+/g, ''))) return false;
    if (hasBusinessWord(name)) return true;
    return !fromTitle && hasDistinctiveWord(name, lowerWords);
  };

  const raw = [
    ...steeringNames(run).map((n) => ({ name: n, fromTitle: false })),
    ...candidates.map((c) => ({ name: c.name, fromTitle: c.source === 'live_source_title' })),
  ];
  const out = [];
  for (const item of raw) {
    const trimmed = trimName(item.name, place);
    const full = expand(trimmed) || trimmed;
    if (!keep(full, item.fromTitle && full === trimmed)) continue;
    const key = norm(full);
    const dup = out.findIndex((n) => {
      const k = norm(n);
      return k === key || k.startsWith(`${key} `) || key.startsWith(`${k} `);
    });
    if (dup === -1) out.push(full);
    else if (norm(out[dup]).length < key.length && sourced.includes(full)) out[dup] = full;
  }
  return out;
}

// The first app reply that lists researched competitors for the owner to
// confirm. Presenting them is research used in chat even when no finding
// became a question (#477). `replies` are APP turns with { turn, text }.
export function competitorOffer(replies, names) {
  for (const reply of replies) {
    const hits = names.filter((name) => containsPhrase(reply.text, name));
    if (hits.length >= 2 || /\b(?:competitors?|rivals?|other shops)\s*[:—-]\s*\S+/i.test(reply.text)) {
      return { turn: reply.turn, names: hits };
    }
  }
  return null;
}

// Researched names a reply could present: the analysis list, names saved on
// live findings, and the competitors the app proposed on that turn.
export function presentedCompetitorOffer(run, replies, baseNames = competitorNameList(run)) {
  const lr = run?.conversationManagers?.liveResearch || run?.liveResearch || null;
  const findings = Array.isArray(lr?.findings) ? lr.findings : [];
  const names = [...new Set([
    ...baseNames,
    ...findings.flatMap((f) => (Array.isArray(f?.competitorNames) ? f.competitorNames : [])),
    ...replies.flatMap((r) => (Array.isArray(r?.proposedCompetitors) ? r.proposedCompetitors : [])),
  ].map(clean).filter(Boolean))];
  return competitorOffer(replies, names);
}
