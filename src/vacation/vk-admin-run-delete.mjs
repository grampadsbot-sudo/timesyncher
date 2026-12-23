const DELETION_PREFIX = 'deletions';
const RUN_ID_RE = /^[A-Za-z0-9_-]{1,120}$/;

function deletionKey(tripId) {
  const clean = String(tripId || '');
  if (!RUN_ID_RE.test(clean)) return null;
  return `${DELETION_PREFIX}/${encodeURIComponent(clean)}.json`;
}

function isoStamp(now) {
  const value = now instanceof Date ? now : new Date(now || Date.now());
  if (Number.isNaN(value.getTime())) {
    throw Object.assign(new Error('invalid time'), { code: 'invalid_time' });
  }
  return value.toISOString();
}

function runDisplayName(vacation) {
  return String(vacation?.label || vacation?.title || vacation?.destination || vacation?.tripId || '').trim();
}

export async function loadVkAdminRunDeletions(store) {
  const map = new Map();
  if (typeof store?.listJson !== 'function') return map;
  let rows;
  try {
    rows = await store.listJson(DELETION_PREFIX);
  } catch (error) {
    if (error?.code === '42P01') return map;
    throw error;
  }
  for (const row of Array.isArray(rows) ? rows : []) {
    const id = typeof row?.tripId === 'string' ? row.tripId : (typeof row?.id === 'string' ? row.id : '');
    const deletedAt = typeof row?.deletedAt === 'string' && row.deletedAt ? row.deletedAt : null;
    if (id && deletedAt) map.set(id, { ...row, tripId: id, deletedAt });
  }
  return map;
}

export async function softDeleteVkAdminRun(store, vacation, { now = new Date() } = {}) {
  const tripId = String(vacation?.tripId || '');
  const key = deletionKey(tripId);
  if (!key) return { ok: false, status: 404, error: 'not found' };
  const name = runDisplayName(vacation) || tripId;
  const prior = typeof store?.getJson === 'function' ? await store.getJson(key) : null;
  if (typeof prior?.deletedAt === 'string' && prior.deletedAt) {
    return {
      ok: true,
      tripId,
      id: tripId,
      name: prior.name || name,
      deletedAt: prior.deletedAt,
      alreadyDeleted: true,
    };
  }
  const record = {
    tripId,
    name,
    deletedAt: isoStamp(now),
    restoredAt: null,
  };
  await store.putJson(key, record);
  return {
    ok: true,
    tripId: record.tripId,
    id: record.tripId,
    name: record.name,
    deletedAt: record.deletedAt,
    alreadyDeleted: false,
  };
}

export async function restoreVkAdminRun(store, vacation, { now = new Date() } = {}) {
  const tripId = String(vacation?.tripId || '');
  const key = deletionKey(tripId);
  if (!key) return { ok: false, status: 404, error: 'not found' };
  const name = runDisplayName(vacation) || tripId;
  const prior = typeof store?.getJson === 'function' ? await store.getJson(key) : null;
  const record = {
    tripId,
    name,
    deletedAt: null,
    restoredAt: isoStamp(now),
    ...(typeof prior?.deletedAt === 'string' && prior.deletedAt ? { previouslyDeletedAt: prior.deletedAt } : {}),
  };
  await store.putJson(key, record);
  return {
    ok: true,
    tripId: record.tripId,
    id: record.tripId,
    name: record.name,
    deletedAt: null,
    restoredAt: record.restoredAt,
  };
}

export function partitionVkAdminGroups(groups, deletions, { includeTest = false, includeDeleted = false } = {}) {
  const active = [];
  const deleted = [];
  for (const group of groups || []) {
    const mark = deletions?.get(group.tripId);
    const deletedAt = typeof mark?.deletedAt === 'string' && mark.deletedAt ? mark.deletedAt : null;
    if (deletedAt) {
      deleted.push({ ...group, deletedAt });
    } else {
      active.push(group);
    }
  }
  const visible = active.filter((group) => group.visibleByDefault);
  const testGroups = active.filter((group) => group.isTest);
  const testCustomerCount = new Set(testGroups.flatMap((group) => group.customers.map((member) => member.id))).size;
  const pickerKeys = (group) => (group.customers.length
    ? group.customers.map((member) => `customer:${member.id}`)
    : [`vacation:${group.tripId}`]);
  const visibleKeys = new Set(visible.flatMap(pickerKeys));
  const hiddenTestCount = new Set(testGroups.flatMap(pickerKeys).filter((key) => !visibleKeys.has(key))).size;
  const baseGroups = includeTest ? active : visible;
  const listedGroups = includeDeleted
    ? [...baseGroups, ...deleted].sort((a, b) => (Date.parse(b.sortAt) || 0) - (Date.parse(a.sortAt) || 0))
    : baseGroups;
  return {
    groups: listedGroups,
    activeGroups: active,
    testCustomerCount,
    hiddenTestCount,
    deletedCount: deleted.length,
    counts: {
      listed: listedGroups.length,
      deleted: deleted.length,
      testCustomers: testCustomerCount,
      hiddenTest: hiddenTestCount,
    },
  };
}
