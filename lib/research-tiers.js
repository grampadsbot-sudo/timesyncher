// Research tiers for the Dialog PDF and Admin Research analysis (#482).
// Splits saved research into Primer, Quick Pass (in-chat), Full Pass (after the
// call) and host pre-writer research, and says what each one visibly added.
// Pure and deterministic: it only reads saved records and never guesses.

import {
  cleanText,
  collectNormalizedTurns,
  computeDurationMs,
  containsPhrase,
  formatDurationWithMinutes as formatDuration,
  inferTriggerTurn,
  normalizeUrlForMatch,
  parseTimestampMs,
  passWindowRelativeToTurns,
} from './live-research-analysis-text.js';

const rows = (v) => (Array.isArray(v) ? v : []);
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

export const RESEARCH_TIERS = Object.freeze([
  {
    key: 'primer',
    title: 'Primer research (before the chat)',
    purpose: 'Looks up each Primer topic while the owner answers the AI Primer, so the chat starts with real local facts.',
  },
  {
    key: 'quick',
    title: 'Quick Pass - short research during the chat',
    purpose: 'Short background lookups (about 15-35 seconds) that give the chat real local facts and competitor names while the owner is still talking; the chat never waits for them.',
  },
  {
    key: 'full',
    title: 'Full Pass - full research after the call',
    purpose: 'Deeper research that starts after the call closes and the owner confirms the intake, and feeds the report and video.',
  },
  {
    key: 'host',
    title: 'Pre-writer research (writer host)',
    purpose: 'Verified local peer list the writer host saves before writing, used as report and video evidence.',
  },
]);

export function tierOfPass(pass) {
  const id = cleanText(pass?.id);
  const kind = cleanText(pass?.kind).toLowerCase();
  const speed = cleanText(pass?.speed).toLowerCase();
  if (kind === 'primer' || id === 'primer') return 'primer';
  if (kind === 'host' || id.startsWith('host-')) return 'host';
  if (kind === 'full' || speed === 'full' || id.startsWith('live-full-')) return 'full';
  return 'quick';
}

export function quickPassKindLabel(kind) {
  const k = cleanText(kind).toLowerCase();
  if (k === 'full') return 'Full Pass';
  if (k === 'primer') return 'Primer';
  if (k === 'host') return 'Pre-writer (host)';
  return k ? `Quick Pass (${k})` : 'Quick Pass';
}

function statusLabel(status, reason) {
  const s = cleanText(status).toLowerCase();
  if ((s === 'failed' || s === 'skipped') && /time\s*-?out|timed[_ ]out/i.test(reason || '')) return 'timed out';
  if (s === 'queued' || s === 'running' || s === 'claimed') return `${s} (not finished when saved)`;
  return s || 'not recorded';
}

const countLabel = (n) => (Number.isInteger(n) ? String(n) : 'not recorded');

function formatAt(iso) {
  const ms = parseTimestampMs(iso);
  if (ms === null) return 'not recorded';
  // Hawaii has no daylight saving time, so HST is a fixed UTC-10 offset.
  return `${new Date(ms - 10 * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ')} HST`;
}

function modelLabel(pass) {
  const parts = [cleanText(pass?.model), cleanText(pass?.lane), cleanText(pass?.family), cleanText(pass?.backend)]
    .filter(Boolean);
  return parts.length ? [...new Set(parts)].join(' · ') : 'not recorded';
}

function storeItemsFor(store, predicate) {
  const competitors = rows(store?.competitors).filter((c) => c?.passId && predicate(c.passId));
  const regional = rows(store?.regionalBenchmarks).filter((c) => c?.passId && predicate(c.passId));
  const observations = rows(store?.observations).filter((o) => o?.passId && predicate(o.passId));
  const urls = new Set([...competitors, ...regional, ...observations]
    .map((i) => normalizeUrlForMatch(i.sourceUrl)).filter(Boolean));
  return { competitors, regional, observations, urls };
}

// Compact, browser-safe projection of the shared research store. Admin runs
// carry this instead of the full session state.
export function compactResearchStore(state) {
  const research = isObj(state?.research) ? state.research : null;
  const host = isObj(state?.hostResearch) ? state.hostResearch : null;
  if (!research && !host) return null;
  const peer = (p) => ({ name: cleanText(p?.name), passId: p?.passId || null, sourceUrl: p?.sourceUrl || null });
  return {
    passes: rows(research?.passes).filter(isObj).map((p) => ({
      id: p.id || null, kind: p.kind || null, ...(p.speed ? { speed: p.speed } : {}), status: p.status || null,
      queuedAt: p.queuedAt || null, finishedAt: p.finishedAt || null, reason: p.reason || p.failureReason || p.skipReason || null,
      ...(p.model ? { model: p.model } : {}), ...(p.lane ? { lane: p.lane } : {}), ...(p.family ? { family: p.family } : {}),
      ...(Number.isInteger(p.intakeRev) ? { intakeRev: p.intakeRev } : {}),
    })),
    competitors: rows(research?.competitors).map(peer).filter((p) => p.name),
    regionalBenchmarks: rows(research?.regionalBenchmarks).map(peer).filter((p) => p.name),
    observations: rows(research?.observations).map((o) => ({
      observation: cleanText(o?.observation).slice(0, 240), passId: o?.passId || null, sourceUrl: o?.sourceUrl || null,
    })),
    ...(host ? { host: {
      id: host.id || null, receivedAt: host.receivedAt || null,
      competitors: rows(host.competitors).map((c) => cleanText(c?.name)).filter(Boolean),
      ...(host.model ? { model: host.model } : {}),
      ...(Number.isFinite(host.wallClockMs) ? { wallClockMs: host.wallClockMs } : {}),
    } } : {}),
  };
}

function namedInTurns(names, turns, { afterMs = null } = {}) {
  const hits = [];
  for (const t of turns) {
    if (t.speaker !== 'APP' || !t.text) continue;
    if (afterMs !== null && t.atMs !== null && t.atMs < afterMs) continue;
    const found = names.filter((n) => n.length >= 3 && containsPhrase(t.text, n));
    if (found.length) hits.push({ turn: t.turn, names: [...new Set(found)] });
  }
  return hits;
}

function briefsCiting(names, briefs) {
  const out = [];
  for (const b of briefs) {
    const text = JSON.stringify(b || {});
    const found = names.filter((n) => n.length >= 3 && containsPhrase(text, n));
    if (found.length) out.push({ turn: Number.isInteger(b?.basedOnTurn) ? b.basedOnTurn : null, names: [...new Set(found)] });
  }
  return out;
}

function askedFindingsFor(liveFindings, urls, origin) {
  return liveFindings.filter((f) => Number.isInteger(f?.askedTurn) && (
    (origin && f.origin === origin) || (urls.size && urls.has(normalizeUrlForMatch(f.sourceUrl)))
  ));
}

function chatEvidence({ names, urls, turns, briefs, liveFindings, origin, afterMs }) {
  const evidence = [];
  const named = namedInTurns(names, turns, { afterMs });
  for (const hit of named.slice(0, 3)) {
    evidence.push(`Turn ${hit.turn} named ${hit.names.length} researched ${hit.names.length === 1 ? 'business' : 'businesses'} (${hit.names.slice(0, 5).join(', ')}).`);
  }
  const asked = askedFindingsFor(liveFindings, urls, origin);
  const askedTurns = [...new Set(asked.map((f) => f.askedTurn))].sort((a, b) => a - b);
  if (askedTurns.length) evidence.push(`Chat asked about its findings at turn ${askedTurns.join(', ')}.`);
  const cited = briefsCiting(names, briefs);
  if (cited.length) {
    const turnsCited = [...new Set(cited.map((c) => c.turn).filter((t) => t !== null))];
    evidence.push(`Conductor Direction Notes cite it${turnsCited.length ? ` (notes for turn ${turnsCited.join(', ')})` : ''}.`);
  }
  return { evidence, named, askedTurns, cited };
}

function passRun(pass, lrPass, turns, store) {
  const merged = { ...(lrPass || {}), ...Object.fromEntries(Object.entries(pass || {}).filter(([, v]) => v != null)) };
  const reason = cleanText(merged.failureReason || merged.skipReason || merged.reason);
  const items = storeItemsFor(store, (id) => id === merged.id);
  const trigger = inferTriggerTurn(merged, turns);
  const window = passWindowRelativeToTurns(merged, trigger, turns);
  const durationMs = computeDurationMs(merged.queuedAt, merged.finishedAt);
  const hasStore = Boolean(store);
  return {
    id: merged.id || 'not recorded',
    kindLabel: quickPassKindLabel(merged.kind),
    status: cleanText(merged.status).toLowerCase() || null,
    statusLabel: statusLabel(merged.status, reason),
    reason,
    queuedAt: merged.queuedAt || null,
    finishedAt: merged.finishedAt || null,
    whenLabel: `queued ${formatAt(merged.queuedAt)}, finished ${formatAt(merged.finishedAt)}`,
    durationLabel: formatDuration(durationMs),
    modelLabel: modelLabel(merged),
    startedNearTurn: trigger.turn,
    finishedBeforeTurn: window.finishedBeforeTurn,
    chatWindowLabel: window.windowLabel,
    counts: {
      sources: hasStore ? items.urls.size : null,
      findings: hasStore ? items.observations.length : null,
      competitors: hasStore ? items.competitors.length : null,
    },
  };
}

const failedRun = (r) => r.status === 'failed' || r.status === 'skipped';

function sumCounts(runs, key) {
  if (!runs.length || runs.some((r) => !Number.isInteger(r.counts[key]))) return null;
  return runs.reduce((n, r) => n + r.counts[key], 0);
}

function chatVerdict(tierKey, runs, chat, counts) {
  if (runs.length && runs.every(failedRun)) {
    const reasons = [...new Set(runs.map((r) => r.reason).filter(Boolean))];
    const timedOut = runs.some((r) => r.statusLabel === 'timed out');
    return { code: 'failed', verdict: `Failed: ${timedOut ? 'timed out' : runs.map((r) => r.statusLabel)[0]}${reasons.length ? ` (${reasons.join('; ')})` : ''}, added nothing.` };
  }
  const best = [...chat.named].sort((a, b) => b.names.length - a.names.length)[0];
  if (best) {
    return { code: 'helped_chat', verdict: `Helped the chat: turn ${best.turn} listed ${best.names.length} researched ${best.names.length === 1 ? 'business' : 'businesses'}.` };
  }
  if (chat.askedTurns.length) {
    return { code: 'helped_chat', verdict: `Helped the chat: its findings were asked at turn ${chat.askedTurns.join(', ')}.` };
  }
  if (chat.cited.length) {
    return { code: 'helped_chat', verdict: 'Helped the conductor: its Direction Notes cite this research, but no chat turn repeated it.' };
  }
  if (counts.findings === null && counts.competitors === null) {
    return { code: 'could_not_tell', verdict: 'Could not tell: the saved run has no per-pass findings to match against the chat.' };
  }
  const label = tierKey === 'primer' ? 'Primer research' : 'Quick Pass research';
  return { code: 'little', verdict: `Little visible value: ${label} finished but nothing it found appears in the chat.` };
}

function blankTier(def, note) {
  return { ...def, ran: false, notRunLabel: note, runs: [], counts: { sources: null, findings: null, competitors: null }, countLabels: null, evidence: [], value: { code: 'not_run', verdict: note }, reportProbe: null };
}

function finishTier(def, runs, counts, evidence, value, reportProbe) {
  return {
    ...def, ran: true, notRunLabel: null, runs, counts,
    countLabels: { sources: countLabel(counts.sources), findings: countLabel(counts.findings), competitors: countLabel(counts.competitors) },
    evidence, value, reportProbe,
  };
}

function lrView(run) {
  const lr = run?.conversationManagers?.liveResearch || run?.liveResearch || null;
  return isObj(lr) ? lr : {};
}

function primerTier(def, run, store, ctx) {
  const pr = isObj(run?.primerResearch) ? run.primerResearch : null;
  const modules = rows(pr?.modules);
  const storePass = rows(store?.passes).find((p) => tierOfPass(p) === 'primer');
  if (!modules.length && !storePass) return blankTier(def, 'Primer research: did not run.');
  const items = storeItemsFor(store, (id) => id === 'primer');
  const runs = modules.map((m) => ({
    id: m.moduleKey || 'module', kindLabel: m.label || m.moduleKey || 'Primer module',
    status: cleanText(m.status).toLowerCase() || null, statusLabel: statusLabel(m.status, m.reason), reason: cleanText(m.reason),
    queuedAt: m.queuedAt || null, finishedAt: m.finishedAt || null,
    whenLabel: `queued ${formatAt(m.queuedAt)}, finished ${formatAt(m.finishedAt)}`,
    durationLabel: formatDuration(Number.isFinite(m.durationMs) ? m.durationMs : computeDurationMs(m.queuedAt, m.finishedAt)),
    modelLabel: 'not recorded', startedNearTurn: null, finishedBeforeTurn: null, chatWindowLabel: 'Before the chat',
    counts: { sources: rows(m.sources).length, findings: rows(m.findings).length, competitors: null },
  }));
  const counts = {
    sources: modules.length ? sumCounts(runs, 'sources') : (store ? items.urls.size : null),
    findings: modules.length ? sumCounts(runs, 'findings') : (store ? items.observations.length : null),
    competitors: store ? items.competitors.length : null,
  };
  const names = items.competitors.map((c) => c.name);
  const chat = chatEvidence({ names, urls: items.urls, turns: ctx.turns, briefs: ctx.briefs, liveFindings: ctx.liveFindings, origin: 'primer', afterMs: null });
  const value = chatVerdict('primer', runs, chat, counts);
  return finishTier(def, runs, counts, chat.evidence, value, { names, urls: [...items.urls], kind: 'chat' });
}

function quickTier(def, run, store, ctx) {
  const lr = lrView(run);
  const byId = new Map();
  for (const p of rows(lr.passes)) if (p?.id && tierOfPass(p) === 'quick' && p.origin !== 'primer') byId.set(p.id, { lr: p, store: null });
  for (const p of rows(store?.passes)) {
    if (!p?.id || tierOfPass(p) !== 'quick') continue;
    byId.set(p.id, { lr: byId.get(p.id)?.lr || null, store: p });
  }
  if (!byId.size) return blankTier(def, 'Quick Pass: did not run.');
  const runs = [...byId.values()].map((e) => passRun(e.store || e.lr, e.lr, ctx.turns, store));
  runs.sort((a, b) => (parseTimestampMs(a.queuedAt) ?? 0) - (parseTimestampMs(b.queuedAt) ?? 0));
  const ids = new Set(runs.map((r) => r.id));
  const items = storeItemsFor(store, (id) => ids.has(id));
  const counts = {
    sources: store ? items.urls.size : null,
    findings: store ? items.observations.length : null,
    competitors: store ? items.competitors.length : null,
  };
  const firstDone = runs.map((r) => parseTimestampMs(r.finishedAt)).filter((ms) => ms !== null).sort((a, b) => a - b)[0] ?? null;
  const names = items.competitors.map((c) => c.name);
  const chat = chatEvidence({ names, urls: items.urls, turns: ctx.turns, briefs: ctx.briefs, liveFindings: ctx.liveFindings, origin: null, afterMs: firstDone });
  for (const r of runs.filter(failedRun)) chat.evidence.push(`${r.id} ${r.statusLabel}${r.reason ? ` (${r.reason})` : ''}: added nothing.`);
  const value = chatVerdict('quick', runs, chat, counts);
  return finishTier(def, runs, counts, chat.evidence, value, { names, urls: [...items.urls], kind: 'chat' });
}

function reportTier(def, store, ctx, predicate, extraRun) {
  const passes = rows(store?.passes).filter((p) => predicate(p));
  if (!passes.length && !extraRun) return null;
  const runs = passes.map((p) => passRun(p, null, ctx.turns, store));
  if (!runs.length && extraRun) runs.push(extraRun);
  const ids = new Set(passes.map((p) => p.id));
  const items = storeItemsFor(store, (id) => ids.has(id));
  const counts = { sources: items.urls.size, findings: items.observations.length, competitors: items.competitors.length };
  const names = [...new Set([...items.competitors.map((c) => c.name), ...rows(extraRun?.names)])];
  let value;
  if (runs.every(failedRun)) {
    const reasons = [...new Set(runs.map((r) => r.reason).filter(Boolean))];
    value = { code: 'failed', verdict: `Failed: ${runs[0].statusLabel}${reasons.length ? ` (${reasons.join('; ')})` : ''}, added nothing.` };
  } else {
    value = { code: 'could_not_tell', verdict: 'Could not tell: report text was not checked for this run.' };
  }
  return finishTier(def, runs, counts, [], value, { names, urls: [...items.urls], kind: 'report' });
}

// Fill report value from report text (Admin reads the report PDF; the suite
// reads its local report PDF). Leaves failed / not-run tiers alone.
export function withReportEvidence(tiers, reportText) {
  if (!isObj(tiers) || !Array.isArray(tiers.tiers)) return tiers;
  const text = cleanText(reportText);
  if (!text) return tiers;
  const lowered = text.toLowerCase();
  const allNames = new Map();
  for (const t of tiers.tiers) for (const n of rows(t.reportProbe?.names)) if (containsPhrase(text, n)) allNames.set(n.toLowerCase(), t.key);
  const out = tiers.tiers.map((t) => {
    if (!t.ran || !t.reportProbe) return t;
    const names = rows(t.reportProbe.names).filter((n) => n.length >= 3 && containsPhrase(text, n));
    const urls = rows(t.reportProbe.urls).filter((u) => u && lowered.includes(u.replace(/^https?:\/\//, '').replace(/\/$/, '')));
    const evidence = [...t.evidence];
    if (names.length) evidence.push(`Report names ${names.length} of its competitors (${names.slice(0, 6).join(', ')}).`);
    if (urls.length) evidence.push(`${urls.length} of its sources appear in the report's sources / backup.`);
    if (t.reportProbe.kind !== 'report' || t.value.code === 'failed') return { ...t, evidence };
    let value;
    if (names.length) {
      value = { code: 'helped_report', verdict: `Helped the report: ${names.length} of ${allNames.size} report competitors came from the ${t.key === 'full' ? 'Full Pass' : 'pre-writer research'}.` };
    } else if (urls.length) {
      value = { code: 'helped_report', verdict: `Helped the report: ${urls.length} of its sources appear in the report.` };
    } else {
      value = { code: 'little', verdict: 'Little visible value: finished but nothing it found appears in the report.' };
    }
    return { ...t, evidence, value };
  });
  return { ...tiers, reportChecked: true, tiers: out };
}

// `run` is the Admin presented run (or a run-like projection of the session):
// researchStore (compactResearchStore), primerResearch, conversationManagers
// or liveResearch, dialog.turns, and steering.briefHistory.
export function buildResearchTiers(run) {
  const store = isObj(run?.researchStore) ? run.researchStore : null;
  const lr = lrView(run);
  const ctx = {
    turns: collectNormalizedTurns(run || {}),
    briefs: rows(run?.steering?.briefHistory || run?.conversationManagers?.steering?.briefHistory),
    liveFindings: rows(lr.findings),
  };
  const [pDef, qDef, fDef, hDef] = RESEARCH_TIERS;
  const primer = primerTier(pDef, run, store, ctx);
  const quick = quickTier(qDef, run, store, ctx);
  const full = reportTier(fDef, store, ctx, (p) => tierOfPass(p) === 'full')
    || blankTier(fDef, store ? 'Full Pass: did not run.' : 'Full Pass: did not run (no shared research record saved for this run).');
  const hostMeta = isObj(store?.host) ? store.host : null;
  const hostExtra = hostMeta ? {
    id: `host-${hostMeta.id || 'research'}`, kindLabel: 'Pre-writer (host)', status: 'ready', statusLabel: 'ready', reason: '',
    queuedAt: null, finishedAt: hostMeta.receivedAt, whenLabel: `saved ${formatAt(hostMeta.receivedAt)}`,
    durationLabel: formatDuration(Number.isFinite(hostMeta.wallClockMs) ? hostMeta.wallClockMs : null),
    modelLabel: cleanText(hostMeta.model) || 'not recorded', startedNearTurn: null, finishedBeforeTurn: null,
    chatWindowLabel: 'Writer host', counts: { sources: null, findings: null, competitors: rows(hostMeta.competitors).length },
    names: rows(hostMeta.competitors),
  } : null;
  const host = reportTier(hDef, store, ctx, (p) => tierOfPass(p) === 'host', hostExtra);
  const tiers = [primer, quick, full, ...(host ? [host] : [])];
  return { anyResearch: tiers.some((t) => t.ran), reportChecked: false, tiers };
}

// Plain-text lines for the Dialog PDF "Business research" section.
export function researchTierLines(tiers) {
  if (!isObj(tiers) || !tiers.anyResearch) return [];
  const lines = [];
  for (const t of tiers.tiers) {
    lines.push(`== ${t.title} ==`);
    lines.push(t.purpose);
    if (!t.ran) {
      lines.push(t.notRunLabel);
      continue;
    }
    lines.push(`Counts: ${t.countLabels.sources} sources · ${t.countLabels.findings} findings/observations · ${t.countLabels.competitors} competitors`);
    for (const r of t.runs) {
      const chatBit = t.key === 'quick'
        ? ` · started near turn ${r.startedNearTurn ?? 'not recorded'}, finished before turn ${r.finishedBeforeTurn ?? 'not recorded'}`
        : '';
      lines.push(`- ${r.kindLabel} ${r.id}: ${r.statusLabel}${r.reason ? ` (${r.reason})` : ''} · ${r.whenLabel} · duration ${r.durationLabel} · model ${r.modelLabel}${chatBit} · ${countLabel(r.counts.sources)} sources, ${countLabel(r.counts.findings)} findings, ${countLabel(r.counts.competitors)} competitors`);
    }
    for (const e of t.evidence) lines.push(`Evidence: ${e}`);
    lines.push(`Value: ${t.value.verdict}`);
  }
  return lines;
}
