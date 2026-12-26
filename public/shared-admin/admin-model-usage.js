// Browser-safe compact renderer for per-role and per-model token usage in
// AI Scan Admin (issue #291). Displays token counts only; prices and cost
// calculations stay on the host.

import { usageRoleLabel } from '../../lib/model-usage.js';
import { summarizeModelUsage } from '../../lib/model-usage-summary.js';

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}[c]));

function fmtInt(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return Math.round(value).toLocaleString('en-US');
}

function sourceSummary(reportedCalls, estimatedCalls) {
  const rep = Number.isInteger(reportedCalls) ? reportedCalls : 0;
  const est = Number.isInteger(estimatedCalls) ? estimatedCalls : 0;
  if (rep > 0 && est > 0) return `${rep} reported · ${est} estimated`;
  if (est > 0) return 'estimated';
  if (rep > 0) return 'reported';
  return '—';
}

function normalizeSnapshot(raw) {
  if (!raw) return summarizeModelUsage([]);
  if (Array.isArray(raw)) return summarizeModelUsage(raw);
  if (typeof raw === 'object' && Array.isArray(raw.calls)) {
    if (raw.totals && raw.byRole && raw.byModel) return raw;
    return summarizeModelUsage(raw.calls);
  }
  return summarizeModelUsage([]);
}

export function modelUsageBlockHtml(rawModelUsage, { showEmpty = true } = {}) {
  const usage = normalizeSnapshot(rawModelUsage);
  const calls = Array.isArray(usage.calls) ? usage.calls : [];
  if (!calls.length) {
    if (!showEmpty) return '';
    return '<section class="admin-telemetry admin-model-usage" data-model-usage="1"><h3>Model usage (tokens)</h3><p class="admin-qa-not-graded">No model token usage recorded for this run yet.</p></section>';
  }

  const totals = usage.totals || {};
  const hasThinking = totals.thinkingTokens != null;
  const hasCached = totals.cachedTokens != null;
  const roleRows = Object.values(usage.byRole || {});
  const modelRows = Object.values(usage.byModel || {});

  const extraTotals = [
    hasThinking ? `<div><dt>Thinking tokens</dt><dd data-model-usage-thinking="1">${esc(fmtInt(totals.thinkingTokens))}</dd></div>` : '',
    hasCached ? `<div><dt>Cached tokens</dt><dd data-model-usage-cached="1">${esc(fmtInt(totals.cachedTokens))}</dd></div>` : '',
  ].join('');

  const extraHead = `${hasThinking ? '<th>Thinking</th>' : ''}${hasCached ? '<th>Cached</th>' : ''}`;

  const roleTableHtml = roleRows.length
    ? `<div class="admin-model-usage-group" data-model-usage-by-role="1"><h4>By role (tokens)</h4><div class="admin-feedback-table-wrap"><table class="admin-feedback-table admin-telemetry-table"><thead><tr><th>Role</th><th>Calls</th><th>Input</th><th>Output</th>${extraHead}<th>Total</th><th>Source</th></tr></thead><tbody>${roleRows.map((row) => `<tr data-usage-role="${esc(row.role)}"><td>${esc(row.label || usageRoleLabel(row.role))}</td><td>${esc(fmtInt(row.calls))}</td><td>${esc(fmtInt(row.inputTokens))}</td><td>${esc(fmtInt(row.outputTokens))}</td>${hasThinking ? `<td>${esc(fmtInt(row.thinkingTokens))}</td>` : ''}${hasCached ? `<td>${esc(fmtInt(row.cachedTokens))}</td>` : ''}<td>${esc(fmtInt(row.totalTokens))}</td><td>${esc(sourceSummary(row.reportedCalls, row.estimatedCalls))}</td></tr>`).join('')}</tbody></table></div></div>`
    : '';

  const modelTableHtml = modelRows.length
    ? `<div class="admin-model-usage-group" data-model-usage-by-model="1"><h4>By model (tokens)</h4><div class="admin-feedback-table-wrap"><table class="admin-feedback-table admin-telemetry-table"><thead><tr><th>Model</th><th>Family</th><th>Calls</th><th>Input</th><th>Output</th>${extraHead}<th>Total</th><th>Source</th></tr></thead><tbody>${modelRows.map((row) => `<tr data-usage-model="${esc(row.model)}"><td><code>${esc(row.model || 'unknown')}</code></td><td>${esc(row.family || '—')}</td><td>${esc(fmtInt(row.calls))}</td><td>${esc(fmtInt(row.inputTokens))}</td><td>${esc(fmtInt(row.outputTokens))}</td>${hasThinking ? `<td>${esc(fmtInt(row.thinkingTokens))}</td>` : ''}${hasCached ? `<td>${esc(fmtInt(row.cachedTokens))}</td>` : ''}<td>${esc(fmtInt(row.totalTokens))}</td><td>${esc(sourceSummary(row.reportedCalls, row.estimatedCalls))}</td></tr>`).join('')}</tbody></table></div></div>`
    : '';

  const callsTableHtml = `<details class="admin-telemetry-details" data-model-usage-calls="1"><summary>Per-call breakdown (${calls.length})</summary><div class="admin-feedback-table-wrap"><table class="admin-feedback-table admin-telemetry-table"><thead><tr><th>Role</th><th>Model</th><th>Family</th><th>Lane</th><th>Input</th><th>Output</th>${extraHead}<th>Source</th></tr></thead><tbody>${calls.map((call, idx) => `<tr data-usage-call="${idx}" data-usage-role="${esc(call.role)}"><td>${esc(usageRoleLabel(call.role))}</td><td><code>${esc(call.model || 'unknown')}</code></td><td>${esc(call.family || '—')}</td><td>${esc(call.lane || '—')}</td><td>${esc(fmtInt(call.inputTokens))}</td><td>${esc(fmtInt(call.outputTokens))}</td>${hasThinking ? `<td>${esc(fmtInt(call.thinkingTokens))}</td>` : ''}${hasCached ? `<td>${esc(fmtInt(call.cachedTokens))}</td>` : ''}<td>${esc(call.usageSource || 'reported')}</td></tr>`).join('')}</tbody></table></div></details>`;

  return `<section class="admin-telemetry admin-model-usage" data-model-usage="1"><h3>Model usage (tokens)</h3><p class="admin-meta">Token counts only — pricing is applied separately on the host.</p><dl class="admin-telemetry-grid"><div><dt>Calls</dt><dd data-model-usage-calls-count="1">${esc(fmtInt(totals.calls))}</dd></div><div><dt>Input / Output / Total tokens</dt><dd data-model-usage-totals="1">${esc(fmtInt(totals.inputTokens))} / ${esc(fmtInt(totals.outputTokens))} / ${esc(fmtInt(totals.totalTokens))}</dd></div>${extraTotals}<div><dt>Usage source</dt><dd data-model-usage-source="1">${esc(sourceSummary(totals.reportedCalls, totals.estimatedCalls))}</dd></div></dl>${roleTableHtml}${modelTableHtml}${callsTableHtml}</section>`;
}
