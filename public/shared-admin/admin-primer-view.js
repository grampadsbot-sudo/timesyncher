import { hstStamp } from '../../lib/admin-status.js';

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function safeHref(url) {
  const raw = String(url || '').trim();
  return /^https?:\/\//i.test(raw) ? raw : '';
}

function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const mins = Math.floor(ms / 60_000);
  const secs = Math.round((ms % 60_000) / 1000);
  return `${mins}m ${secs}s`;
}

export function researchOriginBadgeHtml(origin) {
  const isPrimer = String(origin || '').trim().toLowerCase() === 'primer';
  const key = isPrimer ? 'primer' : 'scan';
  const label = isPrimer ? 'From the Primer' : 'From the Scan';
  return `<span class="admin-badge admin-origin-badge" data-research-origin="${key}">${label}</span>`;
}

export function primerAnswersSectionHtml(view) {
  const rows = Array.isArray(view?.answers)
    ? view.answers.filter((row) => row && String(row.text || '').trim())
    : [];
  if (!rows.length) return '';
  const body = rows.map((row) => `<div><dt>${esc(row.label || row.key || '')}</dt><dd>${esc(row.text)}</dd></div>`).join('');
  return `<section data-primer-answers="1"><h3>Primer answers</h3><dl class="admin-answers">${body}</dl></section>`;
}

function moduleTimingText(mod) {
  const bits = [];
  if (mod.queuedAt) bits.push(`Queued ${hstStamp(mod.queuedAt) || mod.queuedAt}`);
  if (mod.finishedAt) bits.push(`Finished ${hstStamp(mod.finishedAt) || mod.finishedAt}`);
  if (Number.isFinite(mod.durationMs)) {
    const dur = formatDuration(mod.durationMs);
    if (dur) bits.push(dur);
  }
  return bits.join(' · ');
}

function moduleCardHtml(mod) {
  const status = String(mod?.status || 'skipped');
  const sources = Array.isArray(mod?.sources) ? mod.sources : [];
  const findings = Array.isArray(mod?.findings) ? mod.findings : [];
  const timing = moduleTimingText(mod);
  const targetsBits = [
    mod?.websiteChecked ? `Website: ${mod.websiteChecked}` : '',
    Array.isArray(mod?.toolsResearched) && mod.toolsResearched.length ? `Tools: ${mod.toolsResearched.join(', ')}` : '',
  ].filter(Boolean);

  const reasonText = mod?.reason || (!findings.length && !sources.length && status !== 'queued' && status !== 'running' ? 'No research findings recorded.' : '');
  const reasonHtml = reasonText
    ? `<p class="admin-primer-reason" data-primer-module-reason="1"><strong>Reason:</strong> ${esc(reasonText)}</p>`
    : '';

  const sourcesHtml = sources.length
    ? `<div class="admin-primer-sub" data-primer-module-sources="1"><h5>Sources (${sources.length})</h5><ul class="admin-primer-source-list">${sources.map((s) => {
        const href = safeHref(s.url);
        const title = s.title || s.url || 'Source';
        const link = href ? `<a href="${esc(href)}" target="_blank" rel="noopener">${esc(title)}</a>` : esc(title);
        const topic = s.topic ? `<span class="admin-manager-tag" data-primer-topic="${esc(s.topic)}">${esc(s.topic)}</span> ` : '';
        return `<li data-primer-source-id="${esc(s.id || '')}">${topic}${link} ${researchOriginBadgeHtml('primer')}</li>`;
      }).join('')}</ul></div>`
    : '';

  const findingsHtml = findings.length
    ? `<div class="admin-primer-sub" data-primer-module-findings="1"><h5>Findings (${findings.length})</h5><ul class="admin-primer-finding-list">${findings.map((f) => {
        const topic = f.topic ? `<span class="admin-manager-tag" data-primer-topic="${esc(f.topic)}">${esc(f.topic)}</span> ` : '';
        const srcRef = f.sourceId ? ` <span class="admin-meta">[${esc(f.sourceId)}]</span>` : '';
        const why = f.whyItMatters ? `<p class="admin-meta">${esc(f.whyItMatters)}</p>` : '';
        return `<li class="admin-primer-finding-item" data-primer-finding-id="${esc(f.id || '')}"><div class="admin-primer-finding-head">${topic}${researchOriginBadgeHtml('primer')}${srcRef}</div><p class="admin-primer-finding-obs">${esc(f.observation || '')}</p>${why}</li>`;
      }).join('')}</ul></div>`
    : '';

  return `<article class="admin-primer-module" data-primer-module="${esc(mod?.moduleKey || '')}" data-primer-status="${esc(status)}">
    <div class="admin-primer-module-head">
      <h4>${esc(mod?.label || mod?.moduleKey || 'Module')}</h4>
      <span class="admin-badge" data-state="${esc(status)}">${esc(status)}</span>
    </div>
    ${timing ? `<p class="admin-meta admin-primer-timing" data-primer-module-timing="1">${esc(timing)}</p>` : ''}
    ${targetsBits.length ? `<p class="admin-meta">${esc(targetsBits.join(' · '))}</p>` : ''}
    ${reasonHtml}
    ${findingsHtml}
    ${sourcesHtml}
  </article>`;
}

export function primerResearchSectionHtml(view) {
  const modules = Array.isArray(view?.modules) ? view.modules.filter((m) => m && typeof m === 'object') : [];
  if (!modules.length) return '';
  const passesLine = Number.isInteger(view?.passesUsed)
    ? `<p class="admin-meta" data-primer-research-passes="1">Primer research passes: ${esc(view.passesUsed)} / ${esc(Number.isInteger(view.maxPasses) ? view.maxPasses : 10)}</p>`
    : '';
  return `<section class="admin-primer-research" data-primer-research="1">
    <h3>Primer research</h3>
    ${passesLine}
    <div class="admin-primer-module-list">${modules.map(moduleCardHtml).join('')}</div>
  </section>`;
}
