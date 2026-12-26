// Admin-only read-only renderer for per-turn App Conversation Manager decisions
// (why each question was asked, slots considered answered vs missing/deferred,
// and Primer seeding status). Never imported by customer-facing views.

const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));

const SLOT_LABELS = Object.freeze({
  business_name: 'Business name',
  what_it_sells: 'What you sell',
  location: 'Location',
  who_it_serves: 'Who you serve',
  named_pain: 'Main pain',
  named_pain_followup: 'Main pain detail',
  time_drain: 'Weekly time drain',
  drain_cost: 'Drain cost',
  tools_team: 'Tools & team',
  data_sensitivity: 'Private data',
  website: 'Website',
  competitors: 'Competitors',
  criteria: 'Buying criteria',
  lead_path: 'Lead path',
  customer_sources: 'Customer sources',
  customer_worry: 'Customer worry',
  still_handles: 'Still handles',
  hours_lost: 'Hours lost',
  hours_back: 'Time to get back',
  never_suggest: 'Never suggest',
  email: 'Email',
  empty_hours: 'Slow windows',
  review_owner: 'Review replies',
  quote_trust: 'Quote concerns',
  repeat_appointment: 'Repeat visit',
  rebook_flow: 'Rebooking',
  customer_comms: 'Customer comms',
});

function slotLabel(key) {
  return SLOT_LABELS[key] || String(key || '').replace(/_/g, ' ');
}

export function resolveTurnQuestionReason(app) {
  if (!app || typeof app !== 'object') return '';
  if (typeof app.questionReason === 'string' && app.questionReason.trim()) {
    return app.questionReason.trim();
  }
  if (app.stage === 'story') return 'Opened Scan with welcome story prompt.';
  if (app.stage === 'readback') {
    return 'All required areas are covered (or owner asked to wrap up); showing summary for confirmation.';
  }
  if (app.status && app.status !== 'gathering') {
    return app.lastDecision || `Scan is in ${app.status} stage.`;
  }
  const f = app.activeFinding && typeof app.activeFinding === 'object' ? app.activeFinding : null;
  if (f) {
    const detail = f.whyItMatters || f.observation || '';
    const goalBit = f.goalId ? ` (${f.goalId})` : '';
    if (f.mode === 'reframe' && (app.activeLabel || app.activeField)) {
      return `Probing live-research finding ${f.id || ''} while covering ${app.activeLabel || slotLabel(app.activeField)}${goalBit}.${detail ? ` ${detail}` : ''}`.trim();
    }
    return `Asking live-research finding ${f.id || ''}${goalBit}.${detail ? ` ${detail}` : ''}`.trim();
  }
  const activeGoal = Array.isArray(app.goals) && app.activeGoalId
    ? app.goals.find((g) => g && g.id === app.activeGoalId)
    : null;
  if (activeGoal && activeGoal.status === 'partial') {
    const attempts = Number.isInteger(activeGoal.attempts) ? activeGoal.attempts : 1;
    const maxAttempts = Number.isInteger(activeGoal.maxAttempts) ? activeGoal.maxAttempts : 3;
    const target = app.activeLabel || (app.activeField ? slotLabel(app.activeField) : app.activeGoalId);
    return `Following up on partial area ${app.activeGoalId} (${target}, attempt ${attempts}/${maxAttempts}): ${activeGoal.adequacyReason || 'More specific detail needed.'}`;
  }
  if (app.activeField || app.activeLabel) {
    const label = app.activeLabel || slotLabel(app.activeField);
    const goalBit = app.activeGoalId ? ` to advance ${app.activeGoalId}` : '';
    const activeKeys = Array.isArray(app.primerContext?.activeKeys) ? app.primerContext.activeKeys.filter(Boolean) : [];
    const primerBit = activeKeys.length ? ` (Primer context: ${activeKeys.join(', ')})` : '';
    return `Asking missing slot ${label}${goalBit}${primerBit}.`;
  }
  return typeof app.lastDecision === 'string' ? app.lastDecision.trim() : '';
}

export function managerDecisionsSectionHtml(app) {
  if (!app || typeof app !== 'object') return '';
  const reason = resolveTurnQuestionReason(app);
  const covered = Array.isArray(app.coveredFields) ? app.coveredFields.filter(Boolean) : [];
  const missing = Array.isArray(app.missingFields) ? app.missingFields.filter(Boolean) : [];
  const deferred = Array.isArray(app.deferredFields) ? app.deferredFields.filter(Boolean) : [];
  const primerAnswered = new Set(Array.isArray(app.primerAnsweredFields) ? app.primerAnsweredFields.filter(Boolean) : []);
  const primerCtx = app.primerContext && typeof app.primerContext === 'object' ? app.primerContext : null;

  if (!reason && !covered.length && !missing.length && !deferred.length && !primerCtx?.attached) {
    return '';
  }

  const reasonBlock = reason
    ? `<h4>Why this question was asked</h4><p class="admin-manager-note" data-manager-question-reason="1">${esc(reason)}</p>`
    : '';

  const primerBlock = primerCtx?.attached
    ? (() => {
        const mappedCount = Array.isArray(primerCtx.mappedKeys) ? primerCtx.mappedKeys.length : 0;
        const activeKeys = Array.isArray(primerCtx.activeKeys) ? primerCtx.activeKeys.filter(Boolean) : [];
        const seededPart = Array.isArray(app.primerAnsweredFields)
          ? `${primerAnswered.size} slot${primerAnswered.size === 1 ? '' : 's'} seeded as answered`
          : '0 seeded (pre-seeding run)';
        const activePart = activeKeys.length ? ` · active context: ${activeKeys.join(', ')}` : '';
        return `<p class="admin-meta" data-manager-primer-context="1"><strong>Primer:</strong> attached (${esc(mappedCount)} keys · ${esc(seededPart)}${esc(activePart)})</p>`;
      })()
    : '';

  const coveredTags = covered.length
    ? `<div class="admin-manager-tags" data-manager-covered-fields="1">${covered
        .map((key) => {
          const fromPrimer = primerAnswered.has(key);
          const src = fromPrimer ? 'primer' : 'chat';
          const badge = fromPrimer ? ' · Primer' : '';
          return `<span class="admin-manager-tag" data-slot-key="${esc(key)}" data-slot-source="${src}">${esc(slotLabel(key))}${badge}</span>`;
        })
        .join('')}</div>`
    : '<p class="admin-manager-empty" data-manager-covered-fields="1">None answered yet.</p>';

  const missingTags = missing.length
    ? `<div class="admin-manager-tags" data-manager-missing-fields="1">${missing
        .map((key) => `<span class="admin-manager-tag admin-manager-tag-missing" data-slot-key="${esc(key)}" data-slot-state="missing">${esc(slotLabel(key))}</span>`)
        .join('')}</div>`
    : '<p class="admin-manager-empty" data-manager-missing-fields="1">None — all slots covered.</p>';

  const deferredBlock = deferred.length
    ? `<h4>Deferred slots (${deferred.length})</h4><div class="admin-manager-tags" data-manager-deferred-fields="1">${deferred
        .map((key) => `<span class="admin-manager-tag admin-manager-tag-deferred" data-slot-key="${esc(key)}" data-slot-state="deferred">${esc(slotLabel(key))}</span>`)
        .join('')}</div>`
    : '';

  const totalBit = Number.isInteger(app.totalCount) ? ` (${covered.length}/${app.totalCount})` : ` (${covered.length})`;

  return `<div class="admin-manager-decisions" data-manager-decisions="1">
    ${reasonBlock}
    ${primerBlock}
    <h4>Slots considered answered${esc(totalBit)}</h4>
    ${coveredTags}
    <h4>Slots still missing (${missing.length})</h4>
    ${missingTags}
    ${deferredBlock}
  </div>`;
}
