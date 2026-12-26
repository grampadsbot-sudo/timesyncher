// App-performance and deliverables section of the per-run analysis (#330).
// Pure module shared between server and browser — zero model calls, zero side effects.
// Model names are read from the saved run; none are written here.

import { clean, formatMs, median, plural } from './run-analysis-text.js';
import { resolveOwnerWaitMs } from './turn-timing.js';

function label(meta) {
  if (!meta) return '';
  if (typeof meta === 'string') return clean(meta);
  return clean(meta.label || meta.model || meta.family);
}

function modelRows(run) {
  const rows = [];
  const stage = run?.stageModels && typeof run.stageModels === 'object' ? run.stageModels : null;
  if (stage) {
    for (const [role, models] of Object.entries(stage)) {
      const list = (Array.isArray(models) ? models : [models]).map(clean).filter(Boolean);
      if (list.length) rows.push({ role, model: list.join(', ') });
    }
  }
  const add = (role, meta) => {
    const text = label(meta);
    if (text && !rows.some((r) => r.role === role)) rows.push({ role, model: text });
  };
  add('chat', run?.conversationModelMeta);
  add('turn', run?.turnModelMeta);
  add('strong', run?.strongModelMeta);
  add('writer', run?.writerModel);
  return rows;
}

function stepRow(name, values) {
  const nums = values.filter((v) => Number.isFinite(v));
  if (!nums.length) return null;
  return { step: name, count: nums.length, median: formatMs(median(nums)), slowest: formatMs(Math.max(...nums)) };
}

function stepTimings(run, turns, research) {
  const records = Array.isArray(run?.turnRecords) ? run.turnRecords : [];
  const jobs = (run?.steering || run?.conversationManagers?.steering)?.jobs || [];
  const recordByAppTurn = new Map();
  for (const r of records) {
    if (r?.appTurn != null && !recordByAppTurn.has(Number(r.appTurn))) {
      recordByAppTurn.set(Number(r.appTurn), r);
    }
  }
  const replyWaits = [];
  const seenAppTurns = new Set();
  let lastOwnerTurn = null;
  for (const t of Array.isArray(turns) ? turns : []) {
    if (!t) continue;
    if (t.speaker === 'OWNER') {
      lastOwnerTurn = t;
      continue;
    }
    if (t.speaker !== 'APP') continue;
    if (t.tag === 'welcome' || t.tag === 'welcome_template') continue;
    const record = t.turn != null ? (recordByAppTurn.get(Number(t.turn)) || null) : null;
    const wait = resolveOwnerWaitMs(t, { prevOwnerTurn: lastOwnerTurn, record });
    lastOwnerTurn = null;
    if (t.turn != null) seenAppTurns.add(Number(t.turn));
    if (wait.ms !== null) {
      replyWaits.push({ turn: t.turn, ms: wait.ms, source: wait.source, serverMs: wait.serverMs });
    }
  }
  for (const r of records) {
    if (!r || (r.appTurn != null && seenAppTurns.has(Number(r.appTurn)))) continue;
    const wait = resolveOwnerWaitMs(null, { record: r });
    if (wait.ms !== null) {
      replyWaits.push({ turn: r.appTurn, ms: wait.ms, source: wait.source, serverMs: wait.serverMs });
    }
  }
  const hasUiWaits = replyWaits.some((w) => w.source === 'ui');
  const rows = [
    stepRow('Owner turn: extract', records.map((r) => r?.extract?.totalMs)),
    stepRow('Owner turn: reply', records.map((r) => r?.reply?.totalMs)),
    hasUiWaits ? stepRow('Owner turn: server total', replyWaits.map((w) => w.serverMs)) : null,
    stepRow('Reply wait (owner sees)', replyWaits.map((w) => w.ms)),
    stepRow('Steering job: queue', jobs.map((j) => j?.queueMs)),
    stepRow('Steering job: model', jobs.map((j) => j?.modelMs)),
    stepRow('Live research pass', (research?.passes || []).map((p) => p.durationMs)),
  ].filter(Boolean);
  const slowTurn = replyWaits
    .filter((w) => w.ms > 0)
    .sort((a, b) => b.ms - a.ms)[0] || null;
  return { rows, slowTurn };
}

function failures(run, turns, research, steering, scoreboard) {
  const items = [];
  const records = Array.isArray(run?.turnRecords) ? run.turnRecords : [];
  const skipped = records.filter((r) => r?.extract?.skipped === true).map((r) => r.appTurn);
  if (skipped.length) items.push(`Extraction skipped on turn ${skipped.join(', ')}.`);
  const fallbacks = turns.filter((t) => clean(t.turnTiming?.fallbackReason));
  for (const t of fallbacks.slice(0, 3)) items.push(`Turn ${t.turn} fell back: ${clean(t.turnTiming.fallbackReason)}.`);
  for (const p of research?.passes || []) {
    if (p.status === 'failed' || p.status === 'timeout') items.push(`Live research pass ${p.passNumber} ${p.status}${p.reason ? `: ${p.reason}` : ''}.`);
  }
  if (steering?.stats?.failedJobs) items.push(`${plural(steering.stats.failedJobs, 'steering job')} failed.`);
  const soft = Array.isArray(scoreboard?.customer?.softWarnings) ? scoreboard.customer.softWarnings : [];
  for (const w of soft.slice(0, 3)) items.push(`Retry/guard warning (turn ${w.turn ?? '?'}): ${clean(w.message)}.`);
  return items;
}

function present(...values) {
  return values.some((v) => clean(v));
}

// A deliverable counts as present when its file is in the admin record, the
// output manifest, or the suite's saved file list. When those disagree the
// analysis says so, without calling a listed file missing.
function deliverables(run, manifest, scoreboard) {
  const version = run?.report?.versions?.[0] || null;
  const arm = manifest?.arms ? Object.values(manifest.arms).find((a) => a && typeof a === 'object') : null;
  const savedFiles = scoreboard?.customer?.files && typeof scoreboard.customer.files === 'object' ? scoreboard.customer.files : null;
  // Returns who lists the file ('the output manifest', "the run's saved output files"), false, or null when neither was given.
  const listed = (manifestValue, savedKey) => {
    if (!arm && !savedFiles) return null;
    if (manifestValue) return 'the output manifest';
    return savedFiles && present(savedFiles[savedKey]) ? "the run's saved output files" : false;
  };
  const noVersion = version ? '' : 'No report version is stored on the admin record yet';
  const neither = arm || savedFiles ? ', and the output manifest does not list it' : '';
  const why = (base) => `${noVersion || base}${neither}.`;
  const rows = [
    { label: 'Report PDF', reportFile: true, admin: present(version?.pdfOpen, version?.pdf, version?.pdfPathname), reason: why('No report PDF stored on this version'), listed: listed(present(arm?.pdf_pathname), 'report') },
    { label: 'Video', reportFile: true, admin: present(version?.videoOpen, version?.video, version?.videoPathname), reason: why('No video stored on this version'), listed: listed(present(arm?.video_pathname), 'video') },
    { label: '2-page summary PDF', reportFile: true, admin: present(version?.summaryPdfOpen, version?.summaryPdf, version?.summaryPdfPathname), reason: clean(run?.summaryPdfReason || version?.summaryPdfReason) || why('No summary PDF stored on this version'), listed: listed(present(arm?.summary_pdf_pathname), 'summary') },
  ];
  const primer = run?.primerDeliverables;
  const manifestSheets = arm?.primer_pdfs?.cheatsheets && typeof arm.primer_pdfs.cheatsheets === 'object' ? Object.keys(arm.primer_pdfs.cheatsheets).length : 0;
  const manifestThirty = arm ? present(arm.primer_pdfs?.thirty_day?.pathname, typeof arm.primer_pdfs?.thirty_day === 'string' ? arm.primer_pdfs.thirty_day : '') && 'the output manifest' : null;
  if (primer) {
    const sheets = Array.isArray(primer.cheatSheets) ? primer.cheatSheets : [];
    const okSheets = sheets.filter((s) => s.url).length;
    const firstReason = sheets.find((s) => !s.url)?.missingReason || '';
    const noPrimer = !run?.primerAnswers && okSheets === 0 && !primer.thirtyDay?.url && !manifestSheets;
    rows.push({ label: `AI Primer cheat sheets (${okSheets} of ${sheets.length})`, optional: noPrimer, admin: sheets.length > 0 && okSheets === sheets.length, reason: clean(firstReason) || 'No cheat sheets listed.', listed: arm ? manifestSheets > 0 && 'the output manifest' : null });
    rows.push({ label: 'First 30 Days Action Sheet', optional: noPrimer, admin: Boolean(primer.thirtyDay?.url), reason: clean(primer.thirtyDay?.missingReason) || 'Not listed.', listed: manifestThirty });
  } else if (arm?.primer_pdfs) {
    rows.push({ label: `AI Primer cheat sheets (${manifestSheets} in the output manifest)`, admin: false, reason: 'Neither the admin record nor the output manifest lists cheat sheets.', listed: manifestSheets > 0 && 'the output manifest' });
    rows.push({ label: 'First 30 Days Action Sheet', admin: false, reason: 'Neither the admin record nor the output manifest lists it.', listed: manifestThirty });
  }
  for (const r of rows) r.ok = r.admin || Boolean(r.listed);
  const mj = run?.mobileJourney;
  rows.push({ label: 'Mobile journey video (QA only)', optional: true, ok: mj?.status === 'ok', admin: mj?.status === 'ok', reason: mj ? clean(mj.reason || `status ${mj.status || 'unknown'}`) : 'No mobile journey recording saved.', listed: manifest?.mobileJourney ? manifest.mobileJourney.status === 'ok' && 'the output manifest' : null });
  const mismatches = rows
    .filter((r) => r.listed !== null && r.listed !== undefined && Boolean(r.listed) !== r.admin)
    .map((r) => (r.listed
      ? `${r.label}: listed in ${r.listed}, but the admin record does not${r.reportFile ? (version ? ' have it on the latest version' : ' have a report version yet') : ''}. Counted as present.`
      : `${r.label}: the admin record has it, but the output manifest does not list it. Counted as present.`));
  return {
    rows: rows.map((r) => ({ label: r.label, ok: r.ok, reason: r.ok ? '' : r.reason, source: r.ok ? (r.admin ? 'the admin record' : r.listed) : null })),
    missing: rows.filter((r) => !r.ok && !r.optional).length,
    required: rows.filter((r) => !r.optional).length,
    mismatches,
  };
}

function usage(run) {
  const t = run?.telemetrySummary || run?.telemetry;
  if (!t || !(t.calls > 0)) return null;
  const parts = [`${plural(t.calls, 'model call')}`];
  if (Number.isFinite(t.total_tokens) && t.total_tokens > 0) parts.push(`${t.total_tokens.toLocaleString('en-US')} tokens`);
  if (Number.isFinite(t.shadow_usd) && t.shadow_usd > 0) parts.push(`about $${t.shadow_usd.toFixed(2)} saved cost estimate`);
  return `${parts.join(', ')} during the chat${t.estimated ? ' (estimated)' : ''}.`;
}

export function analyzePerformance(run, turns, { research = null, steering = null, manifest = null, scoreboard = null } = {}) {
  const models = modelRows(run);
  const steps = stepTimings(run, turns, research);
  const failed = failures(run, turns, research, steering, scoreboard);
  const files = deliverables(run, manifest, scoreboard);
  const points = [];
  if (!models.length) points.push({ kind: 'missing', text: 'No model record is saved for this run.' });
  if (!steps.rows.length) points.push({ kind: 'missing', text: 'No per-step timings are saved for this run.' });
  if (steps.slowTurn) {
    const { turn, ms, source, serverMs } = steps.slowTurn;
    const basis = source === 'ui'
      ? (Number.isFinite(serverMs) && serverMs > 0 ? `browser UI wait; server ${formatMs(serverMs)}` : 'browser UI wait')
      : source === 'server'
        ? 'server end-to-end'
        : source === 'timestamp'
          ? 'owner-to-reply elapsed'
          : 'extract + reply';
    points.push({ kind: 'info', text: `Slowest owner turn: turn ${turn} took ${formatMs(ms)} (${basis}).` });
  }
  points.push(failed.length
    ? { kind: 'issue', text: `${plural(failed.length, 'failure or retry', 'failures or retries')} recorded.` }
    : { kind: 'good', text: 'No failures, fallbacks, or retries recorded.' });
  const use = usage(run);
  if (use) points.push({ kind: 'info', text: use });
  points.push(files.missing
    ? { kind: 'issue', text: `${files.missing} of ${files.required} customer deliverables are missing.` }
    : { kind: 'good', text: `All ${files.required} customer deliverables are present.` });
  for (const m of files.mismatches) points.push({ kind: 'info', text: m });
  return { models, steps: steps.rows, failures: failed, deliverables: files.rows, mismatches: files.mismatches, points, stats: { failures: failed.length, deliverablesMissing: files.missing, deliverables: files.required } };
}
