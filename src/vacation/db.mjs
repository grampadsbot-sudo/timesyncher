import { neon, neonConfig } from '@neondatabase/serverless';
import { createDatabaseFetch, normalizeDatabaseUrl, preferIpv4Dns } from './db-fetch.mjs';

let sqlClient;
let sqlClientUrl = '';
let sqlOverride = null;
let fetchInstalled = false;

function ensureDatabaseFetchConfigured() {
  preferIpv4Dns();
  if (!fetchInstalled && !neonConfig.fetchFunction) {
    neonConfig.fetchFunction = createDatabaseFetch();
    fetchInstalled = true;
  }
}

export function useVacationDatabase(db) {
  sqlOverride = db || null;
  if (!db) {
    sqlClient = undefined;
    sqlClientUrl = '';
  }
}

export function getDatabaseUrl(env = process.env) {
  return normalizeDatabaseUrl(env.DATABASE_URL || env.NEON_DATABASE_URL || '');
}

export function hasDatabase(env = process.env) {
  return Boolean(getDatabaseUrl(env));
}

export function sql(env = process.env) {
  if (sqlOverride) return sqlOverride;
  const databaseUrl = getDatabaseUrl(env);
  if (!databaseUrl) {
    throw new Error('DATABASE_URL or NEON_DATABASE_URL is required for TimeSyncher Vacation backend APIs.');
  }
  if (!sqlClient || sqlClientUrl !== databaseUrl) {
    ensureDatabaseFetchConfigured();
    sqlClientUrl = databaseUrl;
    sqlClient = neon(databaseUrl);
  }
  return sqlClient;
}
