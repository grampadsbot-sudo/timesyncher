// Helpers for the per-customer × on the Admin Switch view dropdown.
// Removing a customer only drops ids from the session opened list.

export function openedRemoveAriaLabel(business) {
  const name = String(business || '').trim() || 'Customer';
  return `Remove ${name} from dropdown`;
}

export function openedRemoveButtonHtml({ runId, business, esc }) {
  const escape = typeof esc === 'function' ? esc : (value) => String(value ?? '');
  const id = String(runId || '');
  const label = openedRemoveAriaLabel(business);
  return `<button class="admin-switch-group-remove" type="button" data-remove-opened="${escape(id)}" aria-label="${escape(label)}">&times;</button>`;
}

export function clearOpenedPath(runId) {
  return `/api/admin/customers/${encodeURIComponent(String(runId || ''))}/clear`;
}

export function openedIdsForGroup({ opened, group, runForId, pairGroupKey }) {
  const openedIds = Array.isArray(opened) ? opened.filter(Boolean) : [];
  if (!group) return [];
  const memberIds = new Set((group.members || []).map((item) => item?.id).filter(Boolean));
  if (group.activeRun?.id) memberIds.add(group.activeRun.id);
  return openedIds.filter((id) => {
    if (memberIds.has(id)) return true;
    const run = typeof runForId === 'function' ? runForId(id) : null;
    return Boolean(run && typeof pairGroupKey === 'function' && pairGroupKey(run) === group.key);
  });
}

export function remainingOpenedAfterClear(opened, removedIds) {
  const drop = new Set(removedIds || []);
  return (Array.isArray(opened) ? opened : []).filter((id) => !drop.has(id));
}

export function mergeOpenedFromPoll({ current, server, removedIds }) {
  const blocked = removedIds instanceof Set ? removedIds : new Set(removedIds || []);
  const merged = [...new Set([...(current || []), ...(server || [])])];
  return merged.filter((id) => id && !blocked.has(id));
}

export function forgetReopenedIds(removedIds, openedIds) {
  if (!(removedIds instanceof Set)) return removedIds;
  for (const id of openedIds || []) removedIds.delete(id);
  return removedIds;
}

export function groupContainsRun(group, runId) {
  if (!group || !runId) return false;
  if (group.activeRun?.id === runId) return true;
  return (group.members || []).some((item) => item?.id === runId);
}

export function findOpenedGroupForRun(groups, runId, run, pairGroupKey) {
  const list = Array.isArray(groups) ? groups : [];
  const direct = list.find((group) => groupContainsRun(group, runId));
  if (direct) return direct;
  if (run && typeof pairGroupKey === 'function') {
    const key = pairGroupKey(run);
    return list.find((group) => group.key === key) || null;
  }
  return null;
}

export function nextGroupAfterRemoval(groups, removedKey) {
  const list = Array.isArray(groups) ? groups : [];
  const idx = list.findIndex((group) => group.key === removedKey);
  if (idx === -1) return list[0] || null;
  return list[idx + 1] || list[idx - 1] || null;
}

export function dropGroupUiState(maps, groupKey) {
  if (!groupKey) return;
  for (const map of maps || []) {
    if (map && typeof map.delete === 'function') map.delete(groupKey);
  }
}

export function fallbackKindAfterRemoval(kind) {
  const current = String(kind || '');
  if (!current || current === 'all' || current === 'campaign' || current === 'compare') return 'answers';
  return current;
}
