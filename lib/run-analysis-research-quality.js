// Read-only analysis of evidence in replies and the report (#380). A finding
// can be marked answered from prior context without ever being asked.
import { clean, clip, contentWords, jaccard, normalizeTurns, plural } from './run-analysis-text.js';
import {
  computeDurationMs, containsPhrase, formatDurationWithMinutes, inferTriggerTurn,
  normalizeTitleForMatch, normalizeUrlForMatch, parseTimestampMs, passWindowRelativeToTurns,
} from './live-research-analysis-text.js';
import { competitorNameList, competitorOffer } from './run-analysis-competitors.js';

const rows = (value) => Array.isArray(value) ? value.filter(Boolean) : [];
const unique = (values) => [...new Set(values.filter(Boolean))];
const labels = { primer: 'Primer', scan: 'In-chat live research', unknown: 'Origin not recorded' };

// Older ramp snapshots default missing origins to "scan" when presented.
// Their stored Primer IDs and claim references survive that conversion.
function fromPrimer(item) {
  return item?.origin === 'primer' || /^(pf_|P_)/.test(item?.id) || /^primer:/.test(item?.claimRef);
}

function sameQuestion(a, b) {
  if (normalizeTitleForMatch(a) === normalizeTitleForMatch(b)) return true;
  const x = contentWords(a);
  const y = contentWords(b);
  return Math.min(x.size, y.size) >= 2 && jaccard(x, y) >= 0.75;
}

function questionGroups(replies, findings) {
  const groups = [];
  for (const reply of replies) {
    const linked = findings.filter((f) => reply.findingId
      ? f.id === reply.findingId
      : f.askedTurn != null && Number(f.askedTurn) === reply.turn);
    if (!linked.length && !reply.findingId) continue;
    // Manager-only messages can be truncated. Use the saved full reply only
    // when it continues that message, never a proposed question on its own.
    let text = reply.text;
    if (text.endsWith('…')) {
      text = linked.map((f) => clean(f.questionAsked)).find((q) => q.startsWith(text.slice(0, -1))) || text;
    }
    const question = text.split(/(?<=[.!?])\s+/).filter((s) => s.endsWith('?')).at(-1);
    if (!question) continue;
    const origins = unique(linked.map((f) => fromPrimer(f) ? 'primer' : 'scan'));
    const origin = origins.length === 1 ? origins[0] : /^pf_/.test(reply.findingId) ? 'primer' : 'unknown';
    // Rephrased replies can share a canonical finding prompt even when
    // each refers to different examples from the conversation.
    const prompts = unique(linked.map((f) => normalizeTitleForMatch(f.ownerQuestion)));
    const prompt = prompts.length === 1 ? prompts[0] : '';
    let group = groups.find((g) => (prompt && g.prompt === prompt) || sameQuestion(question, g.question));
    if (!group) {
      group = { question, prompt, turns: [], byOrigin: {} };
      groups.push(group);
    }
    group.turns.push(reply.turn);
    const evidence = { turn: reply.turn, question, at: reply.atMs, passIds: unique(linked.map((f) => f.passId)) };
    (group.byOrigin[origin] ||= []).push(evidence);
  }
  return groups;
}

function thinReason(run, findings, sources, reportText) {
  const website = run.intake?.website;
  const saved = website?.host || website?.value || rows(run.answers).find((a) => /^website$/i.test(a.label))?.value;
  const host = clean(saved).replace(/^https?:\/\//i, '').split('/')[0];
  const business = clean(run.business || run.intake?.business_name?.value || run.name);
  const testSite = /^[\w.-]+\.example$/i.test(host);
  const unreachable = /\b(?:supplied|business|your|company) (?:web)?site (?:could not be reached|was unreachable|was inaccessible)\b/i.test(reportText);
  if (testSite || unreachable) {
    const coverage = business && (sources.some((s) => containsPhrase(s.title, business))
      || findings.some((f) => containsPhrase(f.observation, business)));
    const gap = business && !coverage ? ` No saved public source or finding names ${business} itself.` : '';
    const site = testSite ? `test website ${host}` : 'business website';
    const evidence = unreachable ? 'The report says' : 'A likely reason is';
    return `${evidence} that the ${site} could not be reached.${gap}`;
  }
  if (!sources.length && !findings.length) return 'No public sources or findings were saved.';
  return 'No reason for the thin result was saved.';
}

function passPoint(pass, index, { turns, offer, run, findings, sources, reportText, live }) {
  const status = clean(pass.status) || 'status unknown';
  const trigger = inferTriggerTurn(pass, turns);
  const window = passWindowRelativeToTurns(pass, trigger, turns);
  const { finishedAfterTurn: after, finishedBeforeTurn: before } = window;
  const duration = computeDurationMs(pass.queuedAt, pass.finishedAt);
  const started = trigger.turn == null ? '' : ` started after turn ${trigger.turn} and`;
  const finish = after != null ? `after turn ${after}` : before != null ? `before turn ${before}` : '';
  const timing = finish ? `finished ${finish}` : 'has no recorded finish turn';
  let text = `Pass ${index + 1} (${status})${started} ${timing}.`;
  if (status === 'skipped') text = `Pass ${index + 1} was skipped.`;
  else if (status === 'queued' || status === 'running') text = `Pass ${index + 1} was still ${status} at the last update.`;
  else text += duration == null ? ' Duration was not recorded.' : ` It took ${formatDurationWithMinutes(duration)}.`;
  if (status !== 'skipped' && offer && after != null && offer.turn <= after) {
    text += ` It was too late to shape the turn ${offer.turn} competitor list.`;
  } else if (status !== 'skipped' && offer && before != null && offer.turn >= before) {
    text += ` It finished before the turn ${offer.turn} competitor list.`;
  }
  const linked = live.filter((q) => q.passIds.includes(pass.id));
  if (linked.length && after != null && linked.some((q) => q.turn <= after)) {
    text += ' A question linked to this pass appeared before it finished, so the timing does not support that link.';
  } else if (live.length && after != null && live.every((q) => q.turn <= after)) {
    text += ' It finished too late for any of the live research questions.';
  }
  if (pass.afterReadback) text += ' It came back after the chat summary.';
  else if (window.finishedBeforeChatEnd === false) text += ' It came back after the last recorded turn.';
  const reason = clean(pass.thinReason || pass.failureReason || pass.skipReason || pass.reason);
  if (reason) {
    const plain = { website_unreachable: 'The business website could not be reached.', no_public_sources: 'No public sources were found.' };
    text += ' ' + (plain[reason] || clip(reason.replace(/_/g, ' '), 300));
  } else if (status === 'thin') {
    text += ' ' + thinReason(run, findings, sources, reportText);
  }
  return { kind: status === 'ready' ? 'info' : 'issue', text };
}

// Read only customer-facing content. Never search a serialized manifest,
// source inventory, or research metadata as if it were report prose.
function savedText(report) {
  const parts = [report?.reportText, report?.text, report?.headline];
  for (const section of rows(report?.sections)) {
    parts.push(section.heading, section.text, ...rows(section.lines), ...rows(section.bullets));
  }
  for (const frame of Object.values(report?.framings || {})) {
    parts.push(frame?.summary, ...rows(frame?.findings).map((f) => f.finding || f.text || f.claim || f.summary || f));
  }
  for (const action of rows(report?.automations)) parts.push(action.name, action.before, action.after);
  return clean(parts.filter((v) => typeof v === 'string').join(' '));
}

function reportContent(run, options) {
  const pdf = options.reportPdf;
  return (pdf?.checked && typeof pdf.text === 'string' && clean(pdf.text))
    || savedText(run.report?.versions?.[0]) || savedText(run.report)
    || savedText({ reportText: run.reportText || options.reportText }) || savedText(run.reportJson || options.reportJson);
}

function checkReport(text, note, names, findings, sources) {
  if (!text) {
    const detail = /not checked|unreadable|not available/i.test(note) ? clean(note) : '';
    const reason = detail.replace(/^report text not checked\s*/i, '').replace(/^\(|\)$/g, '') || 'no readable report content was saved';
    return { checked: false, matched: false, text: `Report impact unknown — report text not checked (${reason}).` };
  }
  const corpus = ` ${normalizeTitleForMatch(text)} `;
  const matches = (value) => {
    const key = normalizeTitleForMatch(value);
    return key.length >= 3 && corpus.includes(` ${key} `);
  };
  const competitors = names.filter(matches);
  const facts = unique(findings.map((f) => clean(f.observation || f.fact)).filter((s) => s.length >= 15 && matches(s)));
  const citations = unique(sources.map((s) => {
    const url = normalizeUrlForMatch(s.url);
    if (url && containsPhrase(text, url)) return clean(s.title) || url.split('/')[0];
    return clean(s.title).length >= 12 && !competitors.includes(s.title) && matches(s.title) ? clean(s.title) : '';
  }));
  const lines = [];
  for (const [label, list] of [['Competitor names', competitors], ['Findings', facts], ['Sources', citations]]) {
    if (list.length) lines.push(`${label} in the report include ${list.slice(0, 5).map((item) => clip(item, 140)).join(', ').replace(/\.$/, '')}.`);
  }
  return {
    checked: true, matched: lines.length > 0,
    text: lines.length ? lines.join(' ') + ' A match alone cannot show which research step supplied it.'
      : 'No saved research facts, competitor names or sources matched the report text.',
  };
}

const offerText = (offer) => `the turn ${offer.turn} reply presented researched competitors (${offer.names.slice(0, 3).join(', ')}) for the owner to confirm`;

function qualityVerdict(groups, report, passes, live, offer) {
  // An unrelated ready pass cannot make a later finding timely.
  const timely = live.some((q) => passes.some((p) => {
    if (q.passIds.length && !q.passIds.includes(p.id)) return false;
    const end = parseTimestampMs(p.finishedAt);
    return p.status === 'ready' && !p.afterReadback && end != null && q.at > end;
  }));
  const repeats = groups.some((g) => g.turns.length > 1);
  if (timely && !repeats) return { code: 'helped', label: 'Helped', reason: 'A live finding reached the chat after research finished, without repeating a research question.' };
  const partly = (reason) => ({ code: 'partly_helped', label: 'Partly helped', reason });
  // Presenting researched competitors is research used in chat (#477).
  const shown = offer?.names?.length ? offer : null;
  if (shown && !repeats && !live.length) {
    const upper = offerText(shown).replace(/^t/, 'T');
    return { code: 'helped', label: 'Helped', reason: `${upper}.` };
  }
  if (live.length && repeats) return partly('Live findings reached the chat, but the app repeated a question.');
  if (live.length) return partly('The chat used a research question, but the record does not show a ready pass in time for it.');
  if (groups.some((g) => g.byOrigin.unknown)) return partly('The app asked research questions, but their origin is unclear.');
  if (groups.length) return partly('The Primer supplied the research questions. No finding from in-chat live research became a question.');
  if (shown) return partly(`Research reached the chat: ${offerText(shown)}.`);
  if (report.matched) return partly('Research matched the report text, but no research question was found in the saved replies.');
  const reason = report.checked
    ? 'No research question or matching report content was found.'
    : 'No research question was found in the saved replies. The effect on the report is unknown.';
  return { code: 'did_not_help', label: 'Did not help', reason };
}

export function analyzeResearchQuality(run, options = {}) {
  const lr = run.conversationManagers?.liveResearch || run.liveResearch || {};
  const passes = rows(lr.passes || run.liveResearchMeter?.passes);
  const findings = rows(lr.findings);
  const sources = rows(lr.sources);
  const off = run.liveResearchArm === 'live_off' || run.experiments?.liveResearch === false || lr.enabled === false;
  if (off || !(passes.length || findings.length || sources.length)) {
    const reason = off ? 'Live research was off.' : 'No live research data was saved.';
    return { available: false, reason: `Not run. ${reason}`, verdict: { code: 'not_run', label: 'Not run', reason } };
  }
  const turns = (options.turns || normalizeTurns(run)).map((t) => ({ ...t, atMs: parseTimestampMs(t.at) }));
  const replies = turns.filter((t) => t.speaker === 'APP' && t.text);
  const names = unique([
    ...(options.competitorNames || competitorNameList(run)),
    ...findings.flatMap((f) => rows(f.competitorNames)),
    ...replies.flatMap((t) => rows(t.proposedCompetitors)),
  ].map(clean));
  const offer = competitorOffer(replies, names);
  const groups = questionGroups(replies, findings);
  const reportText = reportContent(run, options);
  const note = options.reportPdf?.reason || run.liveResearchAnalysis?.reportImpact?.pdfNote;
  const report = checkReport(reportText, note, names, findings, sources);
  const live = groups.flatMap((g) => g.byOrigin.scan || []);
  const verdict = qualityVerdict(groups, report, passes, live, offer);
  const points = [{ kind: verdict.code === 'helped' ? 'good' : 'issue', text: `${verdict.label}. ${verdict.reason}` }];
  if (!passes.length) points.push({ kind: 'missing', text: 'No in-chat research pass was recorded.' });
  passes.forEach((pass, i) => points.push(passPoint(pass, i, { turns, offer, run, findings, sources, reportText, live })));
  const primerNames = offer?.names.filter((name) => sources.some((s) => fromPrimer(s) && containsPhrase(s.title, name))) || [];
  if (primerNames.length) points.push({ kind: 'info', text: `Primer sources already named these businesses on the turn ${offer.turn} list — ${primerNames.slice(0, 3).join(', ')}.` });
  const primer = findings.filter(fromPrimer).length;
  if (primer) points.push({ kind: 'info', text: primer === findings.length
    ? `${primer === 1 ? 'The only saved finding came' : `All ${primer} saved findings came`} from the Primer.`
    : `${primer} of ${findings.length} saved findings came from the Primer.` });
  const asked = groups.reduce((n, g) => n + g.turns.length, 0);
  const repeated = groups.filter((g) => g.turns.length > 1);
  const repeatNote = repeated.length === 1 ? ` ${repeated[0].turns.length} of those turns asked the same question.` : '';
  points.push(replies.length
    ? { kind: repeated.length ? 'issue' : 'info', text: `${plural(asked, 'turn')} asked a research question (${plural(groups.length, 'distinct question')}).${repeatNote}` }
    : { kind: 'missing', text: 'No app replies were saved to check for research questions.' });
  points.push({ kind: report.checked ? 'info' : 'missing', text: report.text });
  const questions = groups.flatMap((g) => Object.entries(g.byOrigin).map(([origin, evidence]) => ({
    question: evidence[0].question, origin: labels[origin], turns: evidence.map((q) => q.turn),
  })));
  return { available: true, verdict, points, questions, report, stats: { asked, distinct: groups.length, primer } };
}
