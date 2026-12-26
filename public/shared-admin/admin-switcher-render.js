// Shared Admin run-switcher markup: one group per opened customer run, listing
// the app's ordered sections (adminSwitcherSections from admin-app-config.js),
// with the per-customer close control and the paired-run Compare entry.
import { openedRemoveButtonHtml } from './admin-opened-remove.js';

export function switcherOptionHtml({ id, kind, label, on, esc }) {
  return `<button class="trip-option ${on ? 'active' : ''}" type="button" data-trip-id="${esc(id)}" data-view="${kind}" role="option" aria-selected="${on ? 'true' : 'false'}"><span></span><span class="trip-option-text"><b>${esc(label)}</b></span></button>`;
}

function groupMetaHtml(meta, esc) {
  const parts = [];
  if (meta.model) {
    parts.push(`<span class="admin-switch-group-model" data-active-run-model="${esc(meta.model)}">${esc(meta.model)}</span>`);
  }
  if (meta.timeOrId) {
    parts.push(`<span class="admin-switch-group-time" data-run-time="${esc(meta.timeOrId)}">${esc(meta.timeOrId)}</span>`);
  }
  return parts.length
    ? ` <span class="admin-switch-group-meta">${parts.join('<span class="admin-switch-group-sep" aria-hidden="true"> · </span>')}</span>`
    : '';
}

/**
 * group: { activeRun, paired, pairId, members }; meta: { business, model, timeOrId };
 * sections: [{ kind, label }] in switcher order; activeKind: the open view kind.
 */
export function switcherGroupHtml({ group, meta, sections, activeRunId, activeKind, esc, openedRemove = true }) {
  const run = group.activeRun;
  const matchesRun = run.id === activeRunId
    || (group.paired && group.members.some((m) => m.id === activeRunId));
  const item = (kind, label) => switcherOptionHtml({
    id: `${run.id}:${kind}`,
    kind,
    label,
    on: matchesRun && activeKind === kind,
    esc,
  });
  const groupAttrs = group.paired
    ? `data-run-group="${esc(run.id)}" data-pair-group="${esc(group.pairId)}" data-pair-runs="${esc(group.members.map((m) => m.id).join(','))}"`
    : `data-run-group="${esc(run.id)}"`;
  const closeHtml = openedRemove ? openedRemoveButtonHtml({ runId: run.id, business: meta.business, esc }) : '';
  const barInner = `<span class="admin-switch-group-copy"><span class="admin-switch-group-biz">${esc(meta.business)}</span>${groupMetaHtml(meta, esc)}</span>${closeHtml}`;
  const compareItem = group.paired ? item('compare', 'Compare runs') : '';
  return `<div class="admin-switch-group" ${groupAttrs}><p class="admin-switch-group-bar">${barInner}</p>${sections.map((s) => item(s.kind, s.label)).join('')}${compareItem}</div>`;
}
