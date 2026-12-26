// Deterministic per-run live research analysis builder for AI Scan Admin (#282).
// Pure module shared between server and browser — zero model calls, zero side effects.

import {
  cleanText,
  collectNormalizedTurns,
  computeDurationMs,
  formatDuration,
  formatDurationWithMinutes,
  inferTriggerTurn,
  normalizeUrlForMatch,
  parseTimestampMs,
  passWindowRelativeToTurns,
} from './live-research-analysis-text.js';
import {
  analyzeReportImpact,
  classifyFindingAnswer,
  detectBrokenPromises,
  extractCompetitorCandidates,
} from './live-research-analysis-signals.js';
import { resolveOwnerWaitMs } from './turn-timing.js';
import { presentedCompetitorOffer } from './run-analysis-competitors.js';

export const RESEARCH_VERDICTS = Object.freeze({
  helped: 'Helped',
  mixed: 'Mixed',
  did_not_help: 'Did not help',
  failed: 'Failed',
  not_run: 'Not run',
});

function formatPassModel(pass) {
  const model = cleanText(pass?.model);
  const family = cleanText(pass?.family);
  const backend = cleanText(pass?.backend);
  const parts = [];
  if (model) parts.push(model);
  if (family && !model.toLowerCase().includes(family.toLowerCase())) parts.push(family);
  if (backend && !parts.some((p) => p.toLowerCase() === backend.toLowerCase())) parts.push(backend);
  return parts.length ? parts.join(' · ') : 'not recorded';
}

function extractLiveResearchData(run) {
  const explicitlyOff = run?.liveResearchArm === 'live_off' || run?.experiments?.liveResearch === false;
  if (explicitlyOff) return { explicitlyOff: true, hasData: false, lr: null };
  const fromManagers = run?.conversationManagers?.liveResearch;
  const fromState = run?.liveResearch;
  const fromMeter = run?.liveResearchMeter;
  const base = (fromManagers && typeof fromManagers === 'object')
    ? fromManagers
    : (fromState && typeof fromState === 'object' ? fromState : null);
  if (!base && (!fromMeter || typeof fromMeter !== 'object')) {
    return { explicitlyOff: false, hasData: false, lr: null };
  }
  const passes = Array.isArray(base?.passes) ? base.passes : (Array.isArray(fromMeter?.passes) ? fromMeter.passes : []);
  const sources = Array.isArray(base?.sources) ? base.sources : [];
  const findings = Array.isArray(base?.findings) ? base.findings : [];
  const discovered = Array.isArray(base?.discovered)
    ? base.discovered
    : (Array.isArray(fromState?.discovered) ? fromState.discovered : []);
  const wakesUsed = Number.isInteger(base?.wakesUsed)
    ? base.wakesUsed
    : (Number.isInteger(fromMeter?.wakesUsed) ? fromMeter.wakesUsed : passes.length);
  const maxWakes = Number.isInteger(base?.maxWakes)
    ? base.maxWakes
    : (Number.isInteger(fromMeter?.maxWakes) ? fromMeter.maxWakes : 5);
  return {
    explicitlyOff: false,
    hasData: passes.length > 0 || sources.length > 0 || findings.length > 0,
    lr: { passes, sources, findings, discovered, wakesUsed, maxWakes },
  };
}

function attributeSourcesToPasses(passes, sources) {
  if (!passes.length || !sources.length) return { attributable: false, byPassIndex: passes.map(() => []) };
  const passIds = new Set(passes.map((p) => p?.id).filter(Boolean));
  if (sources.every((s) => s?.passId && passIds.has(s.passId))) {
    return { attributable: true, byPassIndex: passes.map((p) => sources.filter((s) => s.passId === p.id)) };
  }
  if (passes.length === 1) return { attributable: true, byPassIndex: [sources] };
  const windows = passes.map((p) => ({ start: parseTimestampMs(p?.queuedAt), end: parseTimestampMs(p?.finishedAt) }));
  if (!windows.every((w) => w.start !== null && w.end !== null) || !sources.every((s) => parseTimestampMs(s?.fetchedAt) !== null)) {
    return { attributable: false, byPassIndex: passes.map(() => []) };
  }
  const byPassIndex = passes.map(() => []);
  let assigned = 0;
  for (const s of sources) {
    const t = parseTimestampMs(s.fetchedAt);
    const idx = windows.findIndex((w) => t >= w.start - 2000 && t <= w.end + 5000);
    if (idx >= 0) {
      byPassIndex[idx].push(s);
      assigned += 1;
    }
  }
  return { attributable: assigned === sources.length, byPassIndex };
}

function attributeFindingsToPasses(passes, findings, sourceAttr) {
  if (!passes.length || !findings.length) return { attributable: false, byPassIndex: passes.map(() => []) };
  const passIds = new Set(passes.map((p) => p?.id).filter(Boolean));
  if (findings.every((f) => f?.passId && passIds.has(f.passId))) {
    return { attributable: true, byPassIndex: passes.map((p) => findings.filter((f) => f.passId === p.id)) };
  }
  if (passes.length === 1) return { attributable: true, byPassIndex: [findings] };
  if (!sourceAttr.attributable) return { attributable: false, byPassIndex: passes.map(() => []) };
  const idMap = new Map();
  const urlMap = new Map();
  sourceAttr.byPassIndex.forEach((list, idx) => {
    for (const s of list) {
      if (s?.id && !idMap.has(s.id)) idMap.set(s.id, idx);
      const uk = normalizeUrlForMatch(s?.url);
      if (uk && !urlMap.has(uk)) urlMap.set(uk, idx);
    }
  });
  const byPassIndex = passes.map(() => []);
  let assigned = 0;
  for (const f of findings) {
    let idx = f?.sourceId && idMap.has(f.sourceId) ? idMap.get(f.sourceId) : -1;
    if (idx < 0 && f?.sourceUrl) {
      const uk = normalizeUrlForMatch(f.sourceUrl);
      if (uk && urlMap.has(uk)) idx = urlMap.get(uk);
    }
    if (idx >= 0) {
      byPassIndex[idx].push(f);
      assigned += 1;
    }
  }
  return { attributable: assigned === findings.length, byPassIndex };
}

function isFindingAsked(f) {
  if (!f || typeof f !== 'object') return false;
  if (f.askedTurn != null || f.ownerResponseTurn != null) return true;
  const st = cleanText(f.status).toLowerCase();
  return st === 'asked' || st === 'answered';
}

function buildChatImpact(findings, turns) {
  const turnByNum = new Map(turns.map((t) => [t.turn, t]));
  const askedRows = [];
  const unusedFindings = [];
  for (const f of findings) {
    if (!f || typeof f !== 'object') continue;
    if (!isFindingAsked(f)) {
      unusedFindings.push({
        id: f.id || 'unknown',
        status: cleanText(f.status) || 'new',
        goalId: f.goalId || null,
        bucket: f.bucket || null,
        observation: cleanText(f.observation),
        ownerQuestion: cleanText(f.ownerQuestion),
        sourceTitle: cleanText(f.sourceTitle),
      });
      continue;
    }
    const askedTurn = Number.isInteger(f.askedTurn) ? f.askedTurn : null;
    const ownerResponseTurn = Number.isInteger(f.ownerResponseTurn) ? f.ownerResponseTurn : null;
    const questionAsked = cleanText(f.questionAsked)
      || (askedTurn != null ? (turnByNum.get(askedTurn)?.text || '') : '')
      || cleanText(f.ownerQuestion);
    const ownerAnswer = cleanText(f.ownerAnswer)
      || (ownerResponseTurn != null ? (turnByNum.get(ownerResponseTurn)?.text || '') : '');
    const cls = classifyFindingAnswer(ownerAnswer, { hasResponseTurn: ownerResponseTurn != null });
    askedRows.push({
      id: f.id || null,
      status: cleanText(f.status) || (ownerAnswer ? 'answered' : 'asked'),
      goalId: f.goalId || null,
      bucket: f.bucket || null,
      salience: typeof f.salience === 'number' ? f.salience : null,
      observation: cleanText(f.observation),
      ownerQuestion: cleanText(f.ownerQuestion),
      askedTurn,
      questionAsked,
      ownerResponseTurn,
      ownerAnswer,
      sourceId: f.sourceId || null,
      sourceTitle: cleanText(f.sourceTitle),
      sourceUrl: f.sourceUrl || null,
      signal: cls.signal,
      signalLabel: cls.label,
      unclear: cls.unclear,
      cue: cls.cue,
    });
  }
  askedRows.sort((a, b) => (a.askedTurn ?? 9999) - (b.askedTurn ?? 9999));
  return {
    rows: askedRows,
    counts: {
      totalFindings: findings.length,
      asked: askedRows.length,
      confirmed: askedRows.filter((r) => r.signal === 'confirmed').length,
      corrected: askedRows.filter((r) => r.signal === 'corrected').length,
      unanswered: askedRows.filter((r) => r.signal === 'unanswered').length,
      unclear: askedRows.filter((r) => r.signal === 'unclear').length,
      unused: unusedFindings.length,
    },
    unusedFindings,
  };
}

function buildPassRows(passes, sources, findings, askedRows, turns) {
  const turnByNum = new Map(turns.map((t) => [t.turn, t]));
  const srcAttr = attributeSourcesToPasses(passes, sources);
  const findAttr = attributeFindingsToPasses(passes, findings, srcAttr);
  let totalDurationMs = 0;
  let timedCount = 0;

  const rows = passes.map((pass, idx) => {
    const status = cleanText(pass?.status) || 'queued';
    const isFailedOrSkipped = status === 'failed' || status === 'skipped';
    const durationMs = computeDurationMs(pass?.queuedAt, pass?.finishedAt);
    if (durationMs !== null) {
      totalDurationMs += durationMs;
      timedCount += 1;
    }
    const trigger = inferTriggerTurn(pass, turns);
    const windowInfo = passWindowRelativeToTurns(pass, trigger, turns);
    const finishedMs = parseTimestampMs(pass?.finishedAt);

    const sourceCount = srcAttr.attributable ? srcAttr.byPassIndex[idx].length : (isFailedOrSkipped ? 0 : null);
    const sourceCountLabel = sourceCount !== null ? String(sourceCount) : `${sources.length} total`;
    const findingsCount = findAttr.attributable ? findAttr.byPassIndex[idx].length : (isFailedOrSkipped ? 0 : null);
    const findingsCountLabel = findingsCount !== null ? String(findingsCount) : `${findings.length} total`;

    let shapedChat = false;
    let shapedChatLabel = 'No';
    let questionsAfterPass = 0;
    if (isFailedOrSkipped) {
      shapedChatLabel = 'No';
    } else if (pass?.afterReadback) {
      shapedChatLabel = 'No (after readback)';
    } else if (askedRows.length > 0) {
      if (finishedMs !== null) {
        const timedAsked = askedRows.some((r) => r.askedTurn != null && turnByNum.get(r.askedTurn)?.atMs != null);
        if (timedAsked) {
          questionsAfterPass = askedRows.filter((r) => r.askedTurn != null && (turnByNum.get(r.askedTurn)?.atMs ?? -1) >= finishedMs).length;
          shapedChat = questionsAfterPass > 0;
          shapedChatLabel = shapedChat ? `Yes (${questionsAfterPass} ${questionsAfterPass === 1 ? 'question' : 'questions'})` : 'No';
        } else {
          shapedChat = true;
          shapedChatLabel = 'Yes (turn timing not recorded)';
        }
      } else {
        shapedChat = true;
        shapedChatLabel = 'Yes (pass timing not recorded)';
      }
    }

    return {
      passNumber: idx + 1,
      id: pass?.id || `pass-${idx + 1}`,
      kind: cleanText(pass?.kind) || 'pass',
      status,
      triggerTurn: trigger.turn,
      triggerInferred: trigger.inferred,
      triggerLabel: trigger.label,
      queuedAt: pass?.queuedAt || null,
      finishedAt: pass?.finishedAt || null,
      durationMs,
      durationLabel: formatDuration(durationMs),
      modelLabel: formatPassModel(pass),
      reason: cleanText(pass?.failureReason || pass?.skipReason || pass?.reason) || '',
      sourceCount,
      sourceCountLabel,
      findingsCount,
      findingsCountLabel,
      shapedChat,
      shapedChatLabel,
      questionsAfterPass,
      afterReadback: Boolean(pass?.afterReadback),
      callCounts: pass?.callCounts && typeof pass.callCounts === 'object' ? pass.callCounts : null,
      window: windowInfo,
    };
  });

  const totalDurationLabel = timedCount === 0
    ? 'timing not recorded'
    : (timedCount < passes.length
      ? `${formatDurationWithMinutes(totalDurationMs)} (${timedCount} of ${passes.length} passes timed)`
      : formatDurationWithMinutes(totalDurationMs));

  return { rows, totalDurationMs: timedCount > 0 ? totalDurationMs : null, totalDurationLabel, timedCount };
}

function buildLatencyUx(passResult, turns, records = []) {
  const timedTurns = turns.filter((t) => t.atMs !== null);
  let chatSpanLabel = 'Chat timestamps not recorded';
  if (timedTurns.length >= 2) {
    chatSpanLabel = `Turn ${timedTurns[0].turn} to Turn ${timedTurns.at(-1).turn} (${formatDurationWithMinutes(timedTurns.at(-1).atMs - timedTurns[0].atMs)})`;
  } else if (timedTurns.length === 1) {
    chatSpanLabel = `Turn ${timedTurns[0].turn} recorded`;
  }

  const recordByTurn = new Map((Array.isArray(records) ? records : []).filter((r) => r?.appTurn != null).map((r) => [Number(r.appTurn), r]));
  const appWaits = [];
  let lastOwner = null;
  for (const t of turns) {
    if (t.speaker === 'OWNER') { lastOwner = t; continue; }
    if (t.speaker !== 'APP' || t.tag === 'welcome' || t.tag === 'welcome_template') continue;
    const wait = resolveOwnerWaitMs(t, { prevOwnerTurn: lastOwner, record: recordByTurn.get(Number(t.turn)) || null });
    const ms = wait.ms ?? (Number.isFinite(Number(t.turnTiming?.totalMs)) ? Number(t.turnTiming.totalMs) : null);
    const startAt = lastOwner?.atMs ?? (t.atMs !== null && ms !== null ? t.atMs - ms : t.atMs);
    const endAt = startAt !== null && ms !== null ? Math.max(t.atMs ?? 0, startAt + ms) : t.atMs;
    if (ms !== null && startAt !== null && endAt !== null) appWaits.push({ turn: t.turn, replyMs: ms, startAt, endAt });
    lastOwner = null;
  }

  const slowOverlap = [];
  for (const p of passResult.rows) {
    if (p.durationMs == null || p.durationMs < 5000) continue;
    const startMs = parseTimestampMs(p.queuedAt);
    const endMs = parseTimestampMs(p.finishedAt);
    if (startMs === null || endMs === null) continue;
    for (const w of appWaits) {
      if (w.endAt < startMs || w.startAt > endMs + 5000) continue;
      if (w.replyMs >= p.durationMs * 0.85) slowOverlap.push({ turn: w.turn, replyMs: w.replyMs, passNumber: p.passNumber });
    }
  }

  const executionNote = slowOverlap.length
    ? `Saved timing shows APP Turn ${slowOverlap[0].turn} took ${formatDuration(slowOverlap[0].replyMs)} during Pass ${slowOverlap[0].passNumber}, which overlaps the research pass duration; check whether the reply waited on background work.`
    : 'Live research runs in the background — enqueued after the owner turn is saved and not awaited by the chat reply.';

  const passWindows = passResult.rows.map((p) => {
    let timingOutcome;
    if (p.status === 'failed' || p.status === 'skipped') {
      timingOutcome = p.reason ? `Did not produce results (${p.status}: ${p.reason}).` : `Did not produce results (${p.status}).`;
    } else if (p.afterReadback) {
      timingOutcome = 'Finished after readback — too late to shape chat questions.';
    } else if (p.shapedChat) {
      timingOutcome = `Finished in time to shape ${p.questionsAfterPass || 'later'} chat ${p.questionsAfterPass === 1 ? 'question' : 'questions'}.`;
    } else if (p.window.finishedBeforeChatEnd === false) {
      timingOutcome = 'Finished after the last recorded chat turn — too late to shape chat.';
    } else if (p.durationMs === null) {
      timingOutcome = 'Pass duration not recorded.';
    } else {
      timingOutcome = 'Finished during chat, but no findings from after this pass were asked.';
    }
    return {
      passNumber: p.passNumber,
      id: p.id,
      kind: p.kind,
      status: p.status,
      durationLabel: p.durationLabel,
      windowLabel: p.window.windowLabel,
      timingOutcome,
    };
  });

  return {
    backgroundExecution: slowOverlap.length === 0,
    executionNote,
    totalDurationMs: passResult.totalDurationMs,
    totalDurationLabel: passResult.totalDurationLabel,
    chatSpanLabel,
    passWindows,
  };
}

function computeVerdict({ explicitlyOff, hasData, passResult, chatImpact, brokenPromises, reportImpact, offer = null }) {
  if (explicitlyOff) return { code: 'not_run', label: RESEARCH_VERDICTS.not_run, reason: 'Live research was turned off for this run.' };
  const passes = passResult.rows;
  if (!hasData || passes.length === 0) {
    return { code: 'not_run', label: RESEARCH_VERDICTS.not_run, reason: 'No live research passes or findings were recorded for this run.' };
  }
  if (passes.every((p) => p.status === 'failed' || p.status === 'skipped') && chatImpact.counts.totalFindings === 0) {
    const reasons = [...new Set(passes.map((p) => p.reason).filter(Boolean))];
    const timingBit = passResult.totalDurationMs !== null ? ` in ${passResult.totalDurationLabel}` : '';
    const reasonBit = reasons.length ? ` (${reasons.join('; ')})` : '';
    const verb = passes.every((p) => p.status === 'skipped') ? 'were skipped' : 'failed';
    return {
      code: 'failed',
      label: RESEARCH_VERDICTS.failed,
      reason: `All ${passes.length} research ${passes.length === 1 ? 'pass' : 'passes'} ${verb}${timingBit}${reasonBit}, returning ${reportImpact.totalLiveSources} sources and 0 findings.`,
    };
  }

  const { totalFindings, asked, confirmed, corrected, unclear } = chatImpact.counts;
  const answeredCount = confirmed + corrected + unclear;
  const reportUsed = reportImpact.matchedCount > 0 || reportImpact.matchedFactsInPdf.length > 0;
  const unfulfilled = brokenPromises.unfulfilledCount;
  const durList = passes.map((p) => p.durationLabel).filter((d) => d !== 'timing not recorded');
  const durPhrase = durList.length ? ` after ${durList.join(' and ')}` : '';
  const allThin = passes.every((p) => p.status === 'thin');
  const allReady = passes.every((p) => p.status === 'ready');
  const passSummary = allThin && passes.length === 2
    ? `Both research passes came back thin${durPhrase}.`
    : (allThin
      ? `${passes.length === 1 ? 'The research pass' : `All ${passes.length} research passes`} came back thin${durPhrase}.`
      : (allReady
        ? `${passes.length} research ${passes.length === 1 ? 'pass' : 'passes'} finished ready${durPhrase}.`
        : `${passes.length} research ${passes.length === 1 ? 'pass' : 'passes'} ran${durPhrase}.`));

  const nothingReached = asked === 0 && !reportUsed;
  const mostCorrected = answeredCount > 0 && corrected > confirmed && (corrected / answeredCount) > 0.5;
  if (nothingReached && offer?.names?.length) return { code: 'mixed', label: RESEARCH_VERDICTS.mixed, reason: `${passSummary} The turn ${offer.turn} reply presented researched competitors (${offer.names.slice(0, 3).join(', ')}) for the owner to confirm, but none of the ${totalFindings} findings became chat questions.` };
  if (nothingReached || mostCorrected) {
    const detail = nothingReached
      ? `None of the ${totalFindings} findings became chat questions and no live research sources reached the report.`
      : `${corrected} of ${answeredCount} answered research questions were corrected or not applicable for the owner${unfulfilled > 0 ? `, and ${unfulfilled} research ${unfulfilled === 1 ? 'promise was' : 'promises were'} never delivered` : ''}.`;
    return { code: 'did_not_help', label: RESEARCH_VERDICTS.did_not_help, reason: `${passSummary} ${detail}` };
  }

  const mostlyConfirmed = asked > 0 && answeredCount > 0 && confirmed > corrected && (confirmed / answeredCount) >= 0.5;
  if (mostlyConfirmed && (confirmed > 0 || reportUsed) && unfulfilled === 0) {
    const reportClause = reportImpact.matchedCount > 0
      ? `, and ${reportImpact.matchedCount} live ${reportImpact.matchedCount === 1 ? 'source' : 'sources'} appeared in the report`
      : (reportImpact.matchedFactsInPdf.length > 0
        ? `, and ${reportImpact.matchedFactsInPdf.length} research ${reportImpact.matchedFactsInPdf.length === 1 ? 'fact' : 'facts'} appeared in the report PDF`
        : '');
    return {
      code: 'helped',
      label: RESEARCH_VERDICTS.helped,
      reason: `${passSummary} ${asked} of ${totalFindings} findings became chat questions (${confirmed} confirmed, ${corrected} corrected)${reportClause}, with no broken promises.`,
    };
  }

  const clauses = [];
  if (asked > 0) {
    const missBit = corrected > 0
      ? ` (${confirmed} confirmed, ${corrected} corrected or not applicable${unclear > 0 ? `, ${unclear} unclear` : ''})`
      : (unclear > 0 ? ` (${confirmed} confirmed, ${unclear} unclear)` : ` (${confirmed} confirmed)`);
    clauses.push(`${asked} of ${totalFindings} findings became questions${missBit}`);
  } else {
    clauses.push(`none of the ${totalFindings} findings became chat questions`);
  }
  if (reportImpact.matchedCount > 0) {
    clauses.push(`${reportImpact.matchedCount} live ${reportImpact.matchedCount === 1 ? 'source' : 'sources'} appeared in the report`);
  } else if (reportImpact.matchedFactsInPdf.length > 0) {
    clauses.push(`${reportImpact.matchedFactsInPdf.length} research ${reportImpact.matchedFactsInPdf.length === 1 ? 'fact' : 'facts'} appeared in the report PDF`);
  }
  if (unfulfilled > 0) {
    clauses.push(unfulfilled === 1
      ? 'the promised local competitor names never came back in chat'
      : `${unfulfilled} research promises were never delivered in chat`);
  }
  const summaryLine = clauses.length > 1
    ? `${clauses.slice(0, -1).join(', ')}, and ${clauses.at(-1)}`
    : (clauses[0] || '');
  return { code: 'mixed', label: RESEARCH_VERDICTS.mixed, reason: `${passSummary} ${summaryLine}.` };
}

export function buildLiveResearchAnalysis(run, { reportPdf = null } = {}) {
  const safeRun = run && typeof run === 'object' ? run : {};
  const { explicitlyOff, hasData, lr } = extractLiveResearchData(safeRun);
  const turns = collectNormalizedTurns(safeRun);

  if (!hasData || !lr) {
    const emptyPasses = { rows: [], totalDurationMs: null, totalDurationLabel: 'timing not recorded', timedCount: 0 };
    const emptyChat = {
      rows: [],
      counts: { totalFindings: 0, asked: 0, confirmed: 0, corrected: 0, unanswered: 0, unclear: 0, unused: 0 },
      unusedFindings: [],
    };
    const emptyPromises = { count: 0, unfulfilledCount: 0, items: [] };
    const emptyReport = analyzeReportImpact(safeRun, { sources: [] }, [], reportPdf);
    const verdict = computeVerdict({
      explicitlyOff,
      hasData: false,
      passResult: emptyPasses,
      chatImpact: emptyChat,
      brokenPromises: emptyPromises,
      reportImpact: emptyReport,
    });
    return {
      runId: safeRun.id || null,
      liveResearchEnabled: false,
      wakesUsed: 0,
      maxWakes: 5,
      verdict,
      passes: emptyPasses,
      chatImpact: emptyChat,
      brokenPromises: emptyPromises,
      reportImpact: emptyReport,
      latencyUx: buildLatencyUx(emptyPasses, turns, safeRun.turnRecords),
    };
  }

  const chatImpact = buildChatImpact(lr.findings, turns);
  const passResult = buildPassRows(lr.passes, lr.sources, lr.findings, chatImpact.rows, turns);
  const competitorCandidates = extractCompetitorCandidates(safeRun, lr);
  const brokenPromises = detectBrokenPromises(turns, competitorCandidates);
  const reportImpact = analyzeReportImpact(safeRun, lr, competitorCandidates, reportPdf);
  const latencyUx = buildLatencyUx(passResult, turns, safeRun.turnRecords);
  // A reply presenting researched competitors is research used in chat (#477).
  const verdict = computeVerdict({ explicitlyOff, hasData, passResult, chatImpact, brokenPromises, reportImpact, offer: presentedCompetitorOffer(safeRun, turns.filter((t) => t.speaker === 'APP' && t.text)) });

  return {
    runId: safeRun.id || null,
    liveResearchEnabled: true,
    wakesUsed: lr.wakesUsed,
    maxWakes: lr.maxWakes,
    verdict,
    passes: passResult,
    chatImpact,
    brokenPromises,
    reportImpact,
    latencyUx,
  };
}
