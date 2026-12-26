// Per-section select-all and bulk soft-delete for the shared All Customers list.

const BULK_TRASH_ICON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6h14ZM10 11v6M14 11v6" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>';

export function bulkDeleteTitle(count) {
  const n = Number(count) || 0;
  return n === 1 ? 'Delete 1 customer?' : `Delete ${n} customers?`;
}

function selectableRuns(section) {
  return (section?.runs || []).filter((run) => run?.id && !run.deletedAt);
}

export function selectedIdsInSection(selectedIds, section) {
  const selected = selectedIds instanceof Set ? selectedIds : new Set(selectedIds || []);
  return selectableRuns(section).map((run) => run.id).filter((id) => selected.has(id));
}

export function sectionSelectionState(selectedIds, section) {
  const selectable = selectableRuns(section);
  const selected = selectedIdsInSection(selectedIds, section);
  const total = selectable.length;
  const count = selected.length;
  return {
    total,
    count,
    all: total > 0 && count === total,
    none: count === 0,
    partial: count > 0 && count < total,
    ids: selected,
  };
}

export function setSectionSelected(selectedIds, section, checked) {
  const next = selectedIds instanceof Set ? selectedIds : new Set(selectedIds || []);
  for (const run of selectableRuns(section)) {
    if (checked) next.add(run.id);
    else next.delete(run.id);
  }
  return next;
}

export function setRunSelected(selectedIds, id, checked) {
  const next = selectedIds instanceof Set ? selectedIds : new Set(selectedIds || []);
  if (!id) return next;
  if (checked) next.add(id);
  else next.delete(id);
  return next;
}

export function pruneSelectedIds(selectedIds, sections) {
  const next = selectedIds instanceof Set ? selectedIds : new Set(selectedIds || []);
  const live = new Set();
  for (const section of sections || []) {
    for (const run of selectableRuns(section)) live.add(run.id);
  }
  for (const id of [...next]) {
    if (!live.has(id)) next.delete(id);
  }
  return next;
}

function runSelectLabel(run) {
  return String(run?.business || run?.name || run?.id || 'customer');
}

export function rowSelectHtml(run, selectedIds, { busy = false, esc, sectionId = '' } = {}) {
  if (!run?.id || run.deletedAt) return '';
  const escape = typeof esc === 'function' ? esc : (value) => String(value ?? '');
  const checked = selectedIds instanceof Set ? selectedIds.has(run.id) : false;
  const label = runSelectLabel(run);
  return `<label class="admin-row-select"><input type="checkbox" data-select-run="${escape(run.id)}" data-section-id="${escape(sectionId)}" aria-label="Select ${escape(label)}"${checked ? ' checked' : ''}${busy ? ' disabled' : ''}></label>`;
}

export function sectionHeadHtml(section, selectedIds, { badgeHtml = '', busy = false, esc, trashIcon = BULK_TRASH_ICON } = {}) {
  const escape = typeof esc === 'function' ? esc : (value) => String(value ?? '');
  const title = String(section?.title || section?.id || 'section');
  const state = sectionSelectionState(selectedIds, section);
  const disabled = busy || state.none;
  const countBadge = state.count > 0
    ? `<span class="admin-section-bulk-count" data-section-selected-count="${state.count}">${state.count}</span>`
    : '';
  const titleAttr = state.count > 0 ? `Delete ${state.count} selected` : 'Delete selected';
  return `<div class="admin-section-head" data-section-head="${escape(section.id)}"><label class="admin-section-select"><input type="checkbox" data-select-all="${escape(section.id)}" aria-label="Select all in ${escape(title)}"${state.all ? ' checked' : ''}${busy || state.total === 0 ? ' disabled' : ''}></label><h2>${escape(title)}</h2>${badgeHtml}<button type="button" class="admin-run-action admin-run-action-delete admin-section-bulk-delete" data-bulk-delete="${escape(section.id)}" aria-label="Delete selected in ${escape(title)}" title="${escape(titleAttr)}"${disabled ? ' disabled' : ''}>${trashIcon}${countBadge}</button></div>`;
}

export function bulkDeleteConfirmHtml(pending, { busy = false, esc } = {}) {
  if (!pending || pending.action !== 'bulk-delete') return '';
  const escape = typeof esc === 'function' ? esc : (value) => String(value ?? '');
  const count = Array.isArray(pending.ids) ? pending.ids.length : Number(pending.count) || 0;
  const title = bulkDeleteTitle(count);
  const detail = 'This hides the selected runs from the admin lists. Their files stay, and you can restore them from Show deleted.';
  return `<div class="admin-confirm-backdrop" data-confirm-backdrop="1"><div class="admin-confirm" data-confirm-dialog="1" data-confirm-action="bulk-delete" data-bulk-delete-count="${count}" role="alertdialog" aria-modal="true" aria-labelledby="adminConfirmTitle"><h2 id="adminConfirmTitle">${escape(title)}</h2><p class="admin-meta">${escape(detail)}</p><div class="admin-confirm-actions"><button type="button" data-confirm-cancel${busy ? ' disabled' : ''}>Cancel</button><button type="button" data-confirm-accept${busy ? ' disabled' : ''}>Confirm Delete</button></div></div></div>`;
}

function syncBulkSelectUi(scope, selectedIds, sections) {
  if (!scope) return;
  for (const section of sections || []) {
    const state = sectionSelectionState(selectedIds, section);
    const box = scope.querySelector(`[data-select-all="${cssEscape(section.id)}"]`);
    if (box) {
      box.checked = state.all;
      box.indeterminate = state.partial;
      box.disabled = box.disabled || state.total === 0;
    }
    const trash = scope.querySelector(`[data-bulk-delete="${cssEscape(section.id)}"]`);
    if (trash) {
      trash.disabled = state.none || trash.hasAttribute('data-busy');
      trash.title = state.count > 0 ? `Delete ${state.count} selected` : 'Delete selected';
      let badge = trash.querySelector('[data-section-selected-count]');
      if (state.count > 0) {
        if (!badge) {
          badge = scope.ownerDocument.createElement('span');
          badge.className = 'admin-section-bulk-count';
          trash.appendChild(badge);
        }
        badge.dataset.sectionSelectedCount = String(state.count);
        badge.textContent = String(state.count);
      } else if (badge) {
        badge.remove();
      }
    }
    for (const run of selectableRuns(section)) {
      const rowBox = scope.querySelector(`[data-select-run="${cssEscape(run.id)}"]`);
      if (rowBox) rowBox.checked = selectedIds.has(run.id);
    }
  }
}

function cssEscape(value) {
  const raw = String(value ?? '');
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(raw);
  return raw.replace(/["\\]/g, '\\$&');
}

function findSection(sections, sectionId) {
  return (sections || []).find((section) => section.id === sectionId) || null;
}

export function bindBulkSelect(scope, {
  selectedIds,
  getSections,
  isBusy,
  onBulkDelete,
} = {}) {
  if (!scope || !(selectedIds instanceof Set)) return;
  const sections = () => (typeof getSections === 'function' ? getSections() : []);
  const busy = () => (typeof isBusy === 'function' ? isBusy() : false);

  scope.querySelectorAll('[data-select-all]').forEach((box) => {
    box.addEventListener('click', (event) => {
      event.stopPropagation();
    });
    box.addEventListener('change', (event) => {
      event.stopPropagation();
      if (busy()) {
        syncBulkSelectUi(scope, selectedIds, sections());
        return;
      }
      const section = findSection(sections(), box.dataset.selectAll);
      if (!section) return;
      setSectionSelected(selectedIds, section, box.checked);
      syncBulkSelectUi(scope, selectedIds, sections());
    });
  });

  scope.querySelectorAll('[data-select-run]').forEach((box) => {
    box.addEventListener('click', (event) => {
      event.stopPropagation();
    });
    box.addEventListener('change', (event) => {
      event.stopPropagation();
      if (busy()) {
        syncBulkSelectUi(scope, selectedIds, sections());
        return;
      }
      setRunSelected(selectedIds, box.dataset.selectRun, box.checked);
      syncBulkSelectUi(scope, selectedIds, sections());
    });
  });

  scope.querySelectorAll('.admin-row-select').forEach((label) => {
    label.addEventListener('click', (event) => {
      event.stopPropagation();
    });
  });

  scope.querySelectorAll('[data-bulk-delete]').forEach((btn) => {
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      event.preventDefault();
      if (busy() || btn.disabled) return;
      const section = findSection(sections(), btn.dataset.bulkDelete);
      if (!section) return;
      const ids = selectedIdsInSection(selectedIds, section);
      if (!ids.length) return;
      if (typeof onBulkDelete === 'function') onBulkDelete(section, ids);
    });
  });

  syncBulkSelectUi(scope, selectedIds, sections());
}
