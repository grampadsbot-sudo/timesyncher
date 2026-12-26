// Admin review statuses for the All Customers list.
// Shared browser + server pure module (no DOM, no Node APIs).
//
// PR 1 only displays these. It does not approve, queue, or send.
// The later delivery rule (not applied here) is
// send_at = max(scan_finished_at + 4h, approved_at).
// Nothing sends unless both the PDF and the video on a specific version
// are approved, and there is never an auto-send.
// The countdown in this file is only the time left until the 4h mark.

export const REVIEW_WINDOW_MS = 4 * 60 * 60 * 1000;

export const DELIVERY_RULE = {
  implemented: false,
  autoSend: false,
  formula: 'send_at = max(scan_finished_at + 4h, approved_at)',
  requires: 'approval of both the PDF and the video on a specific version',
};

// intake is the PR 1 gathering fixture (Harbor Street).
// awaiting_review, redo_running, approved_queued, and sent are the delivery
// statuses. The others are reserved so a later run can use them without a
// new list shape. approved_sent is not a status: a run is approved_queued,
// then sent.
export const ADMIN_STATES = {
  intake: { label: 'Intake', countdown: false, timestamp: null },
  generating: { label: 'Generating', countdown: false, timestamp: null },
  usage_hold: { label: 'Usage hold', countdown: false, timestamp: null },
  source_unavailable: { label: 'Source unavailable', countdown: false, timestamp: null },
  awaiting_review: { label: 'Awaiting review', countdown: true, timestamp: null },
  redo_running: { label: 'Redo running', countdown: false, timestamp: null },
  redo_failed: { label: 'Redo failed', countdown: false, timestamp: null },
  approved_queued: { label: 'Approved, queued', countdown: false, timestamp: null },
  sent: { label: 'Sent', countdown: false, timestamp: 'sentAt' },
  owner_editing: { label: 'Owner editing', countdown: false, timestamp: null },
  delayed: { label: 'Delayed', countdown: false, timestamp: null },
  failed: { label: 'Failed', countdown: false, timestamp: null },
  partial: { label: 'Partial', countdown: false, timestamp: null },
  blocked: { label: 'Blocked', countdown: false, timestamp: null },
};

export function stateLabel(state) {
  return ADMIN_STATES[state]?.label || '';
}

// The admin note shown when a run has no report or video to open. It names
// the run's real state, so an awaiting-review or sent run never claims to be
// "still in intake".
const EMPTY_REPORT_NOTES = {
  intake: 'No report or video yet. This run is still in intake, so there is nothing to play or open.',
  generating: 'No report or video yet. They are still being made for this run.',
  awaiting_review: 'No report or video file is stored on this run. It is awaiting review; the deliverables it does have are listed below.',
  redo_running: 'A redo is running. The new report and video will show here when it finishes.',
  approved_queued: 'This run is approved and queued, but no report or video file is stored here to open.',
  sent: 'This run was sent, but no report or video file is stored here to open.',
};

export function emptyReportNote(state) {
  if (EMPTY_REPORT_NOTES[state]) return EMPTY_REPORT_NOTES[state];
  const label = stateLabel(state);
  return label
    ? `No report or video is stored on this run. Status: ${label}.`
    : 'No report or video is stored on this run.';
}

export function reviewWindowEnd(scanFinishedAt) {
  const started = Date.parse(scanFinishedAt || '');
  if (!Number.isFinite(started)) return null;
  return new Date(started + REVIEW_WINDOW_MS).toISOString();
}

export function countdownLabel(scanFinishedAt, now = Date.now()) {
  const end = Date.parse(reviewWindowEnd(scanFinishedAt) || '');
  if (!Number.isFinite(end)) return '';
  const remaining = end - now;
  if (remaining <= 0) return '4h mark passed';
  const minutes = Math.max(1, Math.ceil(remaining / 60000));
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return hours ? `${hours}h ${mins}m to the 4h mark` : `${mins}m to the 4h mark`;
}

export function hstStamp(iso) {
  const time = Date.parse(iso || '');
  if (!Number.isFinite(time)) return '';
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'Pacific/Honolulu',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(time);
}
