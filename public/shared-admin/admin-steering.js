// Browser-safe HTML renderer for Strong Conductor Direction Notes in the Admin
// Conversation Manager view (#290, #423). Shows actual conductor model(s), job
// latency and failures, and per-turn Direction Notes (focusNow, goalLedger,
// factsReady, whereToHeadNext, researchRequests, conversationDecision).
// Historical runs that still carry legacy directives continue to render safely.

import { formatTimingMs } from '../../lib/turn-timing.js';

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}[c]));

export function isConductorOnForRun(run) {
  if (!run || typeof run !== 'object') return false;
  if (run.experiments?.e2eModel?.conductor === 'strong-async') return true;
  if (run.e2eModel?.conductor === 'strong-async') return true;
  if (run.steering && typeof run.steering === 'object') return true;
  if (run.conversationManagers?.steering && typeof run.conversationManagers.steering === 'object') return true;
  return false;
}

export function resolveSteeringForRun(run) {
  if (!isConductorOnForRun(run)) return null;
  return run.conversationManagers?.steering || run.steering || {
    version: 2,
    enabled: true,
    mode: 'strong-async',
    conductorBrief: null,
    actualModel: null,
    modelsUsed: [],
    briefCount: 0,
    perTurn: [],
    jobs: [],
  };
}

function briefTurnHtml(row) {
  const brief = row?.conductorBrief;
  if (!brief || typeof brief !== 'object') return '';
  const ledger = row.goalLedger || brief.goalLedger || {};
  const decision = row.conversationDecision || brief.conversationDecision || {};
  const focus = brief.focusNow || null;
  const facts = Array.isArray(brief.factsReady) ? brief.factsReady : [];
  const reqs = Array.isArray(brief.researchRequests) ? brief.researchRequests : [];
  const model = row.model || brief.model || '';
  const ledgerItems = Object.entries(ledger).map(([gid, entry]) => {
    const status = entry?.status || 'open';
    const note = entry?.note || entry?.why || entry?.whatWeTried || '';
    return `<li data-goal-id="${esc(gid)}" data-goal-status="${esc(status)}"><span class="admin-badge" data-state="${esc(status)}">${esc(status)}</span> <code>${esc(gid)}</code>${note ? ` <span class="admin-meta">— ${esc(note)}</span>` : ''}</li>`;
  }).join('');
  const focusText = focus
    ? `${focus.goalId ? `<code>${esc(focus.goalId)}</code> ` : ''}${esc(focus.guidance || focus.topic || '')}`
    : '';
  const decisionState = decision.state || 'continue';
  const decisionLine = `<div class="admin-meta" data-conversation-decision="${esc(decisionState)}">Decision: <span class="admin-badge" data-state="${esc(decisionState)}">${esc(decisionState)}</span>${decision.doneBestWeCould ? ' · done best we could' : ''}${decision.reason ? ` — ${esc(decision.reason)}` : ''}</div>`;
  return `<div class="admin-steering-turn-group" data-steering-turn="${esc(row.turn)}" data-conductor-brief-turn="1">
    <strong>Turn ${esc(row.turn)}</strong>${model ? ` <span class="admin-meta" data-turn-conductor-model="${esc(model)}">· ${esc(model)}</span>` : ''}
    ${decisionLine}
    ${focusText ? `<div class="admin-meta"><strong>Focus:</strong> ${focusText}</div>` : ''}
    ${facts.length ? `<div class="admin-meta"><strong>Facts ready:</strong> ${esc(facts.join(' · '))}</div>` : ''}
    ${brief.whereToHeadNext ? `<div class="admin-meta"><strong>Next:</strong> ${esc(brief.whereToHeadNext)}</div>` : ''}
    ${reqs.length ? `<div class="admin-meta"><strong>Research requests:</strong> ${esc(reqs.map((r) => r.focus).filter(Boolean).join('; '))}</div>` : ''}
    ${ledgerItems ? `<ul class="admin-manager-list" data-goal-ledger="1">${ledgerItems}</ul>` : ''}
  </div>`;
}

function legacyDirectiveRowHtml(d) {
  const status = d?.status || 'pending';
  const target = d?.goalId || d?.findingId || d?.fields?.goalId || d?.fields?.findingId || '';
  const note = d?.note || d?.fields?.note || '';
  return `<li class="admin-steering-directive" data-directive-id="${esc(d?.id || '')}" data-directive-status="${esc(status)}"><span class="admin-badge" data-state="${esc(status)}">${esc(status)}</span> <strong>${esc(d?.type || 'note')}</strong>${target ? ` <code>${esc(target)}</code>` : ''}${note ? `<span class="admin-meta"> — ${esc(note)}</span>` : ''}</li>`;
}

export function steeringSectionHtml(steering) {
  if (!steering || typeof steering !== 'object') return '';
  const jobs = Array.isArray(steering.jobs) ? steering.jobs : [];
  const perTurn = Array.isArray(steering.perTurn) ? steering.perTurn : [];
  const legacyDirectives = Array.isArray(steering.directives) ? steering.directives : [];
  const hasBriefs = Boolean(steering.conductorBrief || perTurn.some((row) => row?.conductorBrief));
  const isLegacy = !hasBriefs && legacyDirectives.length > 0;

  const jobsHtml = jobs.length
    ? `<div class="admin-steering-jobs" data-steering-jobs="1"><h5>Conductor jobs (${jobs.length})</h5><ul class="admin-manager-list">${jobs.map((j) => {
        const meta = [
          j?.basedOnTurn != null ? `after T${j.basedOnTurn}` : null,
          j?.queueMs != null ? `queue ${formatTimingMs(j.queueMs)}` : null,
          j?.modelMs != null ? `model ${formatTimingMs(j.modelMs)}` : null,
          j?.model || null,
          j?.failureReason ? `err: ${j.failureReason}` : null,
        ].filter(Boolean).join(' · ');
        return `<li data-conductor-job="${esc(j?.jobId || '')}" data-job-status="${esc(j?.status || 'queued')}"><span class="admin-badge" data-state="${esc(j?.status || 'queued')}">${esc(j?.status || 'queued')}</span> <strong>${esc(j?.jobId || '')}</strong>${meta ? ` <span class="admin-meta">${esc(meta)}</span>` : ''}</li>`;
      }).join('')}</ul></div>`
    : '<p class="admin-manager-empty">No conductor jobs recorded yet.</p>';

  if (isLegacy) {
    const c = steering.counts || steering;
    const countsHtml = `<p class="admin-meta" data-steering-counts="1" data-issued="${esc(c.issued || 0)}" data-applied="${esc(c.applied || 0)}" data-followed="${esc(c.followed || 0)}">Legacy directives — Issued: ${esc(c.issued || 0)} · Applied: ${esc(c.applied || 0)} · Followed: ${esc(c.followed || 0)}</p>`;
    const listHtml = `<ul class="admin-manager-list">${legacyDirectives.map(legacyDirectiveRowHtml).join('')}</ul>`;
    return `<div class="admin-manager-steering" data-conductor-steering="1"><h4>Strong conductor (legacy record)</h4>${countsHtml}${jobsHtml}${listHtml}</div>`;
  }

  const briefRows = perTurn.filter((row) => row?.conductorBrief);
  const briefCount = Number.isInteger(steering.briefCount) ? steering.briefCount : briefRows.length;
  const modelsUsed = Array.isArray(steering.modelsUsed) && steering.modelsUsed.length
    ? steering.modelsUsed
    : [...new Set(jobs.filter((j) => j?.status === 'done' && j.model).map((j) => j.model))];
  const actualModel = steering.actualModel || modelsUsed.at(-1) || '';
  const decisionState = steering.conductorBrief?.conversationDecision?.state || 'continue';

  const cost = steering.conductorCost && typeof steering.conductorCost === 'object' ? steering.conductorCost : null;
  const costCalls = Number.isFinite(cost?.calls) ? cost.calls : 0;
  const costTokens = Number.isFinite(cost?.totalTokens) ? cost.totalTokens : ((cost?.promptTokens || 0) + (cost?.completionTokens || 0));
  const costUsd = Number.isFinite(cost?.costUsd) ? cost.costUsd : 0;
  const costLabel = costUsd < 0.01 ? `$${costUsd.toFixed(4)}` : `$${costUsd.toFixed(4)}`;
  const costHtml = `<p class="admin-meta" data-conductor-cost="1" data-conductor-calls="${esc(costCalls)}" data-conductor-tokens="${esc(costTokens)}" data-conductor-cost-usd="${esc(costUsd)}">Conductor cost: ${esc(costCalls)} call${costCalls === 1 ? '' : 's'} · ${esc(costTokens)} tokens · ${esc(costLabel)}</p>`;
  const summaryHtml = `<p class="admin-meta" data-conductor-summary="1" data-brief-count="${esc(briefCount)}" data-actual-model="${esc(actualModel)}" data-decision-state="${esc(decisionState)}">Direction Notes: ${esc(briefCount)} · Model: ${esc(actualModel || 'none yet')} · Decision: ${esc(decisionState)}</p>`;
  const turnsHtml = briefRows.length
    ? `<div class="admin-steering-turns" data-steering-per-turn="1"><h5>Direction Notes by turn</h5>${briefRows.map(briefTurnHtml).join('')}</div>`
    : '<p class="admin-manager-empty">No Direction Notes saved yet.</p>';

  return `<div class="admin-manager-steering" data-conductor-steering="1">
    <h4>Strong conductor Direction Notes (internal)</h4>
    ${summaryHtml}
    ${costHtml}
    ${jobsHtml}
    ${turnsHtml}
  </div>`;
}
