window.startVkAdminReview = (() => {
  const safe = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const chatText = (value) => safe(String(value || '').replace(/\*\*([^*\n]+)\*\*/g, '$1').replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?;:]|$)/g, '$1$2'));
  const chevron = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m6 9 6 6 6-6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const check = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m20 6-11 11-5-5" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const brandLockup = "<div class=\"vk-wordmark compact brand vk-app-brand\" role=\"img\" aria-label=\"Vacay Keepsake\" data-vk-wordmark=\"1\"><img class=\"vk-wordmark-icon vk-book-logo\" src=\"/brand/vk-icon.svg\" alt=\"\" width=\"31\" height=\"33\" /><span class=\"vk-wordmark-text\"><span class=\"vk-wordmark-name vk-print-wordmark\">vacay <em>keepsake</em></span><span class=\"vk-wordmark-tag\">The art of remembering</span></span></div>";
  let views = [];
  let controls = null;
  let management = {};
  const allCustomersIntro = 'Choose a customer to drill down into their trips, chat and QA.';
  const showTestCustomersKey = 'vkAdminShowTestCustomers';
  const showDeletedKey = 'vkAdminShowDeleted';
  const json = (method, body) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const state = { customers: new Map(), opened: [], recent: new Set(), details: new Map(), artifacts: new Map(),
    selection: null, view: 'all', feedbackRollup: null, feedbackRollupFailed: false, attachments: [],
    voiceMode: false, voiceArmed: false, sending: false, opening: false,
    travelSummaries: new Map(), travelSummaryTurn: null, travelSummaryPanel: 'both',
    conversationTurn: null, conversationPanel: 'both',
    showTestCustomers: false, hiddenTestCount: 0, showDeleted: false, deletedCount: 0,
    deleteConfirm: null, deleteBusy: false, selected: new Set(), listNotice: null, loadingCustomers: false };
  let notesRequest = 0;
  let root;

  const getState = () => state;
  const viewTrip = () => state.selection?.tripId;
  const customer = () => state.customers.get(state.selection?.key);
  const customerParam = (id) => id == null ? '' : `?customerId=${encodeURIComponent(id)}`;
  const notesQuery = (tripId, id) => {
    if (!tripId) return '';
    const params = new URLSearchParams({ vacationId: tripId });
    if (id != null) params.set('customerId', id);
    return `?${params}`;
  };
  const artifactsPath = (id) => `customers/${encodeURIComponent(id)}/artifacts`;
  const accountKey = (member, tripId) => member.id == null ? `vacation:${tripId}` : `customer:${member.id}`;
  const groupMembers = (group) => group.customers.length ? group.customers : [{ id: null, customer_label: group.label }];
  const testPill = (group) => group.testTag ? ` <small class="admin-test-tag">${safe(group.testTag)}</small>` : '';
  const deletedPill = (group) => group.deletedAt ? ' <small class="admin-deleted-tag" data-state="deleted">Deleted</small>' : '';
  const runActionButton = (group, name) => {
    const label = String(name || group.label || group.title || group.tripId);
    const busy = state.deleteBusy ? ' disabled' : '';
    if (group.deletedAt) {
      return `<button class="admin-run-action" type="button" data-restore-run="${safe(group.tripId)}" data-run-name="${safe(label)}" aria-label="Restore ${safe(label)}"${busy}>Restore</button>`;
    }
    return `<button class="admin-run-action" type="button" data-delete-run="${safe(group.tripId)}" data-run-name="${safe(label)}" aria-label="Delete ${safe(label)}"${busy}>Delete</button>`;
  };

  const bulkOn = () => Boolean(controls && management.bulkSelect && management.bulkDelete);
  const customerSection = () => ({
    id: 'customers',
    title: 'All Customers',
    runs: [...state.customers.values()].map((account) => ({
      id: account.vacations[0].tripId, name: account.name, deletedAt: account.vacations[0].deletedAt,
    })),
  });

  function deleteConfirmHtml() {
    const pending = state.deleteConfirm;
    if (!pending) return '';
    if (pending.action === 'bulk-delete') return controls.bulkDeleteConfirmHtml(pending, { busy: state.deleteBusy, esc: safe });
    const verb = pending.action === 'restore' ? 'Restore' : 'Delete';
    const detail = pending.action === 'restore'
      ? 'This puts the run back on the admin lists and counts.'
      : 'This hides the run from the admin lists and counts. Its records stay intact, and you can restore it from Show deleted.';
    const busy = state.deleteBusy ? ' disabled' : '';
    return `<div class="admin-confirm-backdrop" data-confirm-backdrop="1"><div class="admin-confirm" data-confirm-dialog="1" data-confirm-action="${safe(pending.action)}" role="alertdialog" aria-modal="true" aria-labelledby="adminConfirmTitle"><h2 id="adminConfirmTitle">${verb} this run?</h2><p>${verb} <strong data-confirm-run-name="1">${safe(pending.name)}</strong>?</p><p class="admin-view-note">${safe(detail)}</p><p class="admin-view-note">Run ID: <code>${safe(pending.id)}</code></p><div class="admin-confirm-actions"><button type="button" data-confirm-cancel${busy}>Cancel</button><button type="button" data-confirm-accept${busy}>${verb}</button></div></div></div>`;
  }

  async function api(path, init) {
    const res = await fetch(`/api/admin/${path}`, { credentials: 'same-origin', ...init });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  }

  function turnMarkup(turn) {
    const user = turn.speaker === 'customer' || turn.direction === 'inbound';
    const label = String(turn.authorLabel || '').trim() || (user ? 'Customer' : 'Vacay Keepsake');
    const welcome = Boolean(turn.payload?.welcomeAudience);
    return `<article class="bubble ${user ? 'user' : ''}"><small>${safe(label)}</small>${user ? safe(turn.body) : window.tsVacationAppWelcome.turnHtml(turn.body, chatText, { welcome })}${user ? '' : (window.tsVacationAppAiImport?.renderTurnCardHtml(turn) || '')}</article>`;
  }

  function lockReplay(pane) {
    pane?.querySelectorAll('button, input, textarea, select').forEach((el) => { el.disabled = true; });
    pane?.querySelectorAll('[contenteditable]').forEach((el) => el.setAttribute('contenteditable', 'false'));
  }

  function viewMenuActions(vac, artifacts) {
    if (!vac) return '';
    const rows = [];
    const tripPath = artifactsPath(vac.tripId);
    const statusRow = (label) =>
      `<span class="trip-option admin-view-status" role="option" aria-disabled="true"><span></span><span class="trip-option-text"><b>${safe(label)}</b></span></span>`;
    const actionRow = (title, href, attrs = '') =>
      `<a class="trip-option admin-view-action" href="${href}" role="option" ${attrs}><span></span><span class="trip-option-text"><b>${safe(title)}</b></span></a>`;
    if (state.view === 'dialog') {
      if (artifacts?.dialogPdf) rows.push(actionRow('Dialog PDF', `/api/admin/${tripPath}/dialog-pdf`, 'data-dialog-pdf="1" download'));
      else if (artifacts?.failed) rows.push(statusRow('Dialog PDF could not be loaded.'));
      else if (artifacts) rows.push(statusRow('No Dialog PDF yet'));
    }
    if (state.view === 'trip') {
      const share = vac.shareSlug ? encodeURIComponent(vac.shareSlug) : '';
      if (share) rows.push(actionRow('Open in new tab', `/shared/${share}/`, 'data-trip-open-tab="1" target="_blank" rel="noopener noreferrer"'));
    }
    if (state.view === 'keepsake') {
      const share = vac.shareSlug ? encodeURIComponent(vac.shareSlug) : '';
      if (artifacts?.keepsakePdf) rows.push(actionRow('Keepsake PDF', `/api/admin/${tripPath}/keepsake-pdf`, 'data-keepsake-pdf download'));
      if (share) rows.push(actionRow('Open in new tab', `/shared/${share}/journey?style=2&printMode=report&pdfReport=keepsake-style-2`, 'data-keepsake-open-tab="1" target="_blank" rel="noopener noreferrer"'));
      if (share) rows.push(actionRow('Generate', `/api/pdf/shared/${share}/report/keepsake-style-2.pdf`, 'data-keepsake-generate target="_blank" rel="noopener"'));
    }
    if (!rows.length) return '';
    return `<div class="admin-header-actions" role="group" aria-label="View actions">${rows.join('')}</div>`;
  }

  function switcher() {
    const account = customer();
    const vac = account ? state.details.get(viewTrip()) : null;
    const artifacts = vac ? state.artifacts.get(vac.tripId) : null;
    const viewLabel = views.find(([id]) => id === state.view)?.[1];
    const current = account ? (state.view === 'travel-summary' ? viewLabel : `${viewLabel} · ${account.name}`) : 'All Customers';
    const option = (id, title, on, sub = '', attrs = '') => {
      return `<button class="trip-option ${on ? 'active' : ''}" type="button" data-trip-id="${safe(id)}" ${attrs} role="option" aria-selected="${on}"><span>${on ? check : ''}</span><span class="trip-option-text"><b>${safe(title)}</b>${sub ? `<small>${safe(sub)}</small>` : ''}</span></button>`;
    };
    const viewOptions = account ? views
      .filter(([id]) => id !== 'vacations' || account.vacations.length > 1)
      .map(([id, label]) => option(id, label, id === state.view, '', `data-view="${id}"`)).join('') : '';
    const viewActions = account ? viewMenuActions(vac, artifacts) : '';
    const runs = [...state.recent].map((key) => {
      const entry = state.customers.get(key);
      if (!entry) return '';
      const latest = entry.vacations[0];
      const remove = controls && management.openedRemove ? controls.openedRemoveButtonHtml({ runId: latest.tripId, business: entry.name, esc: safe }) : '';
      return `<div class="admin-switch-group" data-run-group="${safe(latest.tripId)}">${option(key, entry.name, false, latest.destination, `data-open-account="${safe(key)}"`)}${remove}</div>`;
    }).join('');
    const clear = state.opened.length ? '<button class="trip-option admin-clear-all" type="button" data-clear-all="1"><span></span><span class="trip-option-text"><b>Clear all</b></span></button>' : '';
    return `<div class="vacation-dropdown" id="vacationDropdown" data-trip-switcher-root="1"><button class="trip-button" id="tripButton" data-trip-switcher="1" type="button" aria-haspopup="listbox" aria-expanded="false"><span class="trip-trigger-text"><span class="trip-trigger-title">${safe(current)}</span></span>${chevron}</button><div class="trip-list" role="listbox">${viewOptions ? `<div class="admin-header-views" role="group" aria-label="Vacation views">${viewOptions}</div>` : ''}${viewActions}${option('all', 'All Customers', !account)}${runs}${clear}</div></div>`;
  }

  function customerList() {
    const rollup = '<div class="admin-feedback-rollup-link"><button class="admin-open" type="button" data-view="feedback-all">All customers Feedback & QA</button></div>';
    const intro = `<p class="admin-view-note" data-admin-customers-intro="1">${safe(allCustomersIntro)}</p>`;
    const count = state.hiddenTestCount ? ` (${safe(state.hiddenTestCount)})` : '';
    const delCount = state.deletedCount ? ` (${safe(state.deletedCount)})` : '';
    const noticeText = state.listNotice?.text ? safe(state.listNotice.text) : '';
    const toggle = `<div class="admin-list-toggles"><label class="admin-view-note admin-test-toggle"><input type="checkbox" data-admin-show-test${state.showTestCustomers ? ' checked' : ''} /> Show test customers${count}</label><label class="admin-view-note admin-test-toggle admin-show-deleted"><input type="checkbox" data-show-deleted${state.showDeleted ? ' checked' : ''} /> Show deleted${delCount}</label></div><p class="admin-view-note" role="status" data-admin-customers-status${noticeText ? '' : ' hidden'}>${noticeText}</p>`;
    const bulkHead = bulkOn() ? controls.sectionHeadHtml(customerSection(), state.selected, { esc: safe, busy: state.deleteBusy }) : '';
    return `${rollup}<div class="admin-customers" data-admin-customers="1">${intro}${toggle}${bulkHead}${[...state.customers].map(([key, account]) => {
      const latest = account.vacations[0];
      const coupon = account.coupon ? `<small class="admin-coupon">${safe(account.coupon)}</small>` : '';
      const select = bulkOn() ? controls.rowSelectHtml({ id: latest.tripId, name: account.name, deletedAt: latest.deletedAt }, state.selected, { esc: safe, sectionId: 'customers', busy: state.deleteBusy }) : '';
      return `<section class="admin-group" data-trip-group="${safe(latest.tripId)}" data-sort-at="${safe(latest.sortAt)}"${latest.deletedAt ? ' data-deleted="1"' : ''}><header><b>${select}${safe(account.name)}${testPill(latest)}${deletedPill(latest)}</b><small>${safe(latest.destination)} · <time datetime="${safe(latest.sortAt)}">${safe(latest.sortAt.slice(0, 10))}</time></small>${coupon}</header><div class="admin-group-actions"><button class="admin-open" type="button" data-customer-id="${safe(account.id)}" data-open-account="${safe(key)}" aria-label="Open ${safe(account.name)}">${state.recent.has(key) ? 'Opened' : 'Open'}</button>${runActionButton(latest, account.name)}</div></section>`;
    }).join('')}${deleteConfirmHtml()}</div>`;
  }

  function vacationList() {
    return `<div class="admin-customers" data-admin-vacations>${customer().vacations.map((vac) => {
      const name = vac.title || vac.destination || vac.label;
      return `<section class="admin-group" data-trip-group="${safe(vac.tripId)}"${vac.deletedAt ? ' data-deleted="1"' : ''}><header><b>${safe(name)}${testPill(vac)}${deletedPill(vac)}</b><small>${safe(vac.destination)} · <time datetime="${safe(vac.sortAt)}">${safe(vac.sortAt.slice(0, 10))}</time></small></header><div class="admin-group-actions"><button class="admin-open" type="button" data-open-vacation="${safe(vac.tripId)}">${vac.tripId === viewTrip() ? 'Current vacation' : 'Open'}</button>${runActionButton(vac, name)}</div></section>`;
    }).join('')}${deleteConfirmHtml()}</div>`;
  }

  const usdActual = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 8 });
  const usdEstimated = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });

  function costLines(costs) {
    const row = costs && typeof costs === 'object' ? costs : { actual: 0, estimated: 0, unpriced: 0 };
    return `<span data-cost="actual">Actual ${usdActual.format(row.actual)}</span> <span data-cost="estimated">Estimated ${usdEstimated.format(row.estimated)}</span>${row.unpriced ? ` <span data-cost="unpriced">${row.unpriced} unpriced</span>` : ''}`;
  }

  function storedJevRollup(vac, feedback) {
    const rollup = feedback?.jev_rollup ?? feedback?.jev ?? vac?.jev ?? vac?.jevRollup;
    if (rollup != null && (typeof rollup !== 'object' || Object.keys(rollup).length)) return rollup;
    const summary = feedback?.ssr?.summary_by_construct;
    if (summary && typeof summary === 'object' && Object.keys(summary).length) return feedback.ssr;
    return null;
  }

  function tripLevelQaSummary(vac, artifacts) {
    const feedback = artifacts?.failed ? null : artifacts?.feedback;
    const qa = artifacts?.review?.qa ?? vac?.qa ?? null;
    const jev = storedJevRollup(vac, feedback);
    const survey = artifacts?.review?.survey ?? vac?.survey ?? null;
    const body = (label, data, attr) => `<section class="admin-result" data-review-result="${attr}"><h4>${label}</h4><pre>${safe(typeof data === 'string' ? data : JSON.stringify(data, null, 2))}</pre></section>`;
    const surveyLabel = survey?.label ? String(survey.label) : 'end of chat (legacy)';
    const parts = [];
    if (qa != null) parts.push(body('QA Czar', qa, 'qa-czar'));
    if (jev != null) parts.push(body('Jev rollup', jev, 'jev-rollup'));
    if (survey != null) parts.push(body(`Survey (${surveyLabel})`, survey, 'survey'));
    const inner = parts.length
      ? parts.join('')
      : '<p class="admin-empty" data-qa-not-graded="1">not graded</p>';
    return `<section class="admin-result" data-feedback-qa-summary="1"><h3>Trip-level QA</h3>${inner}</section>`;
  }

  const ratingFmt = (value) => (value == null || Number.isNaN(Number(value)) ? '—' : Number(value).toFixed(2));

  function feedbackTableRows(rows) {
    if (!rows?.length) return '<p class="admin-empty">No role-play checkpoint feedback is stored yet.</p>';
    const head = '<tr><th>Customer</th><th>Vacation</th><th>Checkpoint</th><th>Question</th><th>Rating</th><th>Comment</th></tr>';
    const body = rows.map((row) => `<tr>
      <td>${safe(row.customer)}</td>
      <td>${safe(row.destination || row.vacation)}</td>
      <td>${safe(row.checkpoint)}</td>
      <td>${safe(row.question)}</td>
      <td>${safe(ratingFmt(row.rating))}</td>
      <td>${safe(row.comment)}</td>
    </tr>`).join('');
    return `<div class="admin-feedback-table-wrap"><table class="admin-feedback-table">${head}${body}</table></div>`;
  }

  function feedbackView(vac, artifacts) {
    const qaSummary = tripLevelQaSummary(vac, artifacts);
    if (!artifacts) {
      return `<div class="admin-feedback" data-feedback-view="customer">${qaSummary}<p class="admin-empty">Loading feedback…</p></div>`;
    }
    if (artifacts.failed) {
      return `<div class="admin-feedback" data-feedback-view="customer">${qaSummary}<p class="admin-empty" role="status">Feedback could not be loaded.</p></div>`;
    }
    const payload = artifacts.feedback;
    const checkpointRows = (payload?.checkpoints || []).flatMap((checkpoint) => {
      const scores = checkpoint.scores?.length ? checkpoint.scores : [{ expected_score: null, construct: '' }];
      return scores.map((score) => ({
        customer: payload.customer?.name || vac.label,
        vacation: vac.destination || vac.title,
        checkpoint: checkpoint.label || checkpoint.id,
        question: checkpoint.prompt,
        rating: score.expected_score,
        comment: checkpoint.reply,
      }));
    });
    const legacy = payload?.legacy_trip_survey;
    const legacyRows = legacy?.questions?.map((question, index) => ({
      customer: payload.customer?.name || vac.label,
      vacation: vac.destination || vac.title,
      checkpoint: legacy.label || 'end of chat (legacy)',
      question,
      rating: null,
      comment: legacy.answers?.[index] || '',
    })) || [];
    const rows = [...checkpointRows, ...legacyRows];
    const table = rows.length
      ? feedbackTableRows(rows)
      : '<p class="admin-empty">No checkpoint feedback is stored for this vacation yet.</p>';
    return `<div class="admin-feedback" data-feedback-view="customer">${qaSummary}${table}</div>`;
  }

  function feedbackRollupView() {
    if (state.feedbackRollupFailed) return '<p class="admin-empty" role="status">All-customers feedback could not be loaded.</p>';
    if (state.feedbackRollup == null) return '<p class="admin-empty">Loading all-customers feedback…</p>';
    return `<div class="admin-feedback" data-feedback-view="rollup">${feedbackTableRows(state.feedbackRollup)}</div>`;
  }

  function dialog(vac, artifacts) {
    const turns = (vac.turns || []).map((turn, index) => {
      if (turn.speaker === 'system' || turn.direction === 'system') return '';
      const detail = vac.replyDetails?.[index];
      if (detail && turn.fixedOpener === true && !detail.model && !detail.priced) {
        return `${turnMarkup(turn)}<p class="admin-reply-detail"><strong>Opening greeting (no model, no cost)</strong></p>`;
      }
      const meta = detail ? `<p class="admin-reply-detail"><strong>${safe(detail.model || 'Model unavailable')}</strong> · ${detail.priced ? costLines(detail.costs) : '<span data-cost="unpriced">unpriced</span>'}</p>` : '';
      return `${turnMarkup(turn)}${meta}`;
    }).join('');
    return `<div data-admin-view="dialog"><div class="admin-dialog-head"><div class="admin-costs" data-vacation-total aria-label="Vacation total"><strong>Vacation total</strong> ${costLines(vac.costs)}</div></div><div class="messages" id="customerChatReplay" data-readonly="true" aria-readonly="true" aria-label="${safe(vac.label)} chat (read only)">${turns || '<p class="admin-empty">No chat turns are stored for this vacation yet.</p>'}</div></div>`;
  }

  function conversationTurns(vac) {
    const result = state.travelSummaries.get(vac.tripId);
    if (!result) return '<section class="admin-turns" data-admin-view="turns" aria-label="Conversation management"><p class="admin-empty" role="status">Loading conversation management…</p></section>';
    if (result.failed) return '<section class="admin-turns" data-admin-view="turns" aria-label="Conversation management"><p class="admin-empty" role="status">Conversation management could not be loaded.</p></section>';
    const snapshots = result.snapshots || [];
    if (!snapshots.length) return '<section class="admin-turns" data-admin-view="turns" aria-label="Conversation management"><p class="admin-empty" role="status">No customer turns are stored for this vacation yet.</p></section>';
    const rows = snapshots.map((snapshot) => {
      const json = snapshot.conversationState;
      const body = json
        ? `<pre class="admin-travel-json" data-conversation-json>${safe(JSON.stringify(json, null, 2))}</pre>`
        : '<p class="admin-empty">No conversation management was stored for this turn.</p>';
      return `<article data-conversation-turn="${safe(snapshot.turnNumber)}"><h3>Turn ${safe(snapshot.turnNumber)}</h3>${body}</article>`;
    }).join('');
    return `<section class="admin-turns" data-admin-view="turns" aria-label="Conversation management">${rows}</section>`;
  }

  function vacationSite(vac) {
    if (!vac.shareSlug) return '<p class="admin-empty">No trip is stored for this vacation yet.</p>';
    const src = `/shared/${encodeURIComponent(vac.shareSlug)}/?embed=1`;
    return `<iframe title="${safe(vac.label)} trip (view only)" src="${src}" credentialless sandbox="allow-scripts allow-same-origin" data-trip-frame="1"></iframe>`;
  }

  function keepsake(vac) {
    if (!vac.shareSlug) return '<p class="admin-empty">No keepsake is available for this vacation yet.</p>';
    const share = encodeURIComponent(vac.shareSlug);
    const preview = `/shared/${share}/journey?style=2&printMode=report&pdfReport=keepsake-style-2`;
    return `<iframe title="${safe(vac.label)} keepsake" src="${preview}" credentialless data-keepsake-frame></iframe>`;
  }

  function travelSummaryRevision(tripState) {
    if (!tripState || typeof tripState !== 'object') {
      return '<p class="admin-empty" role="status" data-travel-no-trip-state="1">No vacation state was stored for this turn.</p>';
    }
    const trip = tripState.trip || {};
    const headerFacts = [
      trip.destination ? `<div><dt>Destination</dt><dd data-revision-trip-destination>${safe(trip.destination)}</dd></div>` : '',
      trip.start || trip.end
        ? `<div><dt>Dates</dt><dd>${trip.start ? `<span data-revision-trip-start>${safe(trip.start)}</span>` : ''}${trip.start && trip.end ? ' – ' : ''}${trip.end ? `<span data-revision-trip-end>${safe(trip.end)}</span>` : ''}</dd></div>`
        : '',
    ].filter(Boolean).join('');
    const meta = `<div class="admin-travel-meta"><span class="admin-travel-pill">r<span data-revision-number>${safe(tripState.revision)}</span></span><span class="admin-travel-pill" data-revision-phase>${safe(tripState.phase)}</span><span class="admin-travel-pill" data-revision-read>${safe(tripState.read)}</span>${tripState.siteRevision ? `<code class="admin-travel-site-rev" data-revision-site-revision>${safe(tripState.siteRevision)}</code>` : ''}</div>`;
    const days = Array.isArray(tripState.days) ? tripState.days : [];
    const daysMarkup = days.length
      ? days.map((day) => {
        const assigned = Array.isArray(day.assigned) ? day.assigned : [];
        const rows = assigned.length
          ? `<ul class="admin-travel-assignments">${assigned.map((row) => `<li class="admin-travel-assignment" data-revision-assignment="${safe(row.id)}" data-revision-item="${safe(row.item)}" data-revision-proposed-by="${safe(row.proposedBy)}" data-revision-time-precision="${safe(row.time ? row.time.precision : '')}"><span class="admin-travel-assignment-title" data-revision-assignment-title>${safe(row.title)}</span><span class="admin-travel-assignment-meta">${row.time ? `<span class="admin-travel-time" data-revision-time-value>${safe(row.time.value)}</span><span class="admin-travel-pill admin-travel-time-precision" data-revision-time-precision-label>${safe(row.time.precision)}</span>` : ''}<span class="admin-travel-pill admin-travel-origin" data-revision-proposed-by-label>${safe(row.proposedBy)}</span><span class="admin-travel-role" data-revision-assignment-role>${safe(row.role)}</span></span></li>`).join('')}</ul>`
          : '<p class="admin-travel-day-empty">No items assigned.</p>';
        return `<div class="admin-travel-day" data-revision-day="${safe(day.id)}" data-revision-day-date="${safe(day.date)}"><h3 data-revision-day-heading>${safe(day.date)}</h3>${rows}</div>`;
      }).join('')
      : '<p class="admin-empty">No saved days.</p>';
    const unassigned = Array.isArray(tripState.unassigned) ? tripState.unassigned : [];
    const unassignedMarkup = unassigned.length
      ? `<div class="admin-travel-sub" data-revision-unassigned><h3>Unassigned</h3><ul class="admin-travel-list">${unassigned.map((item) => `<li class="admin-travel-row" data-revision-unassigned-item="${safe(item.id)}"><span class="admin-travel-row-primary" data-revision-unassigned-title>${safe(item.title)}</span>${item.type ? `<span class="admin-travel-pill" data-revision-unassigned-type>${safe(item.type)}</span>` : ''}</li>`).join('')}</ul></div>`
      : '';
    const travelers = Array.isArray(tripState.travelers) ? tripState.travelers : [];
    const disclosed = Array.isArray(tripState.disclosed) ? tripState.disclosed : [];
    const partyDisclosures = disclosed.filter((fact) => fact.kind === 'party');
    const otherDisclosures = disclosed.filter((fact) => fact.kind !== 'party');
    const travelersMarkup = travelers.length
      ? `<ul class="admin-travel-list" data-revision-travelers>${travelers.map((t) => `<li class="admin-travel-row" data-revision-traveler="${safe(t.id)}">${t.name ? `<span class="admin-travel-row-primary" data-revision-traveler-name>${safe(t.name)}</span>` : ''}${t.relation ? `<span class="admin-travel-pill" data-revision-traveler-relation>${safe(t.relation)}</span>` : ''}${t.age ? `<span class="admin-travel-pill" data-revision-traveler-age>${safe(t.age)}</span>` : ''}</li>`).join('')}</ul>`
      : '';
    const partyDisclosuresMarkup = partyDisclosures.length
      ? `<ul class="admin-travel-list" data-revision-party-disclosures>${partyDisclosures.map((fact) => `<li class="admin-travel-row" data-revision-disclosed="${safe(fact.id)}" data-revision-disclosed-kind="${safe(fact.kind)}"><span class="admin-travel-row-primary" data-revision-disclosed-value>${safe(fact.value)}</span></li>`).join('')}</ul>`
      : '';
    const otherDisclosuresMarkup = otherDisclosures.length
      ? `<div class="admin-travel-sub" data-revision-other-disclosures><h3>Other disclosures</h3><dl class="admin-travel-facts">${otherDisclosures.map((fact) => `<div><dt data-revision-disclosed-kind>${safe(fact.kind)}</dt><dd data-revision-disclosed="${safe(fact.id)}" data-revision-disclosed-value>${safe(fact.value)}</dd></div>`).join('')}</dl></div>`
      : '';
    const collaborators = Array.isArray(tripState.collaborators) ? tripState.collaborators : [];
    const invites = Array.isArray(tripState.invites) ? tripState.invites : [];
    const accessMarkup = collaborators.length || invites.length
      ? `<div class="admin-travel-sub" data-revision-access><h3>Access grants &amp; invites</h3><ul class="admin-travel-list">${collaborators.map((m) => `<li class="admin-travel-row" data-revision-collaborator="${safe(m.id)}">${m.name ? `<span class="admin-travel-row-primary" data-revision-collaborator-name>${safe(m.name)}</span>` : ''}<span class="admin-travel-pill" data-revision-collaborator-access>${safe(m.access)}</span><span class="admin-travel-pill" data-revision-collaborator-status>${safe(m.status)}</span></li>`).join('')}${invites.map((inv) => `<li class="admin-travel-row" data-revision-invite="${safe(inv.id)}">${inv.name ? `<span class="admin-travel-row-primary" data-revision-invite-name>${safe(inv.name)}</span>` : ''}<span class="admin-travel-pill" data-revision-invite-access>${safe(inv.access)}</span><span class="admin-travel-pill" data-revision-invite-status>${safe(inv.status)}</span></li>`).join('')}</ul></div>`
      : '';
    const openAsks = Array.isArray(tripState.openAsks) ? tripState.openAsks : [];
    const openAsksMarkup = openAsks.length
      ? `<ul class="admin-travel-list" data-revision-open-asks>${openAsks.map((ask) => `<li class="admin-travel-row" data-revision-open-ask="${safe(ask.id)}" data-revision-ask-status="${safe(ask.status)}"><span class="admin-travel-row-primary" data-revision-ask-text>${safe(ask.text)}</span><span class="admin-travel-pill" data-revision-ask-status-label>${safe(ask.status)}</span></li>`).join('')}</ul>`
      : '<p class="admin-empty" data-revision-open-asks-empty="1">No open asks.</p>';
    const nextSteps = Array.isArray(tripState.nextSteps) ? tripState.nextSteps : [];
    const nextStepsMarkup = nextSteps.length
      ? `<ul class="admin-travel-list" data-revision-next-steps>${nextSteps.map((step, i) => `<li class="admin-travel-row" data-revision-next-step="${i}" data-revision-step-kind="${safe(step.kind)}"><span class="admin-travel-pill" data-revision-step-kind-label>${safe(step.kind)}</span><span class="admin-travel-row-primary" data-revision-step-task>${safe(step.task)}</span></li>`).join('')}</ul>`
      : '<p class="admin-empty" data-revision-next-steps-empty="1">No next steps.</p>';
    return `<article class="admin-travel-revision" data-travel-revision="${safe(tripState.revision)}" data-travel-phase="${safe(tripState.phase)}" data-travel-read="${safe(tripState.read)}"><header class="admin-travel-revision-head"><img class="vk-wordmark-icon vk-book-logo" src="/brand/vk-icon.svg" alt="" width="26" height="28"><div class="admin-travel-revision-title-wrap">${trip.title ? `<h1 data-revision-trip-title>${safe(trip.title)}</h1>` : ''}${meta}</div></header>${headerFacts ? `<dl class="admin-travel-facts">${headerFacts}</dl>` : ''}<section class="admin-travel-section" aria-label="Saved days" data-revision-section="days"><h2>Saved days</h2>${daysMarkup}${unassignedMarkup}</section><section class="admin-travel-section" aria-label="Disclosed party" data-revision-section="party"><h2>Disclosed party</h2>${travelersMarkup || partyDisclosuresMarkup ? travelersMarkup + partyDisclosuresMarkup : '<p class="admin-empty">No party disclosed.</p>'}${otherDisclosuresMarkup}${accessMarkup}</section><section class="admin-travel-section" aria-label="Open asks" data-revision-section="open-asks"><h2>Open asks</h2>${openAsksMarkup}</section><section class="admin-travel-section" aria-label="Next steps" data-revision-section="next-steps"><h2>Next steps</h2>${nextStepsMarkup}</section></article>`;
  }

  function travelSummaryCapabilities(capabilities) {
    if (!capabilities || typeof capabilities !== 'object') {
      return '<section class="admin-travel-capabilities" aria-label="What the assistant can do" data-travel-capabilities><h2>What the assistant can do</h2><p class="admin-empty">No capabilities were reported for this vacation.</p></section>';
    }
    const entries = Object.entries(capabilities.actions && typeof capabilities.actions === 'object' ? capabilities.actions : {});
    const enabled = entries.filter(([, entry]) => entry?.enabled === true);
    const disabled = entries.filter(([, entry]) => entry?.enabled !== true);
    const renderAction = ([name, entry]) => {
      const isEnabled = entry?.enabled === true;
      const reason = String(entry?.reason ?? '');
      return `<li class="admin-travel-cap-item" data-capability-action="${safe(name)}" data-capability-enabled="${isEnabled}" data-capability-reason="${safe(reason)}"><code class="admin-travel-cap-name" data-capability-name>${safe(name)}</code><span class="admin-travel-cap-meta"><span class="admin-travel-cap-state" data-capability-state>${isEnabled ? 'enabled' : 'disabled'}</span><code class="admin-travel-cap-reason" data-capability-reason-text>${safe(reason)}</code></span></li>`;
    };
    const flags = ['booking', 'payment', 'email']
      .filter((key) => Object.hasOwn(capabilities, key))
      .map((key) => `<li class="admin-travel-cap-flag" data-capability-flag="${safe(key)}"><span class="admin-travel-cap-flag-key">${safe(key)}</span><code class="admin-travel-cap-flag-val" data-capability-flag-value>${safe(String(capabilities[key]))}</code></li>`)
      .join('');
    const enabledGroup = `<div class="admin-travel-cap-group" data-capability-group="enabled"><h3>Enabled (${enabled.length})</h3>${enabled.length ? `<ul class="admin-travel-cap-list">${enabled.map(renderAction).join('')}</ul>` : '<div class="admin-travel-cap-empty">None</div>'}</div>`;
    const disabledGroup = `<div class="admin-travel-cap-group" data-capability-group="disabled"><h3>Off (${disabled.length})</h3>${disabled.length ? `<ul class="admin-travel-cap-list">${disabled.map(renderAction).join('')}</ul>` : '<div class="admin-travel-cap-empty">None</div>'}</div>`;
    return `<section class="admin-travel-capabilities" aria-label="What the assistant can do" data-travel-capabilities><h2>What the assistant can do</h2><details><summary>${enabled.length} of ${entries.length} actions enabled</summary><div class="admin-travel-capabilities-body">${flags ? `<ul class="admin-travel-cap-flags" data-capability-flags>${flags}</ul>` : ''}${enabledGroup}${disabledGroup}</div></details></section>`;
  }

  function travelSummaryRules(snapshot) {
    const prompts = snapshot.modelRules || [];
    const rules = prompts.length ? prompts.map(({ purpose, sections }) => {
      const label = { reply_draft: 'Draft', reply_rewrite: 'Rewrite', reply_interim: 'Interim reply' }[purpose];
      return sections.map(({ title, text }) => `<details><summary>${safe(prompts.length > 1 ? `${label} · ${title}` : title)}</summary><div class="admin-travel-rule-text">${safe(text).replaceAll('\r', '&#13;')}</div></details>`).join('');
    }).join('') : '<p class="admin-empty">No model rules were stored for this turn.</p>';
    return `<section class="admin-travel-rules" aria-label="Model rules"><h2>Model rules</h2>${rules}</section>`;
  }

  function customerManagerForTurn(snapshots, turnSnapshot) {
    if (!Array.isArray(snapshots) || !snapshots.length || !turnSnapshot) return null;
    if (turnSnapshot.turnId) {
      const byId = snapshots.find((item) => item?.turnId && item.turnId === turnSnapshot.turnId);
      if (byId) return byId;
    }
    return snapshots.find((item) => Number(item?.turn) === Number(turnSnapshot.turnNumber)) || null;
  }

  function normalizeKvEntries(value) {
    if (Array.isArray(value)) return value.map((item) => [null, String(item ?? '').trim()]).filter(([, v]) => v);
    if (value && typeof value === 'object') {
      return Object.entries(value)
        .map(([k, v]) => [String(k).trim(), String(v ?? '').trim()])
        .filter(([k, v]) => k && v);
    }
    return [];
  }

  function renderGoalsList(goals, attrPrefix) {
    const list = Array.isArray(goals) ? goals : [];
    if (!list.length) return `<p class="admin-empty" data-${attrPrefix}-goals-empty="1">No goals recorded.</p>`;
    return `<ul class="admin-travel-list" data-${attrPrefix}-goals="1">${list.map((goal) => {
      const id = String(goal?.id || '');
      const status = String(goal?.status || 'pending');
      const label = String(goal?.label || goal?.goal || id || 'Goal');
      const doneWhen = String(goal?.doneWhen || goal?.done_when || goal?.evidence || '');
      const bucket = String(goal?.bucket || '');
      return `<li class="admin-travel-row admin-cm-goal admin-conv-goal" data-${attrPrefix}-goal="${safe(id)}" data-${attrPrefix}-goal-status="${safe(status)}"${doneWhen ? ` title="${safe(doneWhen)}"` : ''}><span class="admin-travel-pill admin-cm-goal-status" data-${attrPrefix}-goal-status-label>${safe(status)}</span><span class="admin-travel-row-primary"><strong data-${attrPrefix}-goal-label>${safe(label)}</strong>${bucket ? ` <span class="admin-travel-pill admin-conv-bucket">${safe(bucket)}</span>` : ''}${doneWhen ? `<span class="admin-conv-done-when" data-${attrPrefix}-goal-done-when>${safe(doneWhen)}</span>` : ''}</span></li>`;
    }).join('')}</ul>`;
  }

  function renderThreadsList(threads, attrPrefix) {
    const list = Array.isArray(threads) ? threads : [];
    if (!list.length) return `<p class="admin-empty" data-${attrPrefix}-threads-empty="1">No open threads.</p>`;
    return `<ul class="admin-travel-list" data-${attrPrefix}-threads="1">${list.map((thread) => {
      const status = String(thread?.status || 'open');
      const label = String(thread?.label || thread?.id || '');
      const goalId = String(thread?.goalId || '');
      return `<li class="admin-travel-row admin-conv-thread" data-${attrPrefix}-thread="${safe(thread?.id || '')}" data-thread-status="${safe(status)}"><span class="admin-travel-pill admin-conv-thread-status">${safe(status)}</span><span class="admin-travel-row-primary">${safe(label)}${goalId ? ` <span class="admin-travel-pill">${safe(goalId)}</span>` : ''}</span></li>`;
    }).join('')}</ul>`;
  }

  function appConversationCard(app, turnNumber) {
    if (!app || typeof app !== 'object') {
      return `<article class="admin-travel-revision admin-conv-card" data-manager-side="app" aria-label="App Conversation Manager"><header class="admin-travel-revision-head"><div class="admin-travel-revision-title-wrap"><h2>App Conversation Manager</h2><div class="admin-travel-meta"><span class="admin-travel-pill">t<span data-app-turn>${safe(turnNumber)}</span></span></div></div></header><p class="admin-empty" role="status" data-app-manager-empty="1">No App Conversation Manager snapshot was stored for this turn.</p></article>`;
    }
    const stage = String(app.stage || 'planning');
    const progress = Number.isInteger(app.coveredCount) && Number.isInteger(app.totalCount)
      ? `${app.coveredCount}/${app.totalCount} goals`
      : '';
    const servedGoal = app.activeLabel || app.activeGoalId || '';
    const goalConfig = app.goalConfig && typeof app.goalConfig === 'object' ? app.goalConfig : null;
    const overlayBadge = goalConfig?.vertical ? `<span class="admin-travel-pill" data-app-overlay="${safe(goalConfig.vertical)}">overlay: ${safe(goalConfig.vertical)}</span>` : '';
    const meta = `<div class="admin-travel-meta"><span class="admin-travel-pill">t<span data-app-turn>${safe(app.turn ?? turnNumber)}</span></span><span class="admin-travel-pill admin-conv-stage" data-app-stage="${safe(stage)}">${safe(stage)}</span>${progress ? `<span class="admin-travel-pill" data-app-progress>${safe(progress)}</span>` : ''}${overlayBadge}</div>`;
    const activeMarkup = servedGoal
      ? `<dl class="admin-travel-facts" data-app-active-goal="${safe(app.activeGoalId || '')}"><div><dt>Turn served</dt><dd><strong data-app-active-label>${safe(servedGoal)}</strong>${app.activeGoalId && app.activeLabel && app.activeLabel !== app.activeGoalId ? ` <code>${safe(app.activeGoalId)}</code>` : ''}${app.activeField ? ` · <span class="admin-travel-pill">${safe(app.activeField)}</span>` : ''}</dd></div></dl>`
      : '';
    const summaryMarkup = app.runningSummary
      ? `<section class="admin-travel-section" aria-label="Running summary"><h2>Running summary</h2><p class="admin-conv-text" data-app-summary>${safe(app.runningSummary)}</p>${app.lastDecision ? `<p class="admin-conv-note" data-app-decision>${safe(app.lastDecision)}</p>` : ''}</section>`
      : (app.lastDecision ? `<section class="admin-travel-section" aria-label="Last decision"><h2>Last decision</h2><p class="admin-conv-note" data-app-decision>${safe(app.lastDecision)}</p></section>` : '');
    return `<article class="admin-travel-revision admin-conv-card" data-manager-side="app" aria-label="App Conversation Manager"><header class="admin-travel-revision-head"><div class="admin-travel-revision-title-wrap"><h2>App Conversation Manager</h2>${meta}</div></header>${activeMarkup}${summaryMarkup}<section class="admin-travel-section" aria-label="App goals" data-app-section="goals"><h2>Goals</h2>${renderGoalsList(app.goals, 'app-manager')}</section><section class="admin-travel-section" aria-label="App open threads" data-app-section="threads"><h2>Open threads</h2>${renderThreadsList(app.openThreads, 'app-manager')}</section></article>`;
  }

  function customerConversationCard(customer, turnNumber) {
    if (!customer || typeof customer !== 'object') {
      return `<article class="admin-travel-revision admin-conv-card admin-customer-manager" data-manager-side="customer" aria-label="Customer Conversation Manager"><header class="admin-travel-revision-head"><div class="admin-travel-revision-title-wrap"><h2>Customer Conversation Manager</h2><div class="admin-travel-meta"><span class="admin-travel-pill">t<span data-cm-turn>${safe(turnNumber)}</span></span></div></div></header><p class="admin-empty" role="status" data-customer-manager-empty="1">No Customer Conversation Manager snapshot was stored for this turn.</p></article>`;
    }
    const mode = String(customer.mode || 'planning');
    const sent = customer.sentiment && typeof customer.sentiment === 'object'
      ? customer.sentiment
      : (typeof customer.sentiment === 'string' ? { label: customer.sentiment } : null);
    const mood = String(sent?.label || sent?.current || '');
    const rawScore = sent?.score ?? sent?.frustration_score;
    const score = Number(rawScore);
    const hasScore = rawScore != null && Number.isFinite(score);
    const activeGoalId = String(customer.activeGoalId || customer.active_focus?.id || '');
    const activeLabel = String(customer.activeLabel || customer.active_focus?.label || activeGoalId || '');
    const meta = `<div class="admin-travel-meta"><span class="admin-travel-pill">t<span data-cm-turn>${safe(customer.turn ?? turnNumber)}</span></span><span class="admin-travel-pill admin-cm-mode" data-cm-mode="${safe(mode)}">${safe(mode)}</span>${mood ? `<span class="admin-travel-pill admin-cm-sentiment" data-cm-sentiment="${safe(mood)}">${safe(mood)}${hasScore ? ` ${safe(score)}/10` : ''}</span>` : ''}</div>`;
    const activeMarkup = activeLabel
      ? `<dl class="admin-travel-facts" data-customer-active-goal="${safe(activeGoalId)}"><div><dt>Turn served</dt><dd><strong data-customer-active-label>${safe(activeLabel)}</strong>${activeGoalId && activeLabel !== activeGoalId ? ` <code>${safe(activeGoalId)}</code>` : ''}${customer.active_focus?.reason ? ` — ${safe(customer.active_focus.reason)}` : ''}</dd></div></dl>`
      : '';
    const disclosedRows = [
      ...normalizeKvEntries(customer.disclosedFacts),
      ...normalizeKvEntries(customer.disclosed_facts),
    ];
    const disclosedMarkup = disclosedRows.length
      ? `<ul class="admin-travel-list" data-customer-disclosed="1">${disclosedRows.map(([k, v]) => `<li class="admin-travel-row"><span class="admin-travel-row-primary">${k ? `<strong>${safe(k)}:</strong> ` : ''}${safe(v)}</span></li>`).join('')}</ul>`
      : '<p class="admin-empty" data-customer-disclosed-empty="1">None disclosed yet.</p>';
    const gripeItems = [
      ...(Array.isArray(customer.gripes) ? customer.gripes.map((g) => (typeof g === 'string' ? g : g?.topic || g?.label || '')) : []),
      ...(Array.isArray(customer.pushback) ? customer.pushback.map((g) => (typeof g === 'string' ? g : g?.topic || g?.label || '')) : []),
      ...(Array.isArray(customer.open_complaints) ? customer.open_complaints.map((c) => `${c.topic} (${c.attempts ?? 0}/${c.max_retries ?? 0})`) : []),
      ...(Array.isArray(customer.unresolved_gripes) ? customer.unresolved_gripes.map((c) => `${c.topic} (capped ${c.attempts ?? 0}/${c.max_retries ?? 0})`) : []),
    ].filter(Boolean);
    const uniqueGripes = [...new Set(gripeItems)];
    const gripesMarkup = uniqueGripes.length
      ? `<ul class="admin-travel-list" data-customer-gripes="1">${uniqueGripes.map((item) => `<li class="admin-travel-row"><span class="admin-travel-pill admin-cm-warn">gripe</span><span class="admin-travel-row-primary">${safe(item)}</span></li>`).join('')}</ul>`
      : '<p class="admin-empty" data-customer-gripes-empty="1">No open gripes.</p>';
    const sentimentFacts = [
      mood ? `<div><dt>Mood</dt><dd data-customer-sentiment-label>${safe(mood)}</dd></div>` : '',
      hasScore ? `<div><dt>Score</dt><dd data-customer-sentiment-score>${safe(score)} / 10</dd></div>` : '',
      sent?.trend ? `<div><dt>Trend</dt><dd>${safe(sent.trend)}</dd></div>` : '',
      sent?.note ? `<div><dt>Note</dt><dd>${safe(sent.note)}</dd></div>` : '',
    ].filter(Boolean).join('');
    const summaryMarkup = customer.runningSummary || customer.lastDecision
      ? `<section class="admin-travel-section" aria-label="Traveler summary"><h2>Summary</h2>${customer.runningSummary ? `<p class="admin-conv-text" data-customer-summary>${safe(customer.runningSummary)}</p>` : ''}${customer.lastDecision ? `<p class="admin-conv-note" data-customer-decision>${safe(customer.lastDecision)}</p>` : ''}</section>`
      : '';
    return `<article class="admin-travel-revision admin-conv-card admin-customer-manager" data-manager-side="customer" aria-label="Customer Conversation Manager"><header class="admin-travel-revision-head"><div class="admin-travel-revision-title-wrap"><h2>Customer Conversation Manager</h2>${meta}</div></header>${activeMarkup}${summaryMarkup}<section class="admin-travel-section" aria-label="Customer goals" data-customer-section="goals"><h2>Goals</h2>${renderGoalsList(customer.goals, 'customer-manager')}</section><section class="admin-travel-section" aria-label="Customer open threads" data-customer-section="threads"><h2>Open threads</h2>${renderThreadsList(customer.openThreads, 'customer-manager')}</section><section class="admin-travel-section" aria-label="Disclosed facts" data-customer-section="disclosed"><h2>Disclosed facts</h2>${disclosedMarkup}</section><section class="admin-travel-section" aria-label="Gripes" data-customer-section="gripes"><h2>Gripes &amp; pushback</h2>${gripesMarkup}</section><section class="admin-travel-section" aria-label="Sentiment" data-customer-section="sentiment"><h2>Sentiment</h2>${sentimentFacts ? `<dl class="admin-travel-facts" data-customer-sentiment="1">${sentimentFacts}</dl>` : '<p class="admin-empty">No sentiment recorded.</p>'}</section></article>`;
  }

  function conversationManagersBody(turnEntry, fallbackApp, fallbackCustomer, panel) {
    const turnNumber = turnEntry?.turn ?? fallbackApp?.turn ?? fallbackCustomer?.turn ?? 1;
    const appState = turnEntry ? turnEntry.appManager : fallbackApp;
    const customerState = turnEntry ? turnEntry.customerManager : fallbackCustomer;
    const servedGoal = turnEntry?.activeGoalId || customerState?.activeGoalId || appState?.activeGoalId || '';
    const preview = turnEntry?.message
      ? `<p class="admin-conv-preview" data-conversation-turn-preview="1"><strong>Turn ${safe(turnNumber)}:</strong> ${safe(turnEntry.message)}${servedGoal ? ` <span class="admin-travel-pill" data-conversation-served-goal="${safe(servedGoal)}">Goal: ${safe(servedGoal)}</span>` : ''}</p>`
      : (servedGoal ? `<p class="admin-conv-preview" data-conversation-turn-preview="1"><span class="admin-travel-pill" data-conversation-served-goal="${safe(servedGoal)}">Goal: ${safe(servedGoal)}</span></p>` : '');
    return `${preview}<div class="admin-conversation-toggle" role="group" aria-label="Conversation manager panels" data-conversation-panel-toggle="1"><button type="button" data-conversation-panel="both" aria-pressed="${panel === 'both'}">Both</button><button type="button" data-conversation-panel="app" aria-pressed="${panel === 'app'}">App</button><button type="button" data-conversation-panel="customer" aria-pressed="${panel === 'customer'}">Customer</button></div><div class="admin-conversation-grid" data-conversation-grid="1" data-conversation-panel-mode="${safe(panel)}"><div class="admin-conversation-col admin-conversation-col-app" data-conversation-col="app">${appConversationCard(appState, turnNumber)}</div><div class="admin-conversation-col admin-conversation-col-customer" data-conversation-col="customer">${customerConversationCard(customerState, turnNumber)}</div></div>`;
  }

  function conversationManagersView(vac) {
    const result = state.travelSummaries.get(vac.tripId);
    if (!result) return '<section class="admin-conversation" data-admin-view="conversation" aria-label="Conversation"><p class="admin-empty" role="status">Loading Conversation…</p></section>';
    if (result.failed) return '<section class="admin-conversation" data-admin-view="conversation" aria-label="Conversation"><p class="admin-empty" role="status">Conversation could not be loaded.</p></section>';
    const cm = result.conversationManagers || { app: null, customer: null, turns: [] };
    const turns = Array.isArray(cm.turns) ? cm.turns : [];
    if (!turns.length && !cm.app && !cm.customer) {
      return '<section class="admin-conversation" data-admin-view="conversation" aria-label="Conversation"><p class="admin-empty" role="status" data-conversation-empty="1">No Conversation Manager snapshots are stored for this vacation yet.</p></section>';
    }
    const chosen = turns.findIndex((row) => row.turn === state.conversationTurn);
    const index = turns.length ? (chosen < 0 ? turns.length - 1 : chosen) : -1;
    const active = index >= 0 ? turns[index] : null;
    const panel = state.conversationPanel || 'both';
    const scrubber = turns.length
      ? `<div class="admin-travel-scrubber" data-conversation-scrubber="1">
          <label for="adminConversationTurn">Turn</label>
          <button type="button" data-conversation-step="-1" aria-label="Previous turn"${index === 0 ? ' disabled' : ''}>${chevron}</button>
          <input id="adminConversationTurn" type="range" min="1" max="${turns.length}" value="${index + 1}" aria-valuetext="${active.turn} of ${turns.length}"${turns.length === 1 ? ' disabled' : ''}>
          <button type="button" data-conversation-step="1" aria-label="Next turn"${index === turns.length - 1 ? ' disabled' : ''}>${chevron}</button>
          <output for="adminConversationTurn">${active.turn} / ${turns.length}</output>
        </div>`
      : '';
    return `<section class="admin-conversation" data-admin-view="conversation" data-conversation-managers="1" aria-label="Conversation">${scrubber}<div data-conversation-snapshot="${safe(active?.turn ?? '')}">${conversationManagersBody(active, cm.app, cm.customer, panel)}</div></section>`;
  }

  function selectConversationTurn(control, position) {
    const result = state.travelSummaries.get(viewTrip());
    const cm = result?.conversationManagers || { app: null, customer: null, turns: [] };
    const turns = Array.isArray(cm.turns) ? cm.turns : [];
    const active = turns[position - 1];
    if (!active) return;
    state.conversationTurn = active.turn;
    control.value = position;
    control.setAttribute('aria-valuetext', `${active.turn} of ${turns.length}`);
    const view = control.closest('.admin-conversation');
    view.querySelector('[data-conversation-step="-1"]').disabled = position === 1;
    view.querySelector('[data-conversation-step="1"]').disabled = position === turns.length;
    view.querySelector('output').textContent = `${active.turn} / ${turns.length}`;
    const content = view.querySelector('[data-conversation-snapshot]');
    content.dataset.conversationSnapshot = String(active.turn);
    content.innerHTML = conversationManagersBody(active, cm.app, cm.customer, state.conversationPanel || 'both');
  }

  function customerManagerPanel(cm, turnNumber) {
    if (!cm || typeof cm !== 'object') {
      return `<article class="admin-travel-revision admin-customer-manager" data-customer-manager-panel="1" aria-label="Customer Conversation Manager"><header class="admin-travel-revision-head"><div class="admin-travel-revision-title-wrap"><h2 data-cm-title>Customer Conversation Manager</h2><div class="admin-travel-meta"><span class="admin-travel-pill">t<span data-cm-turn>${safe(turnNumber)}</span></span></div></div></header><p class="admin-empty" role="status" data-customer-manager-empty="1">No customer manager snapshot was stored for this turn.</p></article>`;
    }
    const mode = String(cm.mode || 'planning');
    const sent = cm.sentiment && typeof cm.sentiment === 'object' ? cm.sentiment : {};
    const rawScoreVal = sent.frustration_score ?? sent.score;
    const score = Number(rawScoreVal);
    const hasScore = rawScoreVal != null && Number.isFinite(score);
    const mood = String(sent.current || sent.label || '');
    const trend = String(sent.trend || '');
    const focus = cm.active_focus && typeof cm.active_focus === 'object'
      ? cm.active_focus
      : (cm.activeGoalId || cm.activeLabel ? { id: cm.activeGoalId || '', label: cm.activeLabel || cm.activeGoalId || '', reason: '' } : null);
    const goals = Array.isArray(cm.goals) ? cm.goals : [];
    const gs = cm.goal_summary && typeof cm.goal_summary === 'object' ? cm.goal_summary : null;
    const disclosed = Array.isArray(cm.disclosed_facts)
      ? cm.disclosed_facts
      : normalizeKvEntries(cm.disclosedFacts).map(([k, v]) => (k ? `${k}: ${v}` : v));
    const stillPrivate = Array.isArray(cm.still_private_facts)
      ? cm.still_private_facts
      : normalizeKvEntries(cm.privateFacts).map(([k, v]) => (k ? `${k}: ${v}` : v));
    const unconfirmed = Array.isArray(cm.unconfirmed_names) ? cm.unconfirmed_names : [];
    const openComplaints = Array.isArray(cm.open_complaints) ? cm.open_complaints : [];
    const unresolvedGripes = Array.isArray(cm.unresolved_gripes) ? cm.unresolved_gripes : [];
    const genericGripes = [...(Array.isArray(cm.gripes) ? cm.gripes : []), ...(Array.isArray(cm.pushback) ? cm.pushback : [])]
      .map((item) => (typeof item === 'string' ? item : item?.topic || item?.label || ''))
      .filter(Boolean);
    const retryCap = Number(cm.complaint_retry_cap);
    const hasRetryCap = cm.complaint_retry_cap != null && Number.isFinite(retryCap);
    const meta = `<div class="admin-travel-meta"><span class="admin-travel-pill">t<span data-cm-turn>${safe(cm.turn ?? turnNumber)}</span></span><span class="admin-travel-pill admin-cm-mode" data-cm-mode="${safe(mode)}">${safe(mode)}</span>${cm.mode_reason ? `<span class="admin-travel-pill" data-cm-mode-reason>${safe(cm.mode_reason)}</span>` : ''}${mood ? `<span class="admin-travel-pill admin-cm-sentiment" data-cm-sentiment="${safe(mood)}">${safe(mood)}${hasScore ? ` ${safe(score)}/10` : ''}</span>` : ''}</div>`;
    const focusMarkup = focus && (focus.label || focus.id)
      ? `<dl class="admin-travel-facts" data-cm-focus><div><dt>Focus</dt><dd><strong data-cm-focus-label>${safe(focus.label || focus.id)}</strong>${focus.reason ? ` — <span data-cm-focus-reason>${safe(focus.reason)}</span>` : ''}</dd></div></dl>`
      : '';
    const goalsMarkup = goals.length
      ? `<ul class="admin-travel-list" data-cm-goals>${goals.map((goal) => `<li class="admin-travel-row admin-cm-goal" data-cm-goal="${safe(goal.id)}" data-cm-goal-status="${safe(goal.status)}"><span class="admin-travel-pill admin-cm-goal-status" data-cm-goal-status-label>${safe(goal.status)}</span><span class="admin-travel-row-primary"><strong data-cm-goal-label>${safe(goal.label || goal.id)}</strong>${goal.evidence ? ` · <span data-cm-goal-evidence>${safe(goal.evidence)}</span>` : ''}</span></li>`).join('')}</ul>`
      : '<p class="admin-empty" data-cm-goals-empty="1">No goals recorded.</p>';
    const disclosedMarkup = disclosed.length
      ? `<ul class="admin-travel-list" data-cm-disclosed>${disclosed.map((fact) => `<li class="admin-travel-row"><span class="admin-travel-row-primary" data-cm-disclosed-fact>${safe(fact)}</span></li>`).join('')}</ul>`
      : '<p class="admin-empty" data-cm-disclosed-empty="1">None disclosed yet.</p>';
    const privateMarkup = stillPrivate.length
      ? `<ul class="admin-travel-list" data-cm-private>${stillPrivate.map((fact) => `<li class="admin-travel-row"><span class="admin-travel-row-primary" data-cm-private-fact>${safe(fact)}</span></li>`).join('')}</ul>`
      : '<p class="admin-empty" data-cm-private-empty="1">None private.</p>';
    const unconfirmedMarkup = unconfirmed.length
      ? `<div class="admin-travel-sub" data-cm-unconfirmed><h3>Unconfirmed names</h3><ul class="admin-travel-list">${unconfirmed.map((name) => `<li class="admin-travel-row"><span class="admin-travel-pill admin-cm-warn" data-cm-unconfirmed-name>${safe(name)}</span></li>`).join('')}</ul></div>`
      : '';
    const openMarkup = openComplaints.length
      ? `<div class="admin-travel-sub" data-cm-open-complaints><h3>Open complaints</h3><ul class="admin-travel-list">${openComplaints.map((item) => `<li class="admin-travel-row" data-cm-complaint><span class="admin-travel-row-primary" data-cm-complaint-topic>${safe(item.topic)}</span><span class="admin-travel-pill" data-cm-retry-count>${safe(item.attempts ?? 0)}/${safe(item.max_retries ?? (hasRetryCap ? retryCap : 0))}</span>${item.action ? `<span class="admin-travel-pill" data-cm-complaint-action>${safe(item.action)}</span>` : ''}</li>`).join('')}</ul></div>`
      : '';
    const unresolvedMarkup = unresolvedGripes.length
      ? `<div class="admin-travel-sub" data-cm-unresolved-gripes><h3>Capped gripes</h3><ul class="admin-travel-list">${unresolvedGripes.map((item) => `<li class="admin-travel-row" data-cm-gripe><span class="admin-travel-row-primary" data-cm-gripe-topic>${safe(item.topic)}</span><span class="admin-travel-pill admin-cm-warn" data-cm-gripe-count>capped ${safe(item.attempts ?? 0)}/${safe(item.max_retries ?? (hasRetryCap ? retryCap : 0))}</span></li>`).join('')}</ul></div>`
      : '';
    const genericGripesMarkup = genericGripes.length && !openComplaints.length && !unresolvedGripes.length
      ? `<div class="admin-travel-sub" data-cm-generic-gripes><h3>Gripes</h3><ul class="admin-travel-list">${[...new Set(genericGripes)].map((text) => `<li class="admin-travel-row"><span class="admin-travel-row-primary">${safe(text)}</span></li>`).join('')}</ul></div>`
      : '';
    const gripesBody = openMarkup || unresolvedMarkup || genericGripesMarkup
      ? `${openMarkup}${unresolvedMarkup}${genericGripesMarkup}`
      : '<p class="admin-empty" data-cm-gripes-empty="1">No open gripes.</p>';
    const sentimentFacts = [
      mood ? `<div><dt>Mood</dt><dd data-cm-sentiment-current>${safe(mood)}</dd></div>` : '',
      hasScore ? `<div><dt>Score</dt><dd data-cm-sentiment-score>${safe(score)} / 10</dd></div>` : '',
      trend ? `<div><dt>Trend</dt><dd data-cm-sentiment-trend>${safe(trend)}</dd></div>` : '',
    ].filter(Boolean).join('');
    const sentimentLog = Array.isArray(sent.log) && sent.log.length
      ? `<details class="admin-cm-details"><summary>Sentiment log (${safe(sent.log.length)})</summary><ul class="admin-travel-list admin-cm-log">${sent.log.map((entry) => `<li class="admin-travel-row"><span class="admin-travel-pill">t${safe(entry.turn)}</span><span class="admin-travel-pill">${safe(entry.sentiment)} ${safe(entry.frustration_score)}/10</span><span class="admin-travel-row-primary">${safe(entry.reason)}</span></li>`).join('')}</ul></details>`
      : '';
    return `<article class="admin-travel-revision admin-customer-manager" data-customer-manager-panel="1" aria-label="Customer Conversation Manager"><header class="admin-travel-revision-head"><div class="admin-travel-revision-title-wrap"><h2 data-cm-title>Customer Conversation Manager</h2>${meta}</div></header>${focusMarkup}<section class="admin-travel-section" aria-label="Goal checklist" data-cm-section="goals"><h2>Goal checklist${gs ? ` <span class="admin-travel-pill" data-cm-goal-summary>${safe(gs.satisfied ?? 0)}/${safe(gs.total ?? goals.length)}</span>` : ''}</h2>${goalsMarkup}</section><section class="admin-travel-section" aria-label="Disclosed vs. private facts" data-cm-section="facts"><h2>Disclosed vs. private facts</h2><div class="admin-travel-sub"><h3>Disclosed</h3>${disclosedMarkup}</div><div class="admin-travel-sub"><h3>Still private</h3>${privateMarkup}</div>${unconfirmedMarkup}</section><section class="admin-travel-section" aria-label="Open gripes and retries" data-cm-section="gripes"><h2>Open gripes &amp; retries${hasRetryCap ? ` <span class="admin-travel-pill" data-cm-retry-cap>cap ${safe(retryCap)}</span>` : ''}</h2>${gripesBody}</section><section class="admin-travel-section" aria-label="Sentiment" data-cm-section="sentiment"><h2>Sentiment</h2>${sentimentFacts ? `<dl class="admin-travel-facts" data-cm-sentiment-facts>${sentimentFacts}</dl>` : '<p class="admin-empty">No sentiment recorded.</p>'}${sentimentLog}</section><details class="admin-cm-details"><summary>Stored JSON for turn ${safe(cm.turn ?? turnNumber)}</summary><pre class="admin-travel-json" data-cm-json>${safe(JSON.stringify(cm, null, 2))}</pre></details></article>`;
  }

  function travelSummaryContent(snapshot, capabilities, customerManagerSnapshots) {
    const conversation = snapshot.conversationState;
    const appSummary = travelSummaryRevision(snapshot.tripState)
      + travelSummaryCapabilities(snapshot.tripState?.capabilities || capabilities)
      + (conversation ? `<section class="admin-travel-conversation" aria-label="Conversation management"><h2>Conversation management</h2><details><summary>Stored JSON for turn ${safe(snapshot.turnNumber)}</summary><pre class="admin-travel-json" data-conversation-json>${safe(JSON.stringify(conversation, null, 2))}</pre></details></section>` : '')
      + travelSummaryRules(snapshot);
    if (!Array.isArray(customerManagerSnapshots) || !customerManagerSnapshots.length) return appSummary;
    const panel = state.travelSummaryPanel || 'both';
    const cm = customerManagerForTurn(customerManagerSnapshots, snapshot);
    return `<div class="admin-travel-panel-toggle" role="group" aria-label="Comparison panels" data-travel-panel-toggle="1"><button type="button" data-travel-panel="both" aria-pressed="${panel === 'both'}">Both</button><button type="button" data-travel-panel="app" aria-pressed="${panel === 'app'}">App</button><button type="button" data-travel-panel="customer" aria-pressed="${panel === 'customer'}">Customer</button></div><div class="admin-travel-compare" data-travel-compare="1" data-travel-panel-mode="${safe(panel)}"><div class="admin-travel-col admin-travel-col-app" data-travel-col="app">${appSummary}</div><div class="admin-travel-col admin-travel-col-customer" data-travel-col="customer">${customerManagerPanel(cm, snapshot.turnNumber)}</div></div>`;
  }

  function travelTiming(timing) {
    if (!timing) return '';
    const ms = (value) => Number.isFinite(value) ? `${value.toLocaleString()} ms` : 'Unavailable';
    const items = Object.entries(timing.itemsByType || {});
    const counts = items.length ? items.map(([type, count]) => `${safe(type.replaceAll('_', ' '))} ${safe(count)}`).join(', ')
      : timing.itemsByType ? '0' : 'Unavailable';
    const turns = timing.turns.map(({ turnNumber, customerMs, appMs }) =>
      `<tr><th scope="row">${safe(turnNumber)}</th><td>${ms(customerMs)}</td><td>${ms(appMs)}</td></tr>`).join('');
    return `<section class="admin-travel-section admin-travel-timing" aria-label="Timing summary"><h2>Timing summary</h2>
      <dl class="admin-travel-facts"><div><dt>Time to build</dt><dd>${ms(timing.timeToBuildMs)}${timing.buildTurn ? ` (turn ${safe(timing.buildTurn)})` : ''}</dd></div>
      <div><dt>Build duration</dt><dd>${ms(timing.buildDurationMs)}</dd></div>
      <div><dt>Total wall time</dt><dd>${ms(timing.totalWallMs)}</dd></div>
      <div><dt>Build items by type</dt><dd>${counts}</dd></div></dl>
      ${turns ? `<details><summary>Per-turn latency</summary><table aria-label="Per-turn latency"><thead><tr><th scope="col">Turn</th><th scope="col">Customer</th><th scope="col">App</th></tr></thead><tbody>${turns}</tbody></table></details>` : ''}</section>`;
  }

  function travelSummary(vac) {
    const result = state.travelSummaries.get(vac.tripId);
    if (!result) return '<p class="admin-empty" role="status">Loading Vacation Summary…</p>';
    if (result.failed) return '<p class="admin-empty" role="status">Vacation Summary could not be loaded.</p>';
    const { snapshots, capabilities, timing, customerManagerSnapshots } = result;
    const hasCustomerManager = Array.isArray(customerManagerSnapshots) && customerManagerSnapshots.length > 0;
    if (!snapshots.length) {
      return `<section class="admin-travel" aria-label="Vacation Summary"><p class="admin-empty" role="status">No customer turns recorded for this vacation.</p>${travelSummaryCapabilities(capabilities)}${travelTiming(timing)}</section>`;
    }
    const chosen = snapshots.findIndex(({ turnId }) => turnId === state.travelSummaryTurn);
    const index = chosen < 0 ? snapshots.length - 1 : chosen;
    const snapshot = snapshots[index];
    return `<section class="admin-travel${hasCustomerManager ? ' admin-travel-has-customer-manager' : ''}" aria-label="Vacation Summary">
      <div class="admin-travel-scrubber">
        <label for="adminTravelTurn">Turn</label>
        <button type="button" data-travel-step="-1" aria-label="Previous turn"${index === 0 ? ' disabled' : ''}>${chevron}</button>
        <input id="adminTravelTurn" type="range" min="1" max="${snapshots.length}" value="${index + 1}" aria-valuetext="${snapshot.turnNumber} of ${snapshots.length}"${snapshots.length === 1 ? ' disabled' : ''}>
        <button type="button" data-travel-step="1" aria-label="Next turn"${index === snapshots.length - 1 ? ' disabled' : ''}>${chevron}</button>
        <output for="adminTravelTurn">${snapshot.turnNumber} / ${snapshots.length}</output>
      </div>
      <div data-travel-snapshot="${safe(snapshot.turnId)}">${travelSummaryContent(snapshot, capabilities, customerManagerSnapshots)}</div>
      ${travelTiming(timing)}
    </section>`;
  }

  function selectTravelSummaryTurn(control, position) {
    const { snapshots, capabilities, customerManagerSnapshots } = state.travelSummaries.get(viewTrip());
    const snapshot = snapshots[position - 1];
    if (!snapshot) return;
    state.travelSummaryTurn = snapshot.turnId;
    control.value = position;
    control.setAttribute('aria-valuetext', `${snapshot.turnNumber} of ${snapshots.length}`);
    const view = control.closest('.admin-travel');
    view.querySelector('[data-travel-step="-1"]').disabled = position === 1;
    view.querySelector('[data-travel-step="1"]').disabled = position === snapshots.length;
    view.querySelector('output').textContent = `${snapshot.turnNumber} / ${snapshots.length}`;
    const content = view.querySelector('[data-travel-snapshot]');
    content.dataset.travelSnapshot = snapshot.turnId;
    content.innerHTML = travelSummaryContent(snapshot, capabilities, customerManagerSnapshots);
  }

  function scrubTravelSummary({ target: control }) {
    if (control.id === 'adminTravelTurn') selectTravelSummaryTurn(control, control.valueAsNumber);
    else if (control.id === 'adminConversationTurn') selectConversationTurn(control, control.valueAsNumber);
  }

  function onboarding(vac, artifacts) {
    const sessions = vac.onboarding || [];
    const replay = sessions.length ? `<div class="admin-replay" data-onboarding-replay aria-label="Onboarding replay">${sessions.map((session) => `<section>
      <h3>${safe(session.currentStep?.replaceAll('_', ' ') || 'Onboarding')}</h3><p>${safe(session.status?.replaceAll('_', ' '))}</p>
      <ol>${session.events.map((event) => `<li><span>${safe(event.label)}</span> <time datetime="${safe(event.at)}">${safe(new Date(event.at).toLocaleString())}</time></li>`).join('')}</ol>
    </section>`).join('')}</div>` : '';
    if (!artifacts) return replay + '<p class="admin-empty">Loading onboarding captures…</p>';
    if (artifacts.failed) return replay + '<p class="admin-empty" role="status">Onboarding captures could not be loaded.</p>';
    const shots = artifacts.onboardingCaptures || [];
    const harnessRun = String(vac.harnessTag || '').trim();
    if (!shots.length && harnessRun) {
      return `${replay}<p class="admin-error" role="alert" data-onboarding-missing="1" data-harness-run="${safe(harnessRun)}">Onboarding captures missing for this run <strong>${safe(harnessRun)}</strong>.</p>`;
    }
    if (!shots.length) return replay || '<p class="admin-empty">No onboarding is stored for this vacation yet.</p>';
    const guests = new Map();
    for (const shot of shots) {
      const key = `${shot.role}/${shot.guest}`;
      if (!guests.has(key)) guests.set(key, []);
      guests.get(key).push(shot);
    }
    const groups = [...guests.values()];
    const sections = groups.map((group) => {
      const { role, roleLabel } = group[0];
      const sameRole = groups.filter(([shot]) => shot.role === role);
      const label = sameRole.length > 1 ? `${roleLabel} ${sameRole.indexOf(group) + 1}` : roleLabel;
      const figures = group.map(({ artifact, title, screen, width, vacationId }) => `<figure data-onboarding-stage="${safe(screen)}"
        data-onboarding-role="${safe(role)}" data-vacation-id="${safe(vacationId)}" data-capture-width="${safe(width)}">
        <figcaption>${safe(title)} · ${safe(width)} px</figcaption><img src="/api/admin/${artifactsPath(vac.tripId)}/${encodeURIComponent(artifact)}"
          alt="${safe(`${label} ${title}`)}" width="${safe(width)}" height="844" loading="lazy"></figure>`).join('');
      return `<section aria-label="${safe(label)}"><h3 class="admin-replay">${safe(label)}</h3><div class="admin-captures">${figures}</div></section>`;
    });
    return replay + sections.join('');
  }

  function captures(vac, artifacts) {
    if (!artifacts) return '<p class="admin-empty">Loading captures…</p>';
    if (artifacts.failed) return '<p class="admin-empty" role="status">Captures could not be loaded.</p>';
    if (!artifacts.turns.length) return '<p class="admin-empty">No captures</p>';
    return `<div class="admin-captures">${artifacts.turns.map((turn) =>
      `<figure><figcaption>Turn ${turn}</figcaption><img src="/api/admin/${artifactsPath(vac.tripId)}/turn-${turn}" alt="Chat after customer turn ${turn}" data-capture-turn="${turn}" width="390" height="844" loading="lazy"></figure>`).join('')}</div>`;
  }

  function sitePane() {
    if (state.view === 'feedback-all') {
      return `<div class="site-pane" id="sitePane" data-kind="feedback-all">${feedbackRollupView()}</div>`;
    }
    if (state.view === 'all') return `<div class="site-pane" id="sitePane" data-kind="customers">${customerList()}</div>`;
    const vac = state.details.get(viewTrip());
    return `<div class="site-pane admin-vacation" id="sitePane" data-kind="${state.view}" data-run="${safe(vac.tripId)}" data-admin-views-missing="${safe(adminViewsMissing(vac).join(','))}"><div class="admin-view-panel">${viewContent(vac)}</div></div>`;
  }

  function adminViewsMissing(vac) {
    const missing = [];
    if (!Array.isArray(vac?.turns)) missing.push('dialog');
    const stored = state.travelSummaries.get(vac?.tripId);
    if (!stored || stored.failed || !Array.isArray(stored.snapshots)) missing.push('turns');
    return missing;
  }

  function markAdminViews(vac) {
    const pane = document.getElementById('sitePane');
    if (!pane || !vac || pane.dataset.run !== vac.tripId) return;
    pane.dataset.adminViewsMissing = adminViewsMissing(vac).join(',');
  }

  function viewContent(vac) {
    const renderView = {
      dialog, conversation: conversationManagersView, turns: conversationTurns, 'travel-summary': travelSummary, feedback: feedbackView, trip: vacationSite, keepsake,
      onboarding, captures, vacations: vacationList,
    }[state.view];
    return renderView(vac, state.artifacts.get(vac.tripId));
  }

  function renderGate(message = '') {
    root.innerHTML = `<main class="session-gate"><section class="gate-card">${brandLockup}<h1>Admin review</h1>${message ? `<p class="error" role="alert">${safe(message)}</p>` : '<p>Sign in to review customer vacations.</p>'}<form class="session-form" id="adminLogin"><input id="adminLoginInput" name="login" type="password" placeholder="Admin sign-in" autocomplete="current-password" required><button type="submit">Sign in</button></form></section></main>`;
    document.getElementById('adminLogin').addEventListener('submit', signIn);
  }

  function render() {
    const composer = customer() ? window.tsChatComposer.markup({ messageLabel: 'Admin message' }) : '';
    root.innerHTML = `<main class="app" data-admin="1"><header class="topbar" id="appHeader">${brandLockup}${switcher()}</header><section class="workspace" id="workspace">${sitePane()}<div class="splitter-row" id="splitterRow"><span class="splitter-track" id="splitterTrack" aria-hidden="true"></span><button class="splitter" id="splitter" type="button" aria-label="Resize review and chat panels"></button></div><section class="chat-pane" aria-label="Admin thread"><div class="messages" id="messages" data-screen="admin"></div>${composer}</section></section></main>`;
    document.title = 'Vacay Keepsake admin';
    lockReplay(document.getElementById('customerChatReplay'));
    bindCustomerList(document.getElementById('sitePane'));
    window.tsVacationAppChrome.bindSplitter();
    if (composer) {
      window.tsChatComposer.bind({ getState, onSubmit: adminSubmit });
      window.tsChatComposer.renderAttachments(state.attachments);
    }
    void refreshNotes();
  }

  function focusConfirmDialog() {
    const dialog = root.querySelector('[data-confirm-dialog]');
    if (dialog && !dialog.contains(document.activeElement)) {
      dialog.querySelector('[data-confirm-cancel]')?.focus();
    }
  }

  function handleClick(event) {
    if (event.target.matches('[data-confirm-backdrop]')) {
      if (!state.deleteBusy) {
        state.deleteConfirm = null;
        renderViewPane();
      }
      return;
    }
    const button = event.target.closest('button');
    if (!button) return;
    if (button.dataset.deleteRun || button.dataset.restoreRun) {
      event.stopPropagation();
      if (state.deleteBusy || state.opening || state.loadingCustomers) return;
      const id = button.dataset.deleteRun || button.dataset.restoreRun;
      state.listNotice = null;
      state.deleteConfirm = {
        id,
        name: button.dataset.runName || id,
        action: button.dataset.restoreRun ? 'restore' : 'delete',
      };
      renderViewPane();
      focusConfirmDialog();
    } else if (button.hasAttribute('data-confirm-cancel')) {
      event.stopPropagation();
      if (state.deleteBusy) return;
      state.deleteConfirm = null;
      renderViewPane();
    } else if (button.hasAttribute('data-confirm-accept')) {
      event.stopPropagation();
      void (state.deleteConfirm?.action === 'bulk-delete' ? submitBulkDeletion() : submitRunDeletion());
    } else if (button.dataset.removeOpened) {
      event.stopPropagation();
      void removeOpened(button.dataset.removeOpened);
    } else if (button.dataset.conversationPanel) {
      state.conversationPanel = button.dataset.conversationPanel;
      const view = button.closest('.admin-conversation');
      const grid = view?.querySelector('[data-conversation-grid]');
      if (grid) grid.dataset.conversationPanelMode = state.conversationPanel;
      view?.querySelectorAll('[data-conversation-panel]').forEach((btn) => {
        btn.setAttribute('aria-pressed', String(btn.dataset.conversationPanel === state.conversationPanel));
      });
    } else if (button.dataset.conversationStep) {
      if (button.disabled) return;
      const slider = button.parentElement.querySelector('#adminConversationTurn');
      selectConversationTurn(slider, slider.valueAsNumber + Number(button.dataset.conversationStep));
    } else if (button.dataset.travelPanel) {
      state.travelSummaryPanel = button.dataset.travelPanel;
      const view = button.closest('.admin-travel');
      const compare = view?.querySelector('[data-travel-compare]');
      if (compare) compare.dataset.travelPanelMode = state.travelSummaryPanel;
      view?.querySelectorAll('[data-travel-panel]').forEach((btn) => {
        btn.setAttribute('aria-pressed', String(btn.dataset.travelPanel === state.travelSummaryPanel));
      });
    } else if (button.dataset.travelStep) {
      if (button.disabled) return;
      const slider = button.parentElement.querySelector('#adminTravelTurn');
      selectTravelSummaryTurn(slider, slider.valueAsNumber + Number(button.dataset.travelStep));
    } else if (button.id === 'tripButton') {
      event.stopPropagation();
      const open = document.getElementById('vacationDropdown').classList.toggle('open');
      button.setAttribute('aria-expanded', String(open));
    } else if (button.dataset.view) {
      state.view = button.dataset.view;
      if (state.view === 'feedback-all') void loadFeedbackRollup();
      renderViewPane();
      if (state.view === 'travel-summary' || state.view === 'turns' || state.view === 'conversation') void loadTravelSummary(viewTrip());
      document.getElementById('tripButton').focus();
    } else if (button.dataset.tripId === 'all') showCustomer(null);
    else if (button.hasAttribute('data-clear-all')) void clearAll();
    else if (button.dataset.openAccount) void openVacation(button.dataset.openAccount);
    else if (button.dataset.openVacation) void openVacation(state.selection.key, button.dataset.openVacation);
  }

  function renderViewPane() {
    const pane = document.getElementById('sitePane');
    if (state.view === 'feedback-all' || state.view === 'all') {
      pane.dataset.kind = state.view;
      pane.dataset.run = '';
      pane.innerHTML = state.view === 'feedback-all' ? feedbackRollupView() : customerList();
      bindCustomerList(pane);
      replaceSwitcher();
      return;
    }
    const vac = state.details.get(viewTrip());
    pane.dataset.kind = state.view;
    pane.dataset.run = vac.tripId;
    pane.dataset.adminViewsMissing = adminViewsMissing(vac).join(',');
    pane.querySelector('.admin-view-panel').innerHTML = viewContent(vac);
    lockReplay(document.getElementById('customerChatReplay'));
    replaceSwitcher();
  }

  function renderNote(note, customerId) {
    const query = notesQuery(note.vacationId, customerId);
    const welcome = note.kind === 'welcome';
    const links = note.attachments.map((file, index) =>
      `<a href="/api/admin/notes/${safe(note.id)}/${index}${safe(query)}" download="${safe(file.name)}">${safe(file.name)}</a>`).join(' ');
    return `<article class="bubble admin-note${welcome ? '' : ' user'}" data-admin-note data-vacation-id="${safe(note.vacationId)}"${welcome ? ' data-admin-welcome' : ''}><small>${welcome ? 'Vacay Keepsake' : 'Admin'} · <time datetime="${safe(note.at)}">${safe(new Date(note.at).toLocaleString())}</time></small>${safe(note.text)}${links ? `<div class="admin-note-files">${links}</div>` : ''}</article>`;
  }

  async function refreshNotes() {
    const id = customer()?.id;
    const request = ++notesRequest;
    const result = await api(`notes${notesQuery(viewTrip(), id)}`).catch(() => null);
    if (request !== notesRequest) return;
    const pane = document.getElementById('messages');
    if (!pane) return;
    if (result?.res.ok) pane.innerHTML = result.data.notes.map((note) => renderNote(note, id)).join('');
    else pane.innerHTML = '<p class="admin-empty" role="status">Notes could not be loaded.</p>';
    pane.scrollTop = pane.scrollHeight;
  }

  function encodeFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve({ name: file.name, data: String(reader.result).split(',')[1] });
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  async function adminSubmit(event) {
    event.preventDefault();
    const textarea = document.getElementById('messageText');
    const text = textarea.value.trim();
    if (!customer() || state.sending || (!text && !state.attachments.length)) return;
    const key = state.selection.key;
    const customerId = customer().id == null ? null : String(customer().id);
    const vacationId = viewTrip();
    const files = state.attachments;
    const send = document.getElementById('sendButton');
    state.sending = true;
    send.disabled = true;
    try {
      if (files.reduce((sum, file) => sum + file.size, 0) > 3 * 1024 * 1024) throw new Error('The combined upload limit is 3 MB.');
      const attachments = await Promise.all(files.map(encodeFile));
      const { res, data } = await api('notes', json('POST', { customerId, vacationId, text, attachments }));
      if (!res.ok) throw new Error(data.error || 'Note could not be saved.');
      if (textarea.isConnected) {
        if (textarea.value.trim() === text) textarea.value = '';
        if (state.attachments === files) state.attachments = [];
        window.tsChatComposer.renderAttachments(state.attachments);
        window.tsChatComposer.resizeComposer(textarea);
        textarea.focus();
      }
      if (state.selection?.key === key) await refreshNotes();
    } catch (error) {
      if (textarea.isConnected) window.tsChatComposer.renderAttachments(files, error?.message || 'Note could not be saved.');
    } finally {
      state.sending = false;
      send.disabled = false;
    }
  }

  async function signIn(event) {
    event.preventDefault();
    const input = document.getElementById('adminLoginInput');
    const { res } = await api('session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login: input.value }) });
    input.value = '';
    if (res.status === 503) return renderGate('Admin sign-in is not configured here.');
    if (!res.ok) return renderGate('Sign-in failed.');
    return refresh();
  }

  function indexCustomers(groups) {
    state.customers.clear();
    for (const group of groups) {
      if (group.deletedAt) {
        const first = groupMembers(group)[0];
        const key = `deleted:${group.tripId}`;
        state.customers.set(key, {
          id: first?.id ?? null,
          name: group.label || first?.customer_label || group.destination || group.tripId,
          coupon: first?.test_coupon,
          vacations: [group],
        });
        continue;
      }
      for (const member of groupMembers(group)) {
        const key = accountKey(member, group.tripId);
        if (!state.customers.has(key)) {
          state.customers.set(key, { id: member.id, name: member.customer_label, coupon: member.test_coupon, vacations: [] });
        }
        state.customers.get(key).vacations.push(group);
      }
      if (state.opened.includes(group.tripId)) state.recent.add(accountKey(groupMembers(group)[0], group.tripId));
    }
  }

  function fetchCustomers(includeTest, includeDeleted = state.showDeleted) {
    const params = new URLSearchParams();
    if (includeTest) params.set('includeTest', '1');
    if (includeDeleted) params.set('deleted', '1');
    const qs = params.toString();
    return api(qs ? `customers?${qs}` : 'customers');
  }

  function updateCustomers(data) {
    state.opened = data.opened || [];
    state.hiddenTestCount = data.hiddenTestCount || 0;
    state.deletedCount = Number.isInteger(data.deletedCount)
      ? data.deletedCount
      : (Number.isInteger(data.counts?.deleted) ? data.counts.deleted : 0);
    indexCustomers(data.groups || []);
  }

  async function setTestCustomers(input) {
    if (state.opening || state.deleteBusy) {
      input.checked = state.showTestCustomers;
      return;
    }
    const includeTest = input.checked;
    const status = root.querySelector('[data-admin-customers-status]');
    status.hidden = true;
    state.listNotice = null;
    state.loadingCustomers = input.disabled = true;
    try {
      const { res, data } = await fetchCustomers(includeTest, state.showDeleted);
      if (res.status === 401) return renderGate();
      if (!res.ok) throw new Error('Customer list could not be loaded.');
      state.showTestCustomers = includeTest;
      try {
        sessionStorage.setItem(showTestCustomersKey, includeTest ? '1' : '0');
      } catch (storageError) {
        void storageError;
      }
      updateCustomers(data);
      showCustomer(null);
      root.querySelector('[data-admin-show-test]')?.focus();
    } catch {
      input.checked = state.showTestCustomers;
      status.textContent = 'Customer list could not be loaded.';
      status.hidden = false;
    } finally {
      state.loadingCustomers = input.disabled = false;
    }
  }

  async function setShowDeleted(input) {
    if (state.opening || state.deleteBusy) {
      input.checked = state.showDeleted;
      return;
    }
    const includeDeleted = input.checked;
    const status = root.querySelector('[data-admin-customers-status]');
    status.hidden = true;
    state.listNotice = null;
    state.loadingCustomers = input.disabled = true;
    try {
      const { res, data } = await fetchCustomers(state.showTestCustomers, includeDeleted);
      if (res.status === 401) return renderGate();
      if (!res.ok) throw new Error('Customer list could not be loaded.');
      state.showDeleted = includeDeleted;
      try {
        sessionStorage.setItem(showDeletedKey, includeDeleted ? '1' : '0');
      } catch (storageError) {
        void storageError;
      }
      updateCustomers(data);
      showCustomer(null);
      root.querySelector('[data-show-deleted]')?.focus();
    } catch {
      input.checked = state.showDeleted;
      status.textContent = 'Customer list could not be loaded.';
      status.hidden = false;
    } finally {
      state.loadingCustomers = input.disabled = false;
    }
  }

  async function submitRunDeletion() {
    const pending = state.deleteConfirm;
    if (!pending || state.deleteBusy) return;
    const action = pending.action === 'restore' ? 'restore' : 'delete';
    state.deleteBusy = true;
    state.listNotice = null;
    renderViewPane();
    try {
      const { res, data } = await api(`customers/${encodeURIComponent(pending.id)}/${action}`, { method: 'POST' });
      if (res.status === 401) {
        state.deleteConfirm = null;
        return renderGate();
      }
      if (!res.ok) {
        state.deleteConfirm = null;
        state.listNotice = { error: true, text: data.error || 'That run could not be updated.' };
        renderViewPane();
        return;
      }
      state.deleteConfirm = null;
      if (action === 'delete') {
        state.details.delete(pending.id);
        state.artifacts.delete(pending.id);
        state.travelSummaries.delete(pending.id);
        state.opened = Array.isArray(data.opened) ? data.opened : state.opened.filter((id) => id !== pending.id);
      }
      const list = await fetchCustomers(state.showTestCustomers, state.showDeleted);
      if (list.res.status === 401) return renderGate();
      if (list.res.ok) {
        updateCustomers(list.data);
        if (action === 'delete') {
          for (const key of [...state.recent]) {
            if (!state.customers.has(key)) state.recent.delete(key);
          }
        }
      }
      if (state.selection && state.view === 'vacations') {
        const account = state.customers.get(state.selection.key);
        if (account?.vacations.length && account.vacations.some((vac) => vac.tripId === state.selection.tripId)) {
          renderViewPane();
          return;
        }
      }
      showCustomer(null);
    } catch {
      state.deleteConfirm = null;
      state.listNotice = { error: true, text: 'That run could not be updated.' };
      renderViewPane();
    } finally {
      state.deleteBusy = false;
    }
  }

  function bindCustomerList(scope) {
    if (!bulkOn() || !scope?.querySelector('[data-admin-customers]')) return;
    controls.pruneSelectedIds(state.selected, [customerSection()]);
    controls.bindBulkSelect(scope, {
      selectedIds: state.selected,
      getSections: () => [customerSection()],
      isBusy: () => state.deleteBusy || state.opening || state.loadingCustomers,
      onBulkDelete: (section, ids) => {
        state.listNotice = null;
        state.deleteConfirm = { action: 'bulk-delete', ids };
        renderViewPane();
        focusConfirmDialog();
      },
    });
  }

  async function submitBulkDeletion() {
    const pending = state.deleteConfirm;
    if (!pending || state.deleteBusy) return;
    state.deleteBusy = true;
    state.listNotice = null;
    renderViewPane();
    const failed = [];
    try {
      for (const id of pending.ids) {
        const { res, data } = await api(`customers/${encodeURIComponent(id)}/delete`, { method: 'POST' });
        if (res.status === 401) {
          state.deleteConfirm = null;
          return renderGate();
        }
        if (!res.ok) {
          failed.push(id);
          continue;
        }
        state.selected.delete(id);
        state.details.delete(id);
        state.artifacts.delete(id);
        state.travelSummaries.delete(id);
        state.opened = Array.isArray(data.opened) ? data.opened : state.opened.filter((opened) => opened !== id);
      }
      state.deleteConfirm = null;
      if (failed.length) state.listNotice = { error: true, text: `${failed.length} of ${pending.ids.length} runs could not be deleted.` };
      const list = await fetchCustomers(state.showTestCustomers, state.showDeleted);
      if (list.res.status === 401) return renderGate();
      if (list.res.ok) {
        updateCustomers(list.data);
        for (const key of [...state.recent]) {
          if (!state.customers.has(key)) state.recent.delete(key);
        }
      }
    } catch {
      state.deleteConfirm = null;
      state.listNotice = { error: true, text: 'Those runs could not be updated.' };
    } finally {
      state.deleteBusy = false;
    }
    showCustomer(null);
  }

  async function removeOpened(tripId) {
    if (state.opening || state.loadingCustomers) return;
    const key = [...state.recent].find((k) => state.customers.get(k)?.vacations.some((vac) => vac.tripId === tripId));
    const ids = key ? state.customers.get(key).vacations.map((vac) => vac.tripId).filter((id) => state.opened.includes(id)) : [tripId];
    const { res, data } = await api(`customers/${encodeURIComponent(tripId)}/clear`, json('POST', { ids }));
    if (res.status === 401) return renderGate();
    if (!res.ok) return;
    state.opened = Array.isArray(data.opened) ? data.opened : controls.remainingOpenedAfterClear(state.opened, ids);
    if (key) state.recent.delete(key);
    for (const id of ids) {
      state.details.delete(id);
      state.artifacts.delete(id);
      state.travelSummaries.delete(id);
    }
    if (key && state.selection?.key === key) return showCustomer(null);
    replaceSwitcher();
    document.getElementById('vacationDropdown')?.classList.add('open');
    document.getElementById('tripButton')?.setAttribute('aria-expanded', 'true');
  }

  async function refresh() {
    const { res, data } = await fetchCustomers(state.showTestCustomers);
    if (res.status === 401) return renderGate();
    if (res.status === 503) return renderGate('Admin sign-in is not configured here.');
    if (!res.ok) return renderGate('Admin review is not available.');
    updateCustomers(data);
    if (await openLinkedVacation()) return;
    const selection = history.state?.vkAdminSelection;
    const finish = state.opened.includes(selection?.tripId)
      && state.customers.get(selection.key)?.vacations.some((vac) => vac.tripId === selection.tripId);
    if (finish) {
      const { res, data } = await api(`customers/${encodeURIComponent(selection.tripId)}`);
      if (res.ok && data.vacation) {
        state.details.set(selection.tripId, data.vacation);
        state.recent.add(selection.key);
        return showCustomer(selection);
      }
    }
    showCustomer(null);
  }

  async function openVacation(key, tripId = state.customers.get(key).vacations[0].tripId) {
    if (state.opening || state.loadingCustomers) return;
    state.opening = true;
    try {
      const { id } = state.customers.get(key);
      const { res, data } = await api(`customers/${encodeURIComponent(tripId)}/open${customerParam(id)}`, { method: 'POST' });
      if (res.status === 401) return renderGate();
      if (!res.ok || !data.vacation) throw new Error('Vacation could not be opened.');
      state.details.set(tripId, data.vacation);
      state.opened = data.opened || state.opened;
      state.recent.add(key);
      showCustomer({ key, tripId });
    } catch {
      document.getElementById('sitePane')?.insertAdjacentHTML('afterbegin', '<p class="admin-empty" role="status">Vacation could not be opened.</p>');
    } finally {
      state.opening = false;
    }
  }

  async function openLinkedVacation() {
    const params = new URLSearchParams(location.search);
    const id = params.get('vacationId');
    if (!id) return false;
    const { res, data } = await api(`customers/${encodeURIComponent(id)}`);
    if (!res.ok || !data.vacation) return false;
    const vacation = data.vacation;
    const member = vacation.customers?.[0] || { id: null, customer_label: vacation.label };
    const key = accountKey(member, vacation.tripId);
    if (!state.customers.has(key)) {
      state.customers.set(key, { id: member.id, name: member.customer_label || vacation.label || 'Vacation', vacations: [] });
    }
    const account = state.customers.get(key);
    if (!account.vacations.some((row) => row.tripId === vacation.tripId)) account.vacations.unshift(vacation);
    state.details.set(vacation.tripId, vacation);
    state.recent.add(key);
    const linkedView = params.get('view');
    showCustomer({ key, tripId: vacation.tripId }, linkedView === 'turns' || linkedView === 'conversation' ? linkedView : 'dialog');
    return true;
  }

  function showCustomer(selection, view) {
    const sameCustomer = selection && selection.key === state.selection?.key;
    if (!sameCustomer) {
      state.attachments = [];
      state.voiceArmed = false;
    }
    state.selection = selection;
    state.view = selection ? (view || 'dialog') : 'all';
    state.travelSummaryTurn = null;
    state.travelSummaryPanel = 'both';
    state.conversationTurn = null;
    state.conversationPanel = 'both';
    history.replaceState({ ...history.state, vkAdminSelection: selection }, '');
    if (sameCustomer) renderViewPane();
    else render();
    if (selection) {
      void loadArtifacts(selection.tripId);
      if (state.view === 'turns' || state.view === 'travel-summary' || state.view === 'conversation' || new URLSearchParams(location.search).get('vacationId') === selection.tripId) {
        void loadTravelSummary(selection.tripId);
      }
    }
  }

  async function loadArtifacts(id) {
    const result = await api(artifactsPath(id)).catch(() => null);
    const artifacts = result?.res.ok ? result.data : { failed: true };
    state.artifacts.set(id, artifacts);
    if (viewTrip() === id && ['dialog', 'turns', 'captures', 'keepsake', 'onboarding', 'feedback'].includes(state.view)) {
      const vac = state.details.get(id);
      document.querySelector('.admin-view-panel').innerHTML = viewContent(vac);
      lockReplay(document.getElementById('customerChatReplay'));
      replaceSwitcher();
    }
  }

  async function loadTravelSummary(id) {
    const result = await api(`${artifactsPath(id)}/vacation-summary`).catch(() => null);
    state.travelSummaries.set(id, result?.res.ok ? result.data : { failed: true });
    if (viewTrip() !== id) return;
    const vac = state.details.get(id);
    markAdminViews(vac);
    if (state.view === 'travel-summary' || state.view === 'turns' || state.view === 'conversation') {
      document.querySelector('.admin-view-panel').innerHTML = viewContent(vac);
    }
  }

  async function loadFeedbackRollup() {
    state.feedbackRollup = null;
    state.feedbackRollupFailed = false;
    const { res, data } = await api('feedback').catch(() => ({ res: { ok: false }, data: {} }));
    state.feedbackRollupFailed = !res.ok;
    state.feedbackRollup = res.ok ? (data.rows || []) : [];
    if (state.view === 'feedback-all') {
      const pane = document.getElementById('sitePane');
      if (pane?.dataset.kind === 'feedback-all') pane.innerHTML = feedbackRollupView();
    }
  }

  async function clearAll() {
    if (state.opening || state.loadingCustomers) return;
    const { res, data } = await api('clear-all', { method: 'POST' });
    if (res.status === 401) return renderGate();
    if (!res.ok) return;
    state.opened = data.opened || [];
    state.recent.clear();
    state.details.clear();
    state.artifacts.clear();
    state.travelSummaries.clear();
    showCustomer(null);
  }

  function replaceSwitcher() {
    const menu = document.getElementById('vacationDropdown');
    if (!menu) return;
    const open = menu.classList.contains('open');
    menu.outerHTML = switcher();
    if (!open) return;
    document.getElementById('vacationDropdown')?.classList.add('open');
    document.getElementById('tripButton')?.setAttribute('aria-expanded', 'true');
  }

  function closeMenu() {
    document.getElementById('vacationDropdown')?.classList.remove('open');
    document.getElementById('tripButton')?.setAttribute('aria-expanded', 'false');
  }

  document.addEventListener('click', closeMenu);
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (state.deleteConfirm && !state.deleteBusy) {
      state.deleteConfirm = null;
      renderViewPane();
      return;
    }
    if (!document.querySelector('#vacationDropdown.open')) return;
    closeMenu();
    document.getElementById('tripButton').focus();
  });

  return (mount, shell) => {
    root = mount;
    views = Array.isArray(shell?.views) ? shell.views : [];
    controls = shell?.controls || null;
    management = shell?.management || {};
    if (shell?.brandClass) root.classList.add(shell.brandClass);
    if (shell?.appId) root.dataset.adminApp = shell.appId;
    try {
      state.showTestCustomers = sessionStorage.getItem(showTestCustomersKey) === '1';
      state.showDeleted = sessionStorage.getItem(showDeletedKey) === '1';
    } catch {
      state.showTestCustomers = false;
      state.showDeleted = false;
    }
    root.addEventListener('click', handleClick);
    root.addEventListener('input', scrubTravelSummary);
    root.addEventListener('change', (event) => {
      if (event.target.matches('[data-admin-show-test]')) void setTestCustomers(event.target);
      else if (event.target.matches('[data-show-deleted]')) void setShowDeleted(event.target);
    });
    return refresh().catch((error) => {
      console.error(error);
      renderGate('Admin review could not load.');
    });
  };
})();
