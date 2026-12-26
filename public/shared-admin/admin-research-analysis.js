// Per-run "Research analysis" view renderer for AI Scan Admin (#282).
// Renders a printable, read-only plain-English analysis of whether live research
// helped a run, computed deterministically from saved run data.

import { buildLiveResearchAnalysis } from '../../lib/live-research-analysis.js';
import { buildResearchTiers, quickPassKindLabel } from '../../lib/research-tiers.js';
import { publicSourceUrl, stripGroundingRedirectLinks } from '../../lib/grounding-url.js';

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}[c]));

function safeHttpUrl(raw) {
  return publicSourceUrl(raw);
}

function sourceLinkHtml(title, url) {
  const safe = safeHttpUrl(url);
  const label = stripGroundingRedirectLinks(title || '') || safe || 'Source';
  return safe
    ? `<a href="${esc(safe)}" target="_blank" rel="noopener">${esc(label)}</a>`
    : esc(label);
}

function verdictBannerHtml(analysis) {
  const v = analysis.verdict;
  const counts = analysis.chatImpact.counts;
  const kpis = analysis.liveResearchEnabled
    ? `<dl class="admin-ra-kpis" data-research-kpis="1">
        <div><dt>Passes</dt><dd>${esc(analysis.passes.rows.length)} <span class="admin-meta">(${esc(analysis.wakesUsed)}/${esc(analysis.maxWakes)} wakes)</span></dd></div>
        <div><dt>Runtime</dt><dd>${esc(analysis.passes.totalDurationLabel)}</dd></div>
        <div><dt>Chat questions</dt><dd>${esc(counts.asked)} of ${esc(counts.totalFindings)} findings</dd></div>
        <div><dt>Owner signal</dt><dd>${esc(counts.confirmed)} confirmed · ${esc(counts.corrected)} corrected${counts.unclear ? ` · ${esc(counts.unclear)} unclear` : ''}${counts.unanswered ? ` · ${esc(counts.unanswered)} unanswered` : ''}</dd></div>
        <div><dt>Report sources</dt><dd>${esc(analysis.reportImpact.matchedCount)} of ${esc(analysis.reportImpact.totalLiveSources)} live</dd></div>
        <div><dt>Broken promises</dt><dd>${esc(analysis.brokenPromises.unfulfilledCount)}</dd></div>
      </dl>`
    : '';
  return `<section class="admin-ra-verdict" data-research-verdict="${esc(v.code)}" role="region" aria-label="Live research verdict">
    <div class="admin-ra-verdict-head">
      <span class="admin-badge admin-ra-verdict-badge" data-ra-verdict="${esc(v.code)}">${esc(v.label)}</span>
      <h3 class="admin-ra-verdict-title">Did live research help? — ${esc(v.label)}</h3>
    </div>
    <p class="admin-ra-verdict-reason" data-research-verdict-reason="1">${esc(v.reason)}</p>
    ${kpis}
  </section>`;
}

function passesSectionHtml(analysis) {
  const rows = analysis.passes.rows;
  if (!rows.length) {
    return `<section class="admin-ra-card" data-research-passes="1">
      <h3>Research passes</h3>
      <p class="admin-meta">No research passes were recorded for this run.</p>
    </section>`;
  }
  const body = rows.map((p) => `<tr data-research-pass-row="${esc(p.passNumber)}" data-pass-status="${esc(p.status)}">
    <td>#${esc(p.passNumber)}</td>
    <td><strong>${esc(quickPassKindLabel(p.kind))}</strong></td>
    <td>${esc(p.triggerLabel)}</td>
    <td>${esc(p.durationLabel)}</td>
    <td><span class="admin-badge" data-state="${esc(p.status)}">${esc(p.status)}</span></td>
    <td>${esc(p.modelLabel)}</td>
    <td>${esc(p.reason || '—')}</td>
    <td>${esc(p.sourceCountLabel)}</td>
    <td>${esc(p.findingsCountLabel)}</td>
    <td>${esc(p.shapedChatLabel)}</td>
  </tr>`).join('');
  return `<section class="admin-ra-card" data-research-passes="1">
    <div class="admin-ra-card-head">
      <h3>Pass-by-pass summary</h3>
      <span class="admin-meta" data-research-total-runtime="1">Total research runtime: <strong>${esc(analysis.passes.totalDurationLabel)}</strong></span>
    </div>
    <div class="admin-feedback-table-wrap">
      <table class="admin-feedback-table admin-ra-table" data-research-passes-table="1">
        <thead>
          <tr>
            <th>Pass</th>
            <th>Kind</th>
            <th>Trigger turn</th>
            <th>Duration</th>
            <th>Status</th>
            <th>Model / backend</th>
            <th>Failure / skip reason</th>
            <th>Sources</th>
            <th>Findings</th>
            <th>Shaped chat?</th>
          </tr>
        </thead>
        <tbody>${body}</tbody>
      </table>
    </div>
  </section>`;
}

function chatImpactSectionHtml(analysis) {
  const { rows, counts, unusedFindings } = analysis.chatImpact;
  const tableHtml = rows.length
    ? `<div class="admin-feedback-table-wrap">
        <table class="admin-feedback-table admin-ra-table" data-research-chat-table="1">
          <thead>
            <tr>
              <th>Finding</th>
              <th>Turn</th>
              <th>Question asked</th>
              <th>Owner answer</th>
              <th>Signal</th>
            </tr>
          </thead>
          <tbody>${rows.map((r) => {
            const findingId = r.id ? `<code class="admin-ra-id">${esc(r.id)}</code> ` : '';
            const researchQ = r.ownerQuestion && r.ownerQuestion !== r.questionAsked
              ? `<div class="admin-ra-sub"><strong>Research prompt:</strong> ${esc(r.ownerQuestion)}</div>`
              : '';
            const srcLine = r.sourceTitle || r.sourceUrl
              ? `<div class="admin-ra-sub"><strong>Source:</strong> ${sourceLinkHtml(r.sourceTitle || r.sourceId, r.sourceUrl)}</div>`
              : '';
            const turnCell = r.askedTurn != null ? `Turn ${esc(r.askedTurn)}` : 'not recorded';
            const answerCell = r.ownerAnswer
              ? `<div>${esc(r.ownerAnswer)}</div>${r.ownerResponseTurn != null ? `<div class="admin-ra-sub">Turn ${esc(r.ownerResponseTurn)}</div>` : ''}`
              : '<span class="admin-meta">No owner response recorded</span>';
            const unclearAttr = r.unclear ? ' data-finding-unclear="1"' : '';
            return `<tr data-finding-row="${esc(r.id || '')}" data-finding-signal="${esc(r.signal)}"${unclearAttr}>
              <td><div>${findingId}${esc(r.observation || 'No observation text')}</div>${researchQ}${srcLine}</td>
              <td>${turnCell}</td>
              <td>${esc(r.questionAsked || '—')}</td>
              <td>${answerCell}</td>
              <td>
                <span class="admin-badge admin-ra-signal-badge" data-ra-signal="${esc(r.signal)}"${unclearAttr}>${esc(r.signalLabel)}</span>
                ${r.cue ? `<div class="admin-ra-sub">${esc(r.cue)}</div>` : ''}
              </td>
            </tr>`;
          }).join('')}</tbody>
        </table>
      </div>`
    : '<p class="admin-meta">No live research findings became chat questions in this run.</p>';

  const countsHtml = `<div class="admin-ra-counts" data-research-chat-counts="1">
    <span><strong>Asked:</strong> ${esc(counts.asked)} of ${esc(counts.totalFindings)}</span>
    <span><strong>Confirmed:</strong> ${esc(counts.confirmed)}</span>
    <span><strong>Corrected / Not applicable:</strong> ${esc(counts.corrected)}</span>
    <span><strong>Unanswered:</strong> ${esc(counts.unanswered)}</span>
    ${counts.unclear > 0 ? `<span><strong>Unclear:</strong> ${esc(counts.unclear)}</span>` : ''}
    <span><strong>Never used:</strong> ${esc(counts.unused)}</span>
  </div>`;

  const unusedHtml = unusedFindings.length
    ? `<div class="admin-ra-unused" data-research-unused-findings="1">
        <h4>Findings never used in chat (${esc(unusedFindings.length)})</h4>
        <ul class="admin-ra-list">${unusedFindings.map((u) => `<li data-unused-finding-id="${esc(u.id)}"><code class="admin-ra-id">${esc(u.id)}</code> <span class="admin-badge" data-state="${esc(u.status)}">${esc(u.status)}</span> ${esc(u.observation || u.ownerQuestion || 'No summary saved')}</li>`).join('')}</ul>
      </div>`
    : '<p class="admin-meta" data-research-unused-findings="1">Every recorded finding was asked in chat.</p>';

  return `<section class="admin-ra-card" data-research-chat-impact="1">
    <h3>Chat impact — Question hit vs. miss</h3>
    ${tableHtml}
    ${countsHtml}
    ${counts.totalFindings > 0 ? unusedHtml : ''}
  </section>`;
}

function brokenPromisesSectionHtml(analysis) {
  const { items } = analysis.brokenPromises;
  if (!items.length) {
    return `<section class="admin-ra-card" data-research-promises="1">
      <h3>Research promises</h3>
      <p class="admin-meta">No unfulfilled research-driven promises were detected in chat.</p>
    </section>`;
  }
  const rows = items.map((item) => {
    const state = item.status === 'delivered' ? 'sent' : 'failed';
    const namesBit = item.matchedNames?.length
      ? `<div class="admin-ra-sub">Matched names: ${esc(item.matchedNames.join(', '))}</div>`
      : '';
    return `<tr data-promise-turn="${esc(item.turn)}" data-promise-status="${esc(item.status)}">
      <td>Turn ${esc(item.turn)}</td>
      <td>${esc(item.text)}</td>
      <td><span class="admin-badge" data-state="${esc(state)}">${esc(item.statusLabel)}</span>${namesBit}</td>
    </tr>`;
  }).join('');
  return `<section class="admin-ra-card" data-research-promises="1">
    <h3>Research promises</h3>
    <div class="admin-feedback-table-wrap">
      <table class="admin-feedback-table admin-ra-table" data-research-promises-table="1">
        <thead>
          <tr>
            <th>Promise turn</th>
            <th>What the app promised</th>
            <th>Delivery status</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  </section>`;
}

function reportImpactSectionHtml(analysis) {
  const r = analysis.reportImpact;
  const matchedHtml = r.matchedSources.length
    ? `<div class="admin-ra-subblock" data-research-report-matched="1">
        <h4>Live sources that appeared in the report (${esc(r.matchedSources.length)})</h4>
        <ul class="admin-ra-list">${r.matchedSources.map((s) => `<li>${s.id ? `<code class="admin-ra-id">${esc(s.id)}</code> ` : ''}${sourceLinkHtml(s.title, s.url)} <span class="admin-meta">— ${esc(s.matchReason)}</span></li>`).join('')}</ul>
      </div>`
    : '';
  const factsHtml = r.matchedFactsInPdf.length
    ? `<div class="admin-ra-subblock" data-research-report-facts="1">
        <h4>Research competitor names found in report PDF (${esc(r.matchedFactsInPdf.length)})</h4>
        <p class="admin-ra-tags">${r.matchedFactsInPdf.map((f) => `<span class="admin-badge" data-state="sent">${esc(f.label)}</span>`).join(' ')}</p>
      </div>`
    : '';
  const unmatchedHtml = r.unmatchedCount > 0
    ? `<details class="admin-ra-details" data-research-report-unmatched="1">
        <summary>${esc(r.unmatchedCount)} live ${r.unmatchedCount === 1 ? 'source' : 'sources'} did not appear in the report</summary>
        <ul class="admin-ra-list">${r.unmatchedSources.map((s) => `<li>${s.id ? `<code class="admin-ra-id">${esc(s.id)}</code> ` : ''}${sourceLinkHtml(s.title, s.url)}</li>`).join('')}</ul>
      </details>`
    : '';
  return `<section class="admin-ra-card" data-research-report-impact="1">
    <div class="admin-ra-card-head">
      <h3>Report impact</h3>
      <span class="admin-badge" data-state="${r.pdfChecked ? 'sent' : (r.hasReport ? 'intake' : 'partial')}">${esc(r.pdfNote)}</span>
    </div>
    <p class="admin-ra-note" data-research-report-note="1">${esc(r.note)}</p>
    ${matchedHtml}
    ${factsHtml}
    ${unmatchedHtml}
  </section>`;
}

function latencySectionHtml(analysis) {
  const lat = analysis.latencyUx;
  const windowsHtml = lat.passWindows.length
    ? `<ul class="admin-ra-list" data-research-latency-windows="1">${lat.passWindows.map((w) => `<li><strong>Pass #${esc(w.passNumber)} (${esc(quickPassKindLabel(w.kind))}, ${esc(w.durationLabel)}):</strong> ${esc(w.windowLabel)} — ${esc(w.timingOutcome)}</li>`).join('')}</ul>`
    : '<p class="admin-meta">No pass timing windows recorded.</p>';
  return `<section class="admin-ra-card" data-research-latency="1">
    <h3>Latency &amp; UX impact</h3>
    <p class="admin-ra-note" data-research-latency-note="1">${esc(lat.executionNote)}</p>
    <p class="admin-meta"><strong>Total research runtime:</strong> ${esc(lat.totalDurationLabel)} · <strong>Chat span:</strong> ${esc(lat.chatSpanLabel)}</p>
    ${windowsHtml}
  </section>`;
}

function tierRunRowHtml(tier, r) {
  const chatCell = tier.key === 'quick'
    ? `Started near turn ${r.startedNearTurn ?? 'not recorded'}; finished before turn ${r.finishedBeforeTurn ?? 'not recorded'}`
    : r.chatWindowLabel;
  const n = (v) => (Number.isInteger(v) ? String(v) : 'not recorded');
  return `<tr data-research-tier-run="${esc(r.id)}" data-pass-status="${esc(r.status || '')}">
    <td><strong>${esc(r.kindLabel)}</strong><div class="admin-ra-sub"><code class="admin-ra-id">${esc(r.id)}</code></div></td>
    <td>${esc(r.whenLabel)}<div class="admin-ra-sub">${esc(chatCell)}</div></td>
    <td><span class="admin-badge" data-state="${esc(r.status || '')}">${esc(r.statusLabel)}</span>${r.reason ? `<div class="admin-ra-sub">${esc(r.reason)}</div>` : ''}</td>
    <td>${esc(r.durationLabel)}</td>
    <td>${esc(r.modelLabel)}</td>
    <td>${esc(n(r.counts.sources))} / ${esc(n(r.counts.findings))} / ${esc(n(r.counts.competitors))}</td>
  </tr>`;
}

function researchTiersSectionHtml(tiers) {
  if (!tiers?.anyResearch) return '';
  const blocks = tiers.tiers.map((t) => {
    if (!t.ran) {
      return `<div class="admin-ra-subblock" data-research-tier="${esc(t.key)}" data-tier-ran="0">
        <h4>${esc(t.title)}</h4>
        <p class="admin-meta">${esc(t.purpose)}</p>
        <p data-research-tier-value="not_run"><strong>${esc(t.notRunLabel)}</strong></p>
      </div>`;
    }
    const evidence = t.evidence.length
      ? `<ul class="admin-ra-list" data-research-tier-evidence="1">${t.evidence.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>`
      : '';
    return `<div class="admin-ra-subblock" data-research-tier="${esc(t.key)}" data-tier-ran="1">
      <h4>${esc(t.title)}</h4>
      <p class="admin-meta">${esc(t.purpose)}</p>
      <p data-research-tier-value="${esc(t.value.code)}"><strong>Value:</strong> ${esc(t.value.verdict)}</p>
      <p class="admin-meta" data-research-tier-counts="1">Sources: ${esc(t.countLabels.sources)} · Findings / observations: ${esc(t.countLabels.findings)} · Competitors: ${esc(t.countLabels.competitors)}</p>
      <div class="admin-feedback-table-wrap">
        <table class="admin-feedback-table admin-ra-table" data-research-tier-table="${esc(t.key)}">
          <thead><tr><th>Pass</th><th>When</th><th>Status</th><th>Duration</th><th>Model / lane</th><th>Sources / findings / competitors</th></tr></thead>
          <tbody>${t.runs.map((r) => tierRunRowHtml(t, r)).join('')}</tbody>
        </table>
      </div>
      ${evidence}
    </div>`;
  }).join('');
  return `<section class="admin-ra-card" data-research-tiers="1">
    <div class="admin-ra-card-head">
      <h3>Research by tier — what each pass added</h3>
      <span class="admin-meta">${tiers.reportChecked ? 'Report text checked' : 'Report text not checked'}</span>
    </div>
    ${blocks}
  </section>`;
}

export function researchAnalysisHtml(run, { title = '', analysis: explicitAnalysis = null } = {}) {
  const heading = title || run?.business || run?.name || 'Customer run';
  const analysis = explicitAnalysis || run?.liveResearchAnalysis || buildLiveResearchAnalysis(run);
  const armText = run?.liveResearchArm === 'live_off' || run?.experiments?.liveResearch === false
    ? 'Live research: OFF'
    : (analysis.liveResearchEnabled
      ? `Live research: ON (${analysis.wakesUsed}/${analysis.maxWakes} wakes)`
      : 'Live research: not recorded');

  const tiers = run?.researchTiers || buildResearchTiers(run);
  const bodySections = analysis.verdict.code === 'not_run'
    ? `<section class="admin-ra-card" data-research-not-run="1">
        <p class="admin-meta">No live research passes, sources, or findings are stored for this run. Enable live research to populate pass timings, chat question outcomes, promise tracking, and report impact.</p>
      </section>`
    : `${passesSectionHtml(analysis)}${chatImpactSectionHtml(analysis)}${brokenPromisesSectionHtml(analysis)}${reportImpactSectionHtml(analysis)}${latencySectionHtml(analysis)}`;

  return `<div class="admin-research-analysis" data-research-analysis="1" data-research-verdict-code="${esc(analysis.verdict.code)}">
    <div class="admin-pane-scroll" data-admin-scroll="research-analysis">
      <div class="admin-ra-doc">
        <header class="admin-ra-header">
          <div>
            <h2>${esc(heading)} — Research analysis</h2>
            <p class="admin-meta">${esc(armText)}${run?.id ? ` · Run ${esc(run.id)}` : ''}</p>
          </div>
          <div class="admin-ra-actions">
            <button type="button" class="admin-manager-step admin-ra-print-btn" data-print-research-analysis="1">Print / Save PDF</button>
          </div>
        </header>
        ${verdictBannerHtml(analysis)}
        ${researchTiersSectionHtml(tiers)}
        ${bodySections}
      </div>
    </div>
  </div>`;
}
