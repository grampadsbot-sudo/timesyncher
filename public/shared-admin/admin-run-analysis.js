// Per-run Experience and Performance view and cross-run roll-up for AI Scan Admin (#330).
// Read-only, plain-English Experience & Performance analysis computed from saved
// run data by lib/run-analysis.js. Missing data is shown with the reason.

import { hstStamp } from '../../lib/admin-status.js';
import { overallAnalysisBodyHtml, overallRevisionBarHtml, overallRevisionDiffHtml } from './admin-overall-revision.js';
import { analyzeResearchQuality } from '../../lib/run-analysis-research-quality.js';
import { analyzeFeedback } from '../../lib/run-analysis-feedback.js';
import { buildRunAnalysis, buildRunsRollup } from '../../lib/run-analysis.js';
import { quickPassKindLabel } from '../../lib/research-tiers.js';

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}[c]));

const VERDICT_TONE = { good: 'helped', mixed: 'mixed', poor: 'did_not_help', no_data: 'not_run' };
const MARK = { good: '✓', issue: '!', info: '•', missing: '–' };

function pointsHtml(points, attr) {
  if (!points?.length) return '';
  return `<ul class="admin-run-analysis-points" ${attr}>${points.map((p) => `<li data-point-kind="${esc(p.kind)}"><span class="admin-run-analysis-mark" aria-hidden="true">${esc(MARK[p.kind] || '•')}</span> ${esc(p.text)}</li>`).join('')}</ul>`;
}

function sectionHtml(key, title, section, extra = '') {
  if (!section.available && section.reason) {
    return `<section class="admin-ra-card" data-run-analysis-section="${esc(key)}" data-run-analysis-missing="1"><h3>${esc(title)}</h3><p class="admin-meta" data-run-analysis-reason="1">${esc(section.reason)}</p></section>`;
  }
  return `<section class="admin-ra-card" data-run-analysis-section="${esc(key)}"><h3>${esc(title)}</h3>${pointsHtml(section.points, `data-run-analysis-points="${esc(key)}"`)}${extra}</section>`;
}

function tableHtml(head, rows, attr) {
  if (!rows.length) return '';
  return `<table class="admin-run-analysis-table" ${attr}><thead><tr>${head.map((h) => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

function steeringExtra(steering) {
  if (!steering.available || !steering.examples?.length) return '';
  return `<h4>Examples</h4>${pointsHtml(steering.examples, 'data-run-analysis-examples="steering"')}`;
}

function tierVerdictsHtml(tiers) {
  if (!tiers?.anyResearch) return '';
  return `<h4>Research by tier</h4><ul class="admin-run-analysis-points" data-run-analysis-tiers="1">${tiers.tiers
    .map((t) => `<li data-research-tier="${esc(t.key)}" data-research-tier-value="${esc(t.value.code)}"><strong>${esc(t.title)}:</strong> ${esc(t.value.verdict)}</li>`).join('')}</ul>`;
}

function researchExtra(research, tiers) {
  if (!research.available) return tierVerdictsHtml(tiers);
  const passes = tableHtml(
    ['Pass', 'Status', 'Time', 'Sources', 'Findings', 'Used in chat'],
    research.passes.map((p) => [`${p.passNumber} (${quickPassKindLabel(p.kind)})`, `${p.status || 'no status'}${p.reason ? ` — ${p.reason.slice(0, 140)}` : ''}`, p.durationLabel, p.sources ?? 'not recorded', p.findings ?? 'not recorded', p.usedInChat]),
    'data-run-analysis-table="research-passes"',
  );
  const names = research.competitors.length
    ? `<h4>Competitor names from research</h4><p class="admin-meta" data-run-analysis-competitors="1">${research.competitors.map((c) => `${esc(c.name)}${c.usedInReplies ? ' (named in chat)' : ''}`).join(' · ')}</p>`
    : '';
  return `${passes}${names}${tierVerdictsHtml(tiers)}`;
}

function researchQualityHtml(quality) {
  const questions = tableHtml(
    ['Research question', 'Asked on turns', 'Origin'],
    (quality.questions || []).map((q) => [q.question, q.turns.join(', '), q.origin]),
    'data-run-analysis-table="research-questions"',
  );
  return sectionHtml('research-quality', 'Research quality', quality, questions);
}

function performanceExtra(perf) {
  const models = perf.models.length
    ? tableHtml(['Role', 'Model'], perf.models.map((m) => [m.role, m.model]), 'data-run-analysis-table="models"')
    : '';
  const steps = tableHtml(['Step', 'Count', 'Median', 'Slowest'], perf.steps.map((s) => [s.step, s.count, s.median, s.slowest]), 'data-run-analysis-table="steps"');
  const failures = perf.failures.length
    ? `<h4>Failures and retries</h4><ul class="admin-run-analysis-points" data-run-analysis-failures="1">${perf.failures.map((f) => `<li data-point-kind="issue"><span class="admin-run-analysis-mark" aria-hidden="true">!</span> ${esc(f)}</li>`).join('')}</ul>`
    : '';
  const files = tableHtml(
    ['Deliverable', 'Status'],
    perf.deliverables.map((d) => [d.label, d.ok ? `Present${d.source && d.source !== 'the admin record' ? ` (listed in ${d.source}, not the admin record)` : ''}` : `Missing — ${d.reason}`]),
    'data-run-analysis-table="deliverables"',
  );
  return `${models ? `<h4>Models used</h4>${models}` : ''}${steps ? `<h4>Step timings</h4>${steps}` : ''}${failures}<h4>Deliverables</h4>${files}`;
}

function feedbackHtml(feedback) {
  const title = 'Feedback & Surveys';
  if (!feedback.available) return sectionHtml('feedback', title, feedback);
  const { rubric, checkpoints, reaction, notes } = feedback;
  const scores = tableHtml(
    ['Dimension', 'Group', 'Score'],
    rubric.dimensions.map((d) => [d.label, d.group || 'Not saved', d.score]),
    'data-run-analysis-table="rubric"',
  );
  const surveys = tableHtml(
    ['Checkpoint', 'Question', 'Rating'],
    checkpoints.map((cp) => [cp.label, cp.question || 'Not saved', cp.rating ?? cp.skipped ?? 'Not saved']),
    'data-run-analysis-table="checkpoints"',
  );
  return sectionHtml('feedback', title, feedback, `
    <h4>Scores</h4>
    ${pointsHtml(rubric.points, 'data-run-analysis-points="rubric"')}
    ${scores}
    ${surveys || '<p class="admin-meta">No survey checkpoints are saved.</p>'}
    <h4>Owner’s written reaction</h4>
    ${pointsHtml(reaction, 'data-run-analysis-points="reaction"')}
    <h4>Feedback &amp; QA notes</h4>
    ${pointsHtml(notes, 'data-run-analysis-points="qa-notes"') || '<p class="admin-meta">No Feedback &amp; QA notes are saved.</p>'}`);
}

export function runAnalysisHtml(run, { title = '' } = {}) {
  const analysis = run?.runAnalysis && run.runAnalysis.verdict ? run.runAnalysis : buildRunAnalysis(run);
  const heading = title || run?.business || run?.name || run?.id || 'Run';
  const v = analysis.verdict;
  return `<div class="admin-research-analysis admin-run-analysis" data-run-analysis="1" data-run-analysis-verdict="${esc(v.code)}">
    <div class="admin-pane-scroll" data-admin-scroll="run-analysis">
      <div class="admin-ra-doc">
        <header class="admin-ra-header">
          <div>
            <h2>${esc(heading)} — Experience and Performance</h2>
            <p class="admin-meta">Customer experience and app performance, from this run's saved data${run?.id ? ` · Run ${esc(run.id)}` : ''}</p>
          </div>
        </header>
        <section class="admin-ra-verdict" data-research-verdict="${esc(VERDICT_TONE[v.code] || 'mixed')}" role="region" aria-label="Overall verdict">
          <div class="admin-ra-verdict-head"><span class="admin-badge admin-ra-verdict-badge">${esc(v.label)}</span><h3 class="admin-ra-verdict-title">Overall verdict</h3></div>
          <p class="admin-ra-verdict-reason" data-run-analysis-verdict-line="1">${esc(v.line)}</p>
        </section>
        ${sectionHtml('experience', 'Customer experience', analysis.experience)}
        ${sectionHtml('steering', 'Steering', analysis.steering, steeringExtra(analysis.steering))}
        ${sectionHtml('research', 'Live research', analysis.research, researchExtra(analysis.research, run?.researchTiers))}
        ${researchQualityHtml(analysis.researchQuality || analyzeResearchQuality(run))}
        ${sectionHtml('performance', 'App performance', { available: true, points: analysis.performance.points }, performanceExtra(analysis.performance))}
        ${feedbackHtml(analysis.feedback || analyzeFeedback(run))}
      </div>
    </div>
  </div>`;
}

export function runsRollupHtml(runs) {
  const rollup = buildRunsRollup(runs);
  if (!rollup.runs) return '';
  return `<section class="admin-run-rollup" data-run-rollup="1" aria-label="Across runs"><h2>Across runs</h2><p class="admin-meta" data-run-rollup-line="1">${esc(rollup.line)}</p></section>`;
}

// The model review is saved at completion. Opening a run never initiates a call.
export function overallAnalysisHtml(run, { title = '' } = {}) {
  const review = run?.overallAnalysis;
  const heading = title || run?.business || run?.name || run?.id || 'Run';
  const text = typeof review?.text === 'string' ? review.text.trim() : '';
  const reason = review?.reason || 'It was not generated for this run.';
  const meta = [review?.model, hstStamp(review?.generatedAt)].filter(Boolean).join(' · ');
  return `<div class="admin-research-analysis" data-overall-analysis="1">
    <div class="admin-pane-scroll" data-admin-scroll="overall-analysis">
      <div class="admin-ra-doc">
        <header class="admin-ra-header"><div>
          <h2>${esc(heading)} — Overall analysis</h2>
          ${text && meta ? `<p class="admin-meta">${esc(meta)}</p>` : ''}
        </div></header>
        ${overallRevisionBarHtml(run)}
        ${text
          ? overallAnalysisBodyHtml(run, text)
          : `<p class="admin-ra-card" data-overall-analysis-missing="1">Overall analysis is missing. ${esc(reason)}</p>`}
        ${overallRevisionDiffHtml(run)}
      </div>
    </div>
  </div>`;
}
