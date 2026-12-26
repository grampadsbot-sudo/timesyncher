// v1/v2 switch, before/after diffs, and side-by-side file links for Admin.
import { diffHtml, renderOverallMarkdown } from './admin-overall-markdown.js';

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}[c]));

function mediaUrl(runId, kind, versionId) {
  if (!runId || !versionId) return '';
  return `/api/admin/media?run=${encodeURIComponent(runId)}&kind=${encodeURIComponent(kind)}&version=${encodeURIComponent(versionId)}`;
}

function versionIds(run) {
  const versions = run?.report?.versions || [];
  const current = versions[0];
  const prior = versions.find((item) => item && item.id !== current?.id) || versions[1];
  return {
    v2: current?.id || (run?.deliverables?.version ? `v${run.deliverables.version}` : 'v2'),
    v1: prior?.id || 'v1',
    current,
    prior,
  };
}

export function overallRevisionBarHtml(run) {
  const revision = run?.overallRevision;
  if (!revision) return '';
  const failed = revision.status === 'failed' || revision.status === 'skipped';
  const reason = revision.reason || 'The revision pass did not complete.';
  const ids = versionIds(run);
  const runId = run?.id || '';
  const links = [
    ['pdf', 'Report'],
    ['summary', 'Two-page summary'],
    ['video', 'Video'],
  ].map(([kind, label]) => {
    const v1 = mediaUrl(runId, kind, ids.v1);
    const v2 = mediaUrl(runId, kind, ids.v2);
    return `<span class="admin-overall-side-links">${esc(label)}: <a href="${esc(v1)}" target="_blank" rel="noopener" data-overall-open="v1-${esc(kind)}">v1</a> · <a href="${esc(v2)}" target="_blank" rel="noopener" data-overall-open="v2-${esc(kind)}">v2</a></span>`;
  }).join('');
  return `<section class="admin-ra-card admin-overall-revision" data-overall-revision="${esc(revision.status || '')}">
    <h3>Deliverable versions</h3>
    ${failed
      ? `<p class="admin-meta" data-overall-revision-failed="1">The revision pass did not complete. ${esc(reason)} Admin is showing v1.</p>`
      : `<p class="admin-meta">v1 is the first report, summary, video, and Overall analysis. v2 is the revised set after one Overall analysis pass.</p>`}
    <div class="admin-overall-version-switch" role="tablist" aria-label="Overall analysis versions">
      <label><input type="radio" name="overall-analysis-version" value="v2" ${failed ? '' : 'checked'} data-overall-version="v2"> v2</label>
      <label><input type="radio" name="overall-analysis-version" value="v1" ${failed ? 'checked' : ''} data-overall-version="v1"> v1</label>
    </div>
    <p class="admin-overall-side-by-side" data-overall-side-by-side="1">${links}</p>
    <p class="admin-meta"><a href="?view=overall-analysis" data-overall-diff-link="1">Open before/after diffs</a></p>
  </section>`;
}

function snapshotText(revision, key, which) {
  return revision?.[which]?.[key] || '';
}

export function overallRevisionDiffHtml(run) {
  const revision = run?.overallRevision;
  if (!revision?.v1) return '';
  const v1 = revision.v1;
  const v2 = revision.v2 || {};
  const v1Analysis = v1.analysis?.text || run?.overallAnalysisPass1?.text || '';
  const v2Analysis = v2.analysis?.text || (revision.status === 'complete' ? run?.overallAnalysis?.text : '') || '';
  return `<section class="admin-ra-card" data-overall-diffs="1">
    <h3>Before/after diffs</h3>
    <h4>Overall analysis</h4>
    ${diffHtml(v1Analysis, v2Analysis, 'overall-analysis')}
    <h4>Report text</h4>
    ${diffHtml(snapshotText(revision, 'reportText', 'v1'), snapshotText(revision, 'reportText', 'v2'), 'report')}
    <h4>Two-page summary text</h4>
    ${diffHtml(snapshotText(revision, 'summaryText', 'v1'), snapshotText(revision, 'summaryText', 'v2'), 'summary')}
    <h4>Video script</h4>
    ${diffHtml(snapshotText(revision, 'videoScript', 'v1'), snapshotText(revision, 'videoScript', 'v2'), 'video-script')}
  </section>`;
}

export function overallAnalysisBodyHtml(run, text) {
  const revision = run?.overallRevision;
  const v1Text = revision?.v1?.analysis?.text || run?.overallAnalysisPass1?.text || '';
  const v2Text = revision?.status === 'complete'
    ? (revision?.v2?.analysis?.text || text)
    : text;
  const showSwitch = Boolean(revision && (v1Text || v2Text));
  if (!showSwitch) {
    return `<article class="admin-ra-card admin-overall-text" data-overall-rendered="1">${renderOverallMarkdown(text)}</article>`;
  }
  return `<article class="admin-ra-card admin-overall-text" data-overall-rendered="1" data-overall-version-body="v2">${renderOverallMarkdown(v2Text || text)}</article>
    <article class="admin-ra-card admin-overall-text" data-overall-rendered="1" data-overall-version-body="v1">${renderOverallMarkdown(v1Text || text)}</article>`;
}
