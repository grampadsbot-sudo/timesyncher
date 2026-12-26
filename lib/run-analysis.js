// Per-run Experience & Performance analysis for AI Scan Admin (#330).
// Pure module shared between server and browser — zero model calls, zero side effects.
// Reads only saved run data (admin record, plus the output manifest and suite
// scoreboard when given). A deliverable listed by the admin record or the output
// manifest counts as present; when they disagree the analysis says so. Nothing
// is estimated or invented.

import { buildLiveResearchAnalysis, RESEARCH_VERDICTS } from './live-research-analysis.js';
import { competitorNameList, presentedCompetitorOffer } from './run-analysis-competitors.js';
import { analyzeExperience, analyzeSteering } from './run-analysis-conversation.js';
import { analyzeResearchQuality } from './run-analysis-research-quality.js';
import { analyzePerformance } from './run-analysis-performance.js';
import { analyzeFeedback } from './run-analysis-feedback.js';
import { clean, clip, normalizeTurns, plural } from './run-analysis-text.js';

export const RUN_ANALYSIS_VERDICTS = Object.freeze({
  good: 'Good run',
  mixed: 'Mixed run',
  poor: 'Poor run',
  no_data: 'Not enough data',
});

// A competitor name "matches" text when its distinctive word appears. A word is
// distinctive when the run's own transcript never uses it in lower case, so a
// common word ("customer") needs the two-word phrase instead.
function buildNameMatcher(turns, run) {
  const corpus = turns.map((t) => t.text).join(' ');
  const lowerWords = new Set((corpus.match(/\b[a-z][a-z'-]+\b/g) || []));
  const own = clean(run?.intake?.location?.value).toLowerCase().split(/[\s,]+/).filter(Boolean);
  const cache = new Map();
  const keysFor = (name) => {
    if (cache.has(name)) return cache.get(name);
    const words = clean(name).replace(/[^A-Za-z0-9'& -]+/g, ' ').split(/\s+/).filter(Boolean);
    const keys = [];
    if (words.length >= 2) keys.push(`${words[0]} ${words[1]}`.toLowerCase());
    const first = (words[0] || '').toLowerCase();
    if (first.length >= 4 && !lowerWords.has(first) && !own.includes(first)) keys.push(first);
    cache.set(name, keys);
    return keys;
  };
  return (text, name) => {
    const lower = clean(text).toLowerCase();
    return keysFor(name).some((k) => new RegExp(`\\b${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(lower));
  };
}

// A pass whose sources/findings are not tied to it by id has no saved count.
const countLabel = (n, noun) => (Number.isInteger(n) ? `${n} ${noun}` : `${noun} not recorded for this pass`);

const nameSample = (competitors) => `${competitors.slice(0, 5).map((c) => c.name).join(', ')}${competitors.length > 5 ? `, and ${competitors.length - 5} more` : ''}`;

// The findings verdict counts findings that became chat questions. Researched
// competitor names that never reached a reply count against it: "Helped" drops
// to "Mixed", and the reason says the names did not reach the chat.
function researchVerdict(base, found, usedCount, offer) {
  const reason = clean(base?.reason);
  // Presenting researched competitors is research used in chat (#477).
  if (base?.code === 'did_not_help' && offer?.names?.length) {
    return { code: 'mixed', label: RESEARCH_VERDICTS.mixed, reason: `The turn ${offer.turn} reply presented researched competitors (${offer.names.slice(0, 3).join(', ')}) for the owner to confirm. ${reason}`.trim() };
  }
  if (!found || usedCount) return { ...base, reason };
  const note = `None of the ${plural(found, 'researched competitor name')} reached the chat.`;
  if (base?.code === 'helped') return { code: 'mixed', label: RESEARCH_VERDICTS.mixed, reason: `${reason} ${note}`.trim() };
  if (base?.code === 'mixed') return { ...base, reason: `${reason} ${note}`.trim() };
  return { ...base, reason };
}

function analyzeResearch(run, turns, competitorNames, mentionsName) {
  const ra = buildLiveResearchAnalysis(run);
  if (!ra.liveResearchEnabled) {
    return { available: false, reason: clean(ra.verdict?.reason) || 'Live research was off for this run.', points: [], passes: [], competitors: [] };
  }
  const passes = (ra.passes?.rows || []).map((p) => ({
    passNumber: p.passNumber,
    kind: p.kind,
    status: p.status,
    durationMs: p.durationMs,
    durationLabel: p.durationLabel,
    sources: p.sourceCount,
    findings: p.findingsCount,
    usedInChat: p.shapedChatLabel,
    window: p.window?.windowLabel || '',
    reason: p.reason || '',
  }));
  const appText = turns.filter((t) => t.speaker === 'APP').map((t) => t.text).join(' ');
  const competitors = competitorNames.map((name) => ({ name, usedInReplies: mentionsName(appText, name) }));
  const used = competitors.filter((c) => c.usedInReplies);
  const offer = presentedCompetitorOffer(run, turns.filter((t) => t.speaker === 'APP' && t.text), competitorNames);
  const verdict = researchVerdict(ra.verdict, competitors.length, used.length, offer);
  const points = [{ kind: verdict.code === 'helped' ? 'good' : (verdict.code === 'mixed' ? 'info' : 'issue'), text: `Research verdict: ${verdict.label}. ${verdict.reason}` }];
  for (const p of passes) {
    const stale = p.status === 'skipped' || p.status === 'discarded';
    points.push({
      kind: stale || p.status === 'failed' ? 'issue' : 'info',
      text: `Pass ${p.passNumber} (${p.kind || 'pass'}): ${p.status || 'no status'}${p.reason ? ` — ${clip(p.reason, 140)}` : ''}; took ${p.durationLabel}; ${countLabel(p.sources, 'sources')}, ${countLabel(p.findings, 'findings')}; used in chat: ${p.usedInChat}.`,
    });
  }
  if (competitors.length) {
    points.push(used.length
      ? { kind: 'good', text: `Replies named ${used.length} of ${competitors.length} researched competitors: ${used.map((c) => c.name).join(', ')}.` }
      : { kind: 'issue', text: `Research found ${plural(competitors.length, 'competitor name')} (${nameSample(competitors)}), but no reply named any of them.` });
  } else {
    points.push({ kind: 'missing', text: 'No competitor names were saved from live research.' });
  }
  return { available: true, verdict, passes, competitors, points, stats: { passes: passes.length, competitorsFound: competitors.length, competitorsUsed: used.length } };
}

function verdictFor({ experience, steering, research, performance }) {
  if (!experience.available) {
    return { code: 'no_data', label: RUN_ANALYSIS_VERDICTS.no_data, line: experience.reason };
  }
  const problems = [];
  const e = experience.stats;
  if (e.asksMissed) problems.push({ w: 3, text: `${plural(e.asksMissed, 'owner request')} went unanswered (${experience.asks.filter((a) => !a.answered).map((a) => `turn ${a.turn}`).join(', ')})` });
  const repeats = Math.max(e.repeatedFlaggedByOwner, e.repeatedSimilar);
  if (repeats) problems.push({ w: 2, text: `${plural(repeats, 'repeated question')}` });
  if (e.goals && (e.goals.deferred || e.goals.open)) problems.push({ w: 1, text: `${e.goals.deferred + e.goals.open} of ${e.goals.total} goals not fully covered` });
  if (e.repliesChecked && e.genericReplies * 4 > e.repliesChecked) problems.push({ w: 1, text: `${e.genericReplies} generic replies` });
  if (steering.available && steering.stats.contentMissed) problems.push({ w: 2, text: `${steering.stats.contentMissed} steering directives marked followed but missing from the reply` });
  if (research.available && research.stats.competitorsFound && !research.stats.competitorsUsed) problems.push({ w: 2, text: 'researched competitors never reached the chat' });
  if (performance.stats.deliverablesMissing) problems.push({ w: 2, text: `${performance.stats.deliverablesMissing} deliverables missing` });
  if (performance.stats.failures) problems.push({ w: 1, text: plural(performance.stats.failures, 'failure or retry', 'failures or retries') });
  const weight = problems.reduce((sum, p) => sum + p.w, 0);
  const code = weight === 0 ? 'good' : (weight >= 6 ? 'poor' : 'mixed');
  const top = problems.sort((a, b) => b.w - a.w).slice(0, 3).map((p) => p.text);
  const steerText = steering.available
    ? (steering.stats.issued > 0
      ? ` Steering: ${steering.stats.followed} of ${steering.stats.issued} directives followed.`
      : (steering.stats.briefCount > 0 ? ` Conductor: ${plural(steering.stats.briefCount, 'Direction Note')}.` : ''))
    : '';
  const line = code === 'good'
    ? `${RUN_ANALYSIS_VERDICTS.good}: the chat stayed on the owner's goals with no repeats or missed requests, and every deliverable is present.${steerText}`
    : `${RUN_ANALYSIS_VERDICTS[code]}: ${top.join('; ')}.${steerText}`;
  return { code, label: RUN_ANALYSIS_VERDICTS[code], line };
}

export function buildRunAnalysis(run, { manifest = null, scoreboard = null, reportPdf, reportText, reportJson } = {}) {
  const safe = run && typeof run === 'object' ? run : {};
  const turns = normalizeTurns(safe);
  const competitorNames = competitorNameList(safe);
  const mentionsName = buildNameMatcher(turns, safe);
  const experience = analyzeExperience(safe, turns, { competitorNames, mentionsName, scoreboard });
  const steering = analyzeSteering(safe, turns, { competitorNames, mentionsName });
  const research = analyzeResearch(safe, turns, competitorNames, mentionsName);
  const researchQuality = analyzeResearchQuality(safe, { turns, competitorNames, reportPdf, reportText, reportJson });
  const performance = analyzePerformance(safe, turns, { research, steering, manifest, scoreboard });
  const verdict = verdictFor({ experience, steering, research, performance });
  return { runId: safe.id || null, business: clean(safe.business || safe.name), verdict, experience, steering, research, researchQuality, performance, feedback: analyzeFeedback(safe) };
}

// Compact form carried on admin list rows for the cross-run roll-up.
export function summarizeRunAnalysis(analysis) {
  if (!analysis?.verdict) return null;
  const e = analysis.experience?.stats || null;
  return {
    code: analysis.verdict.code,
    label: analysis.verdict.label,
    line: clip(analysis.verdict.line, 240),
    asksMissed: e?.asksMissed || 0,
    repeats: e ? Math.max(e.repeatedFlaggedByOwner, e.repeatedSimilar) : 0,
    steeringIssued: analysis.steering?.stats?.issued || 0,
    steeringFollowed: analysis.steering?.stats?.followed || 0,
    deliverablesMissing: analysis.performance?.stats?.deliverablesMissing || 0,
  };
}

export function buildRunsRollup(rows) {
  const list = (Array.isArray(rows) ? rows : []).filter((r) => r && !r.deletedAt);
  const withData = list.filter((r) => r.analysisSummary && r.analysisSummary.code !== 'no_data');
  const noData = list.length - withData.length;
  if (!withData.length) {
    return { runs: list.length, analyzed: 0, line: list.length ? `None of the ${plural(list.length, 'run')} has a full saved chat (owner messages and app replies) to analyze yet.` : 'No runs to analyze yet.', issues: [] };
  }
  const count = (code) => withData.filter((r) => r.analysisSummary.code === code).length;
  const s = (key) => withData.filter((r) => r.analysisSummary[key] > 0).length;
  const issued = withData.reduce((n, r) => n + r.analysisSummary.steeringIssued, 0);
  const followed = withData.reduce((n, r) => n + r.analysisSummary.steeringFollowed, 0);
  const issues = [
    s('asksMissed') ? `unanswered owner requests in ${plural(s('asksMissed'), 'run')}` : '',
    s('repeats') ? `repeated questions in ${plural(s('repeats'), 'run')}` : '',
    s('deliverablesMissing') ? `missing deliverables in ${plural(s('deliverablesMissing'), 'run')}` : '',
  ].filter(Boolean);
  const line = `${plural(withData.length, 'run')} analyzed: ${count('good')} good, ${count('mixed')} mixed, ${count('poor')} poor.`
    + `${issues.length ? ` Common issues: ${issues.join('; ')}.` : ''}`
    + `${issued ? ` Steering followed ${followed} of ${issued} directives.` : ''}`
    + `${noData ? ` ${plural(noData, 'run')} ${noData === 1 ? 'has' : 'have'} no full saved chat yet.` : ''}`;
  return { runs: list.length, analyzed: withData.length, line, issues };
}
