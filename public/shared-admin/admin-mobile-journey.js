// Mobile journey video player & missing-reason view for AI Scan Admin (#270).

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}[c]));

export const LEGACY_MOBILE_JOURNEY_REASON = 'Not recorded for this run (before Dec 12, 2026)';

function formatBytes(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${Math.round(bytes)} B`;
}

function formatDurationSec(sec) {
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec < 0) return '';
  const rounded = Math.round(sec);
  if (rounded < 60) return `${Number(sec.toFixed(1))}s`;
  const mins = Math.floor(rounded / 60);
  const rem = rounded % 60;
  return `${mins}m ${String(rem).padStart(2, '0')}s`;
}

export function mobileJourneyHtml(run, { title = '', mediaUrl = '' } = {}) {
  const heading = title || run?.business || run?.name || 'Customer run';
  const mj = run?.mobileJourney && typeof run.mobileJourney === 'object' ? run.mobileJourney : null;
  const openUrl = String(run?.mobileJourneyOpen || run?.mobileJourneyUrl || mj?.url || '').trim();
  const status = String(mj?.status || (openUrl ? 'ok' : 'legacy')).trim().toLowerCase();

  if (!openUrl) {
    const reason = mj
      ? (String(mj.reason || '').trim() || (status === 'disabled' ? 'Recording disabled for this run' : 'Recording did not produce a playable video'))
      : LEGACY_MOBILE_JOURNEY_REASON;
    const statusLine = mj
      ? `<p class="admin-meta" data-mobile-journey-status-line="1">Status: <strong>${esc(status)}</strong>${mj.mode ? ` · Mode: <code>${esc(mj.mode)}</code>` : ''}</p>`
      : '';
    return `<div class="admin-read admin-missing-notice admin-mobile-journey-missing" data-mobile-journey="1" data-mobile-journey-missing="1" data-mobile-journey-status="${esc(status)}" role="status">
      <h2>${esc(heading)} — Mobile journey</h2>
      <p class="admin-missing-banner"><strong>Mobile journey not recorded:</strong> <span data-mobile-journey-reason="1">${esc(reason)}</span></p>
      ${statusLine}
    </div>`;
  }

  const playerSrc = String(mediaUrl || openUrl).trim();
  const modeText = mj?.mode ? mj.mode : 'live-ui';
  const durationText = formatDurationSec(mj?.durationSec);
  const sizeText = formatBytes(mj?.bytes);
  const viewportText = mj?.viewport?.width && mj?.viewport?.height
    ? `${mj.viewport.width}×${mj.viewport.height}${mj.viewport.deviceScaleFactor ? ` @${mj.viewport.deviceScaleFactor}x` : ''}`
    : '390×844';
  const metaBits = [
    modeText,
    durationText,
    sizeText,
    viewportText,
    mj?.archiveMethod === 'blob-direct' ? 'direct blob' : '',
  ].filter(Boolean).join(' · ');

  // A failed journey keeps the video up to the screen where the phone got stuck (#476).
  const stopped = status === 'failed';
  const statusBadgeState = status === 'partial' || stopped ? 'partial' : 'sent';
  const statusBadgeLabel = stopped ? 'Journey stopped' : status === 'partial' ? 'Partial recording' : 'Recorded';
  const partialNote = (status === 'partial' || stopped) && mj?.reason
    ? `<p class="admin-mobile-journey-note" data-mobile-journey-partial="1"><strong>${stopped ? 'Journey stopped' : 'Partial recording'}:</strong> <span data-mobile-journey-reason="1">${esc(mj.reason)}</span></p>`
    : '';

  return `<div class="admin-mobile-journey" data-mobile-journey="1" data-mobile-journey-status="${esc(status)}" data-mobile-journey-mode="${esc(modeText)}">
    <div class="admin-report-bar" role="group" aria-label="Mobile journey video">
      <span class="admin-badge" data-state="${esc(statusBadgeState)}">${esc(statusBadgeLabel)}</span>
      <a class="site-pane-open" href="${esc(playerSrc)}" download="mobile-journey.mp4" target="_blank" rel="noopener" data-mobile-journey-download="1">Download MP4</a>
      ${metaBits ? `<span class="admin-meta admin-mobile-journey-meta" data-mobile-journey-meta="1">${esc(metaBits)}</span>` : ''}
    </div>
    <div class="admin-pane-scroll" data-admin-scroll="mobile-journey">
      <div class="admin-mobile-journey-body">
        <h2>${esc(heading)} — Mobile journey</h2>
        ${partialNote}
        <div class="admin-mobile-journey-stage">
          <video class="admin-mobile-journey-video" controls playsinline preload="metadata" src="${esc(playerSrc)}" data-file="${esc(openUrl)}" aria-label="${esc(heading)} mobile journey video"></video>
        </div>
      </div>
    </div>
  </div>`;
}
