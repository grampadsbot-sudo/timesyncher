import { getDatabaseUrl, hasDatabase, sql } from './db.mjs';

export const VK_WORKER_ROLES = Object.freeze(['timestopper']);
export const VK_WORKER_HEARTBEAT_PREFIX = 'vk/worker-heartbeats/';
export const WORKER_HEARTBEAT_MAX_AGE_MS = 240_000;
export const WORKER_HEARTBEAT_WRITE_THROTTLE_MS = 60_000;
export const WORKER_HEARTBEAT_MAX_FUTURE_SKEW_MS = 5_000;

const ROLE_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const lastWriteByStore = new WeakMap();
const storeByDb = new WeakMap();
const storeByUrl = new Map();
let testStoreOverride = null;

function normalizeRoles(roles) {
  const source = Array.isArray(roles) ? roles : VK_WORKER_ROLES;
  const out = [];
  for (const item of source) {
    if (typeof item !== 'string') continue;
    const role = item.trim().toLowerCase();
    if (ROLE_NAME_RE.test(role) && !out.includes(role)) out.push(role);
  }
  return out;
}

function normalizePrefix(prefix) {
  const raw = typeof prefix === 'string' && prefix.trim() ? prefix.trim() : VK_WORKER_HEARTBEAT_PREFIX;
  const cleaned = raw.replace(/^\/+/, '').replace(/\/+$/, '');
  return cleaned ? `${cleaned}/` : VK_WORKER_HEARTBEAT_PREFIX;
}

function getStoreThrottleMap(store) {
  let map = lastWriteByStore.get(store);
  if (!map) {
    map = new Map();
    lastWriteByStore.set(store, map);
  }
  return map;
}

export function isWorkerRole(role, roles = VK_WORKER_ROLES) {
  if (typeof role !== 'string') return false;
  const allowed = normalizeRoles(roles);
  return allowed.includes(role);
}

export function resolveWorkerRole(value, { roles = VK_WORKER_ROLES, fallbackRole = null } = {}) {
  const allowed = normalizeRoles(roles);
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!raw) {
    return fallbackRole && allowed.includes(fallbackRole) ? fallbackRole : null;
  }
  if (allowed.includes(raw)) return raw;
  for (const role of allowed) {
    if (raw.startsWith(`${role}-`) || raw.startsWith(`${role}_`) || raw.startsWith(`${role}:`)) {
      return role;
    }
  }
  return null;
}

export function workerHeartbeatPath(role, {
  roles = VK_WORKER_ROLES,
  prefix = VK_WORKER_HEARTBEAT_PREFIX,
} = {}) {
  if (!isWorkerRole(role, roles)) {
    throw Object.assign(new Error(`invalid worker role: ${String(role)}`), { code: 'invalid_worker_role' });
  }
  return `${normalizePrefix(prefix)}${role}.json`;
}

function emptyWorkerHealth(roles = VK_WORKER_ROLES) {
  return Object.fromEntries(normalizeRoles(roles).map((role) => [role, false]));
}

export function parseHeartbeatMs(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const data = input.data && typeof input.data === 'object' && !Array.isArray(input.data) ? input.data : input;
  if (typeof data.ts === 'number' && Number.isInteger(data.ts) && data.ts > 0) {
    return data.ts * 1000;
  }
  if (typeof data.at === 'number' && Number.isInteger(data.at) && data.at > 0) {
    return data.at * 1000;
  }
  if (typeof data.at === 'string' && data.at.trim()) {
    const parsed = Date.parse(data.at);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

export function isHeartbeatFresh(beatMs, {
  now = Date.now(),
  maxAgeMs = WORKER_HEARTBEAT_MAX_AGE_MS,
  maxFutureSkewMs = WORKER_HEARTBEAT_MAX_FUTURE_SKEW_MS,
} = {}) {
  if (!Number.isFinite(beatMs) || !Number.isFinite(now)) return false;
  if (!Number.isFinite(maxAgeMs) || maxAgeMs < 0) return false;
  if (!Number.isFinite(maxFutureSkewMs) || maxFutureSkewMs < 0) return false;
  const ageMs = now - beatMs;
  return ageMs >= -maxFutureSkewMs && ageMs <= maxAgeMs;
}

export async function recordWorkerHeartbeat(store, role, {
  roles = VK_WORKER_ROLES,
  prefix = VK_WORKER_HEARTBEAT_PREFIX,
  now = Date.now(),
  throttleMs = WORKER_HEARTBEAT_WRITE_THROTTLE_MS,
} = {}) {
  if (!isWorkerRole(role, roles)) return { ok: false, skipped: true, reason: 'invalid_role' };
  if (!store?.ready?.() || typeof store.putJson !== 'function') {
    return { ok: false, skipped: true, reason: 'store_not_ready' };
  }
  const pathname = workerHeartbeatPath(role, { roles, prefix });
  const effectiveThrottle = Number.isFinite(throttleMs) && throttleMs > 0 ? throttleMs : 0;
  const throttleMap = getStoreThrottleMap(store);
  const lastWritten = throttleMap.get(pathname);
  if (
    effectiveThrottle > 0 &&
    typeof lastWritten === 'number' &&
    now >= lastWritten &&
    now - lastWritten < effectiveThrottle
  ) {
    return { ok: true, throttled: true, role };
  }

  try {
    if (effectiveThrottle > 0 && lastWritten === undefined && typeof store.getJson === 'function') {
      const existing = await store.getJson(pathname);
      const existingMs = parseHeartbeatMs(existing);
      if (existingMs !== null && now >= existingMs && now - existingMs < effectiveThrottle) {
        throttleMap.set(pathname, existingMs);
        return { ok: true, throttled: true, role };
      }
    }
    const ts = Math.floor(now / 1000);
    await store.putJson(
      pathname,
      { role, at: new Date(now).toISOString(), ts },
      { allowOverwrite: true },
    );
    throttleMap.set(pathname, now);
    return { ok: true, throttled: false, role, ts };
  } catch (error) {
    return { ok: false, role, reason: String(error?.code || error?.name || 'write_failed') };
  }
}

export async function readWorkerHealth(store, {
  roles = VK_WORKER_ROLES,
  prefix = VK_WORKER_HEARTBEAT_PREFIX,
  now = Date.now(),
  maxAgeMs = WORKER_HEARTBEAT_MAX_AGE_MS,
  maxFutureSkewMs = WORKER_HEARTBEAT_MAX_FUTURE_SKEW_MS,
} = {}) {
  const allowedRoles = normalizeRoles(roles);
  const normalizedPrefix = normalizePrefix(prefix);
  const workers = emptyWorkerHealth(allowedRoles);
  if (!store?.ready?.() || typeof store.listJson !== 'function' || typeof store.getJson !== 'function') {
    return { workers, allAlive: false };
  }
  let entries;
  try {
    entries = await store.listJson(normalizedPrefix);
  } catch (error) {
    void error;
    return { workers, allAlive: false };
  }
  const byPathname = new Map();
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (entry && typeof entry.pathname === 'string') {
      byPathname.set(entry.pathname, entry);
    }
  }
  await Promise.all(
    allowedRoles.map(async (role) => {
      const pathname = workerHeartbeatPath(role, { roles: allowedRoles, prefix: normalizedPrefix });
      if (!byPathname.has(pathname)) return;
      try {
        const listed = byPathname.get(pathname);
        const rec = listed && Object.hasOwn(listed, 'data') ? listed : await store.getJson(pathname);
        const beatMs = parseHeartbeatMs(rec);
        workers[role] = isHeartbeatFresh(beatMs, { now, maxAgeMs, maxFutureSkewMs });
      } catch (error) {
        void error;
        workers[role] = false;
      }
    }),
  );
  return {
    workers,
    allAlive: allowedRoles.length > 0 && allowedRoles.every((role) => workers[role] === true),
  };
}

export function createPostgresHeartbeatStore({ env = process.env, db = null } = {}) {
  const resolveDb = () => (typeof db === 'function' ? db : sql(env));
  return {
    ready() {
      return typeof db === 'function' || hasDatabase(env);
    },
    async getJson(pathname) {
      const client = resolveDb();
      const rows = await client`
        select document
        from eula_store_objects
        where key = ${pathname}
        limit 1
      `;
      const doc = rows?.[0]?.document;
      return doc && typeof doc === 'object' ? { pathname, data: doc } : null;
    },
    async putJson(pathname, value) {
      const client = resolveDb();
      await client`
        insert into eula_store_objects (key, document, updated_at)
        values (${pathname}, ${value}, now())
        on conflict (key) do update set document = excluded.document, updated_at = now()
      `;
      return { pathname };
    },
    async listJson(prefix) {
      const client = resolveDb();
      const pathPrefix = normalizePrefix(prefix);
      const rows = await client`
        select key as pathname, document as data
        from eula_store_objects
        where left(key, ${pathPrefix.length}) = ${pathPrefix}
          and right(key, 5) = '.json'
      `;
      return Array.isArray(rows) ? rows : [];
    },
  };
}

export function createMemoryHeartbeatStore({ ready = true } = {}) {
  const map = new Map();
  return {
    ready() {
      return ready;
    },
    async getJson(pathname) {
      if (!map.has(pathname)) return null;
      return { pathname, data: structuredClone(map.get(pathname)) };
    },
    async putJson(pathname, value) {
      map.set(pathname, structuredClone(value));
      return { pathname };
    },
    async listJson(prefix) {
      const pathPrefix = normalizePrefix(prefix);
      const out = [];
      for (const [pathname, value] of map.entries()) {
        if (pathname.startsWith(pathPrefix) && pathname.endsWith('.json')) {
          out.push({ pathname, data: structuredClone(value) });
        }
      }
      return out;
    },
  };
}

export function setWorkerHeartbeatStoreForTests(store) {
  testStoreOverride = store || null;
}

export function getWorkerHeartbeatStore({ env = process.env, db = null } = {}) {
  if (testStoreOverride) return testStoreOverride;
  if (typeof db === 'function') {
    let cached = storeByDb.get(db);
    if (!cached) {
      cached = createPostgresHeartbeatStore({ db, env });
      storeByDb.set(db, cached);
    }
    return cached;
  }
  const url = getDatabaseUrl(env);
  if (!url) return createPostgresHeartbeatStore({ env });
  let cached = storeByUrl.get(url);
  if (!cached) {
    cached = createPostgresHeartbeatStore({ env });
    storeByUrl.set(url, cached);
  }
  return cached;
}
