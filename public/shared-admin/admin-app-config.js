// Shared Admin per-app config adapter (AI Scan + VK Admin).
//
// Each app hands the shared Admin one plain config object:
//   appId, title          app identity shown in the Admin chrome
//   theme                 brand hooks: { brandClass, accent? } (CSS class + optional color)
//   api                   endpoint paths, all root-relative: { customers, media, feedback? }
//   management            shared management controls the app turns on
//   deliverables          product-specific views: { kind, label, shortLabel?, renderer, inSwitcher? }
//   sections              ordered run-switcher entries: each kind is a shared view or a deliverable
//
// The shared Admin owns the shared views below; apps only add deliverables.
// Pure data + validation: no DOM, no network, no provider logic.

export const SHARED_ADMIN_VIEWS = Object.freeze([
  Object.freeze({ kind: 'answers', label: 'Answers' }),
  Object.freeze({ kind: 'dialog', label: 'Dialog' }),
  Object.freeze({ kind: 'managers', label: 'Conversation' }),
  Object.freeze({ kind: 'run-analysis', label: 'Experience and Performance' }),
  Object.freeze({ kind: 'overall-analysis', label: 'Overall analysis' }),
  Object.freeze({ kind: 'research-analysis', label: 'Research analysis' }),
  Object.freeze({ kind: 'onboarding', label: 'Onboarding' }),
  Object.freeze({ kind: 'captures', label: 'Chat screenshots', shortLabel: 'Screenshots' }),
  Object.freeze({ kind: 'mobile-journey', label: 'Mobile journey' }),
]);

export const SHARED_MANAGEMENT_CONTROLS = Object.freeze([
  'openedRemove',
  'bulkSelect',
  'bulkDelete',
  'search',
  'filters',
  'runDelete',
]);

const SHARED_KINDS = new Set(SHARED_ADMIN_VIEWS.map((v) => v.kind));
const RESERVED_KINDS = new Set(['all', 'compare']);
const APP_ID_RE = /^[a-z][a-z0-9-]*$/;
const KIND_RE = /^[a-z][a-z0-9-]*$/;
const API_KEYS_REQUIRED = ['customers', 'media'];

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const nonEmpty = (v) => typeof v === 'string' && v.trim().length > 0;

function checkApi(api, problems) {
  if (!isObj(api)) {
    problems.push('api must be an object of root-relative endpoint paths');
    return;
  }
  for (const key of API_KEYS_REQUIRED) {
    if (!nonEmpty(api[key])) problems.push(`api.${key} is required`);
  }
  for (const [key, value] of Object.entries(api)) {
    if (!nonEmpty(value) || !value.startsWith('/') || value.startsWith('//') || /^\/?[a-z]+:/i.test(value)) {
      problems.push(`api.${key} must be a root-relative path like /api/admin/...`);
    }
  }
}

function checkDeliverables(deliverables, problems) {
  const kinds = new Set();
  if (!Array.isArray(deliverables)) {
    problems.push('deliverables must be an array');
    return kinds;
  }
  deliverables.forEach((d, i) => {
    const at = `deliverables[${i}]`;
    if (!isObj(d)) {
      problems.push(`${at} must be an object`);
      return;
    }
    if (!nonEmpty(d.kind) || !KIND_RE.test(d.kind)) problems.push(`${at}.kind must be a lowercase kebab id`);
    else if (SHARED_KINDS.has(d.kind)) problems.push(`${at}.kind "${d.kind}" is a shared Admin view, not a deliverable`);
    else if (RESERVED_KINDS.has(d.kind)) problems.push(`${at}.kind "${d.kind}" is reserved by the shared Admin`);
    else if (kinds.has(d.kind)) problems.push(`${at}.kind "${d.kind}" is listed twice`);
    else kinds.add(d.kind);
    if (!nonEmpty(d.label)) problems.push(`${at}.label is required`);
    if (d.shortLabel !== undefined && !nonEmpty(d.shortLabel)) problems.push(`${at}.shortLabel must be a non-empty string when set`);
    if (!(nonEmpty(d.renderer) || typeof d.renderer === 'function')) {
      problems.push(`${at}.renderer must name the app renderer or be a function`);
    }
    if (d.inSwitcher !== undefined && typeof d.inSwitcher !== 'boolean') {
      problems.push(`${at}.inSwitcher must be true or false`);
    }
  });
  return kinds;
}

function checkSections(sections, deliverableKinds, deliverables, problems) {
  if (!Array.isArray(sections) || sections.length === 0) {
    problems.push('sections must be a non-empty ordered array');
    return;
  }
  const seen = new Set();
  sections.forEach((s, i) => {
    const at = `sections[${i}]`;
    if (!isObj(s) || !nonEmpty(s.kind)) {
      problems.push(`${at}.kind is required`);
      return;
    }
    if (seen.has(s.kind)) problems.push(`${at}.kind "${s.kind}" is listed twice`);
    seen.add(s.kind);
    if (!SHARED_KINDS.has(s.kind) && !deliverableKinds.has(s.kind)) {
      problems.push(`${at}.kind "${s.kind}" is neither a shared Admin view nor a declared deliverable`);
    }
    if (s.label !== undefined && !nonEmpty(s.label)) problems.push(`${at}.label must be a non-empty string when set`);
  });
  if (!seen.has('answers')) problems.push('sections must include the shared "answers" view');
  for (const d of Array.isArray(deliverables) ? deliverables : []) {
    if (isObj(d) && d.inSwitcher !== false && deliverableKinds.has(d.kind) && !seen.has(d.kind)) {
      problems.push(`deliverable "${d.kind}" is in the switcher but missing from sections`);
    }
  }
}

/** Returns a list of human-readable problems; an empty list means the config is valid. */
export function validateAdminAppConfig(config) {
  const problems = [];
  if (!isObj(config)) return ['config must be an object'];
  if (!nonEmpty(config.appId) || !APP_ID_RE.test(config.appId)) problems.push('appId must be a lowercase kebab id');
  if (!nonEmpty(config.title)) problems.push('title is required');
  if (!isObj(config.theme) || !nonEmpty(config.theme.brandClass)) problems.push('theme.brandClass is required');
  checkApi(config.api, problems);
  if (!isObj(config.management)) problems.push('management must be an object of shared control flags');
  else {
    for (const [key, value] of Object.entries(config.management)) {
      if (!SHARED_MANAGEMENT_CONTROLS.includes(key)) problems.push(`management.${key} is not a shared Admin control`);
      else if (typeof value !== 'boolean') problems.push(`management.${key} must be true or false`);
    }
  }
  const deliverableKinds = checkDeliverables(config.deliverables, problems);
  checkSections(config.sections, deliverableKinds, config.deliverables, problems);
  return problems;
}

const deepFreeze = (v) => {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const child of Object.values(v)) deepFreeze(child);
  }
  return v;
};

/** Validates and freezes an app config; throws listing every problem. */
export function defineAdminAppConfig(config) {
  const problems = validateAdminAppConfig(config);
  if (problems.length) {
    throw new Error(`invalid shared Admin config${nonEmpty(config?.appId) ? ` for ${config.appId}` : ''}: ${problems.join('; ')}`);
  }
  const management = Object.fromEntries(SHARED_MANAGEMENT_CONTROLS.map((k) => [k, config.management[k] === true]));
  return deepFreeze({ ...config, management });
}

/** Ordered run-switcher entries [{ kind, label }] for a defined config. */
export function adminSwitcherSections(config) {
  const sharedLabel = new Map(SHARED_ADMIN_VIEWS.map((v) => [v.kind, v.label]));
  const deliverableLabel = new Map(config.deliverables.map((d) => [d.kind, d.label]));
  return config.sections.map((s) => ({
    kind: s.kind,
    label: s.label || sharedLabel.get(s.kind) || deliverableLabel.get(s.kind),
  }));
}

/** Short view names for the closed switcher trigger, keyed by kind (plus "compare"). */
export function adminTriggerLabels(config) {
  const labels = {};
  for (const v of SHARED_ADMIN_VIEWS) labels[v.kind] = v.shortLabel || v.label;
  for (const d of config.deliverables) labels[d.kind] = d.shortLabel || d.label;
  labels.compare = 'Compare';
  return Object.freeze(labels);
}
