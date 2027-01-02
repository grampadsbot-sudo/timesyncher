import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const LANE_ORDER_FILE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../dialog-runners/lane-order.json',
);

const EXPECTED_SCHEMA = 'tsv-lane-order-export/v1';
const EXPECTED_APP = 'timesyncher';
const fileCache = new Map();

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function configError(message, code = 'LANE_ORDER_CONFIG_INVALID') {
  const err = new Error(message);
  err.code = code;
  return err;
}

function requireNonEmptyString(value, field) {
  if (typeof value !== 'string' || !value.trim()) {
    throw configError(`refused: canonical lane-order config missing or invalid ${field}`);
  }
  return value.trim();
}

function requireStringList(value, field, { minLength = 1, lower = false } = {}) {
  if (!Array.isArray(value) || value.length < minLength) {
    throw configError(`refused: canonical lane-order config missing or invalid ${field}`);
  }
  const out = [];
  const seen = new Set();
  for (const item of value) {
    const raw = requireNonEmptyString(item, `${field}[]`);
    const normalized = lower ? raw.toLowerCase() : raw;
    if (!seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  if (out.length < minLength) {
    throw configError(`refused: canonical lane-order config ${field} has fewer than ${minLength} unique entries`);
  }
  return Object.freeze(out);
}

function validateLaneOrderConfig(parsed, label) {
  if (!isPlainObject(parsed)) {
    throw configError(`refused: canonical lane-order config is not a JSON object (${label})`);
  }
  if (parsed.schema !== EXPECTED_SCHEMA) {
    throw configError(`refused: canonical lane-order config schema mismatch (${label}): expected ${EXPECTED_SCHEMA}`);
  }
  if (parsed.app !== EXPECTED_APP) {
    throw configError(`refused: canonical lane-order config app mismatch (${label}): expected ${EXPECTED_APP}`);
  }
  for (const section of ['roles', 'restrictions', 'families', 'app_settings']) {
    if (!isPlainObject(parsed[section])) {
      throw configError(`refused: canonical lane-order config missing section ${section} (${label})`);
    }
  }
  return parsed;
}

function resolveConfigPath(options = {}) {
  const explicit = options?.laneOrderPath ?? options?.env?.TSV_LANE_ORDER_PATH ?? process.env.TSV_LANE_ORDER_PATH;
  if (typeof explicit === 'string' && explicit.trim()) return path.resolve(explicit.trim());
  return LANE_ORDER_FILE;
}

export function loadLaneOrderConfig(options = {}) {
  if (options && Object.hasOwn(options, 'laneOrderConfig') && options.laneOrderConfig !== undefined) {
    return validateLaneOrderConfig(options.laneOrderConfig, 'inline');
  }
  const filePath = resolveConfigPath(options);
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch (error) {
    throw configError(
      `refused: canonical lane-order config missing or unreadable (${filePath}): ${error?.message || error}`,
      'LANE_ORDER_CONFIG_MISSING',
    );
  }
  if (!stat.isFile()) {
    throw configError(
      `refused: canonical lane-order config is not a file (${filePath})`,
      'LANE_ORDER_CONFIG_MISSING',
    );
  }
  const cacheKey = `${filePath}:${stat.mtimeMs}:${stat.size}`;
  const cached = fileCache.get(cacheKey);
  if (cached) return cached;
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    throw configError(
      `refused: canonical lane-order config unreadable (${filePath}): ${error?.message || error}`,
      'LANE_ORDER_CONFIG_MISSING',
    );
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw configError(`refused: canonical lane-order config invalid JSON (${filePath}): ${error?.message || error}`);
  }
  const validated = validateLaneOrderConfig(parsed, filePath);
  if (fileCache.size > 32) fileCache.clear();
  fileCache.set(cacheKey, validated);
  return validated;
}

export function customerLaneOrder(options = {}) {
  const cfg = loadLaneOrderConfig(options);
  return requireStringList(cfg.app_settings.customer_lane_order, 'app_settings.customer_lane_order', { lower: true });
}

export function customerPrimaryLane(options = {}) {
  const cfg = loadLaneOrderConfig(options);
  const order = customerLaneOrder({ laneOrderConfig: cfg });
  const primary = requireNonEmptyString(cfg.app_settings.customer_primary_lane, 'app_settings.customer_primary_lane').toLowerCase();
  if (!order.includes(primary)) {
    throw configError(`refused: canonical lane-order config app_settings.customer_primary_lane (${primary}) not in customer_lane_order`);
  }
  return primary;
}

export function familyAliases(options = {}) {
  const cfg = loadLaneOrderConfig(options);
  const raw = cfg.families.aliases;
  if (!isPlainObject(raw) || Object.keys(raw).length === 0) {
    throw configError('refused: canonical lane-order config missing or invalid families.aliases');
  }
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    const k = requireNonEmptyString(key, 'families.aliases key').toLowerCase();
    const v = requireNonEmptyString(value, `families.aliases.${k}`).toLowerCase();
    out[k] = v;
  }
  return Object.freeze(out);
}

export function resolveFamilyAlias(name, options = {}) {
  const key = String(name || '').trim().toLowerCase();
  if (!key) return '';
  const aliases = familyAliases(options);
  return aliases[key] || '';
}

export function outOfRotationLanes(options = {}) {
  const cfg = loadLaneOrderConfig(options);
  const block = cfg.restrictions.out_of_rotation;
  if (!isPlainObject(block)) {
    throw configError('refused: canonical lane-order config missing restrictions.out_of_rotation');
  }
  const items = [];
  const seen = new Set();
  for (const field of ['models', 'slots']) {
    const list = block[field];
    if (!Array.isArray(list)) {
      throw configError(`refused: canonical lane-order config invalid restrictions.out_of_rotation.${field}`);
    }
    for (const item of list) {
      const normalized = requireNonEmptyString(item, `restrictions.out_of_rotation.${field}[]`).toLowerCase();
      if (!seen.has(normalized)) {
        seen.add(normalized);
        items.push(normalized);
      }
    }
  }
  return Object.freeze(items);
}

export function replyBackends(options = {}) {
  const cfg = loadLaneOrderConfig(options);
  return requireStringList(cfg.app_settings.reply_backends, 'app_settings.reply_backends');
}

export function abReplyBackends(options = {}) {
  const cfg = loadLaneOrderConfig(options);
  const all = replyBackends({ laneOrderConfig: cfg });
  const ab = requireStringList(cfg.app_settings.ab_reply_backends, 'app_settings.ab_reply_backends', { minLength: 2 });
  for (const item of ab) {
    if (!all.includes(item)) {
      throw configError(`refused: canonical lane-order config app_settings.ab_reply_backends entry (${item}) not in reply_backends`);
    }
  }
  return ab;
}

export function defaultReplyBackend(options = {}) {
  const cfg = loadLaneOrderConfig(options);
  const all = replyBackends({ laneOrderConfig: cfg });
  const def = requireNonEmptyString(cfg.app_settings.default_reply_backend, 'app_settings.default_reply_backend');
  if (!all.includes(def)) {
    throw configError(`refused: canonical lane-order config app_settings.default_reply_backend (${def}) not in reply_backends`);
  }
  return def;
}

export function bakeoffTierConfig(options = {}) {
  const cfg = loadLaneOrderConfig(options);
  const rawTiers = cfg.app_settings.bakeoff_tiers;
  const rawModels = cfg.app_settings.bakeoff_tier_models;
  if (!Array.isArray(rawTiers) || rawTiers.length === 0) {
    throw configError('refused: canonical lane-order config missing or invalid app_settings.bakeoff_tiers');
  }
  if (!isPlainObject(rawModels)) {
    throw configError('refused: canonical lane-order config missing or invalid app_settings.bakeoff_tier_models');
  }
  const tiers = [];
  const models = {};
  for (const item of rawTiers) {
    const tier = Number(item);
    if (!Number.isInteger(tier) || tier < 1) {
      throw configError(`refused: canonical lane-order config invalid tier in app_settings.bakeoff_tiers (${item})`);
    }
    const model = requireNonEmptyString(rawModels[tier] ?? rawModels[String(tier)], `app_settings.bakeoff_tier_models.${tier}`);
    tiers.push(tier);
    models[tier] = model;
  }
  return Object.freeze({
    tiers: Object.freeze(tiers),
    models: Object.freeze(models),
  });
}

export function vkSearchBackendsConfig(options = {}) {
  const cfg = loadLaneOrderConfig(options);
  const block = cfg.app_settings.search_backends;
  if (!isPlainObject(block)) {
    throw configError('refused: canonical lane-order config missing or invalid app_settings.search_backends');
  }
  const valid = requireStringList(block.valid, 'app_settings.search_backends.valid', { lower: true });
  const defaultBackend = requireNonEmptyString(block.default, 'app_settings.search_backends.default').toLowerCase();
  if (!valid.includes(defaultBackend)) {
    throw configError(`refused: canonical lane-order config app_settings.search_backends.default (${defaultBackend}) not in valid`);
  }
  return Object.freeze({ defaultBackend, valid });
}
