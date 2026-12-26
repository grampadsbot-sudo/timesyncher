// Saved feedback for Admin Analysis. The grader owns the outcome and means.
// These display cutoffs mirror rubric.js, which also imports Node-only PDF tools.
const MEAN_BAR = 4;
const DIMENSION_BAR = 3;
const rows = (value) => Array.isArray(value) ? value.filter(Boolean) : [];
const hasText = (value) => typeof value === 'string' && value.trim().length > 0;

function rubricSummary(run, report) {
  const rubric = run.qaChecklist?.rubric;
  const scores = rubric?.scores ?? run.scores ?? run.qaScores ?? run.scanQa?.scores ?? report?.scores ?? {};
  const saved = rows(rubric?.dimensions);
  const dimensions = (saved.length ? saved : Object.keys(scores).map((key) => ({ key })))
    .map(({ key, label, group, score }) => ({ label: label || key, group, score: score ?? scores[key] }))
    .filter((d) => Number.isFinite(d.score));

  const t = rubric?.thresholds || {};
  const points = [];
  const reasons = rows(t.reasons).filter(hasText);
  const hasScores = dimensions.length || [t.meanOwnerScore, t.meanWriterScore, t.minScore].some(Number.isFinite);
  if (!hasScores && !reasons.length && typeof t.ok !== 'boolean') {
    return { dimensions, points: [{ kind: 'missing', text: 'No rubric scores are saved.' }], available: false };
  }

  if (typeof t.ok === 'boolean') {
    points.push({ kind: t.ok ? 'good' : 'issue', text: t.ok ? 'Rubric passed.' : 'Rubric failed.' });
  }
  for (const [label, mean] of [['Owner survey mean', t.meanOwnerScore], ['Writer rubric mean', t.meanWriterScore]]) {
    if (!Number.isFinite(mean)) {
      points.push({ kind: 'missing', text: `${label} was not saved.` });
      continue;
    }
    const low = mean < MEAN_BAR;
    points.push({ kind: low ? 'issue' : 'info', text: `${label} ${mean} (${low ? 'below' : 'target'} ${MEAN_BAR.toFixed(1)})` });
  }
  if (Number.isFinite(t.minScore)) points.push({ kind: 'info', text: `Minimum score ${t.minScore}` });
  const low = dimensions.filter((d) => d.score < DIMENSION_BAR);
  if (low.length) {
    points.push({ kind: 'issue', text: `Below ${DIMENSION_BAR} — ${low.map((d) => `${d.label} (${d.score})`).join(', ')}` });
  }
  for (const text of reasons) points.push({ kind: 'issue', text });
  return { available: true, dimensions, points };
}

function feedbackNotes(run) {
  const checklist = run.qaChecklist;
  const flags = new Map();
  // A suite blocker is often also a checklist flag. Keep the full flag text.
  for (const flag of [
    ...rows(checklist?.flags), ...rows(run.flags), ...rows(run.qaFlags), ...rows(run.scanQa?.flags),
    ...rows(run.runOutcome?.blockers).map((b) => ({ ...b, severity: 'blocker' })),
  ]) {
    const { severity, stage, turn, implication } = flag;
    const message = flag.message || flag.text;
    if (!hasText(message)) continue;
    const key = JSON.stringify([severity, stage, turn, message]);
    if (!flags.get(key)?.implication) flags.set(key, { severity, stage, turn, message, implication });
  }
  const notes = [...flags.values()].map(({ severity, stage, turn, message, implication }) => {
    const where = [severity, stage, turn != null ? `turn ${turn}` : ''].filter(Boolean).join(' · ');
    return { kind: 'issue', text: [where, message, implication].filter(Boolean).join(' — ') };
  });
  for (const item of rows(checklist?.items ?? run.scanQa?.checklist?.items)) {
    if (!['fail', 'failed'].includes(item.status) && item.ok !== false && item.passed !== false) continue;
    notes.push({ kind: 'issue', text: ['Checklist failed', item.label, item.note || item.detail].filter(Boolean).join(' — ') });
  }
  return notes;
}

function ownerReaction(report, arm) {
  // Ramp prefixes the reaction with the writer slug. Older records can
  // carry the default tag without saving the corresponding writer list.
  const raw = hasText(report?.comment) ? report.comment : '';
  const tag = raw.match(/^\[([\w-]+)\] /);
  const tagged = tag && (tag[0] === '[gpt] ' || tag[1] === arm?.writer || rows(arm?.writers).includes(tag[1]));
  const comment = tagged ? raw.slice(tag[0].length) : raw;
  const reaction = [];
  if (hasText(comment)) reaction.push({ kind: 'info', text: comment });
  else reaction.push({ kind: 'missing', text: 'No written reaction is saved.' });
  if (hasText(report?.confusion)) reaction.push({ kind: 'info', text: `What was confusing — ${report.confusion}` });
  if (hasText(report?.implication)) reaction.push({ kind: 'info', text: `Checkpoint implication — ${report.implication}` });
  // The ramp checkpoint stores the suite flag implication separately from
  // the writer's suggestion, which isn't carried over at publish time.
  if (tagged || (hasText(comment) && !hasText(report?.implication))) {
    reaction.push({ kind: 'missing', text: 'The writer’s own suggestion was not saved.' });
  }
  return reaction;
}

export function analyzeFeedback(run = {}) {
  const checkpoints = rows(run.feedback?.checkpoints);
  const report = checkpoints.find((cp) => cp.id === 'after_report_video');
  const rubric = rubricSummary(run, report);
  const notes = feedbackNotes(run);
  if (!rubric.available && !checkpoints.length && !notes.length) {
    return { available: false, reason: 'No survey scores, written reaction, or Feedback & QA notes are saved for this run.' };
  }

  return {
    available: true, rubric, reaction: ownerReaction(report, run.runOutcome?.arm), notes,
    checkpoints: checkpoints.map((cp) => ({
      label: cp.label || cp.id, question: cp.question,
      rating: Number.isFinite(cp.rating) ? cp.rating : null, skipped: cp.skipped?.reason,
    })),
  };
}
