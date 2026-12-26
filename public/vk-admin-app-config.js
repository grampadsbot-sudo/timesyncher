import {
  SHARED_ADMIN_VIEWS,
  adminSwitcherSections,
  adminTriggerLabels,
  defineAdminAppConfig,
} from './shared-admin/admin-app-config.js';
import { VK_ADMIN_PRESET } from './shared-admin/admin-app-presets.js';
import {
  bindBulkSelect, bulkDeleteConfirmHtml, pruneSelectedIds, rowSelectHtml, sectionHeadHtml,
} from './shared-admin/admin-bulk-select.js';
import { openedRemoveButtonHtml, remainingOpenedAfterClear } from './shared-admin/admin-opened-remove.js';

const VK_DELIVERABLE_LABELS = Object.freeze({
  itinerary: 'Vacation site',
  'travel-summary': 'Vacation Summary',
});

export const VK_ADMIN_APP = defineAdminAppConfig({
  ...VK_ADMIN_PRESET,
  api: {
    customers: '/api/admin/customers',
    media: '/api/admin/customers',
    feedback: '/api/admin/feedback',
    notes: '/api/admin/notes',
    session: '/api/admin/session',
  },
  deliverables: [
    ...VK_ADMIN_PRESET.deliverables.map((d) => ({ ...d, label: VK_DELIVERABLE_LABELS[d.kind] || d.label })),
    { kind: 'turns', label: 'Turns', renderer: 'turns' },
    { kind: 'feedback', label: 'Feedback & QA', shortLabel: 'Feedback', renderer: 'feedback' },
    { kind: 'vacations', label: 'All vacations', renderer: 'vacations' },
  ],
  sections: [
    { kind: 'answers' },
    { kind: 'dialog' },
    { kind: 'managers' },
    { kind: 'turns' },
    { kind: 'travel-summary' },
    { kind: 'feedback' },
    { kind: 'itinerary' },
    { kind: 'keepsake' },
    { kind: 'run-analysis' },
    { kind: 'overall-analysis' },
    { kind: 'research-analysis' },
    { kind: 'onboarding' },
    { kind: 'captures' },
    { kind: 'mobile-journey' },
    { kind: 'vacations' },
  ],
});

export const VK_SHARED_VIEW_RENDERERS = Object.freeze({
  dialog: 'dialog',
  managers: 'conversation',
  onboarding: 'onboarding',
  captures: 'captures',
});

const DELIVERABLE_RENDERERS = Object.freeze({
  itinerary: 'trip',
  keepsake: 'keepsake',
  travelSummary: 'travel-summary',
  turns: 'turns',
  feedback: 'feedback',
  vacations: 'vacations',
});

export function vkAdminViewId(kind, app = VK_ADMIN_APP) {
  if (Object.hasOwn(VK_SHARED_VIEW_RENDERERS, kind)) return VK_SHARED_VIEW_RENDERERS[kind];
  const deliverable = app.deliverables.find((d) => d.kind === kind);
  return deliverable ? DELIVERABLE_RENDERERS[deliverable.renderer] || '' : '';
}

export function vkAdminViews(app = VK_ADMIN_APP) {
  return Object.freeze(adminSwitcherSections(app)
    .map((section) => ({ ...section, view: vkAdminViewId(section.kind, app) }))
    .filter((section) => section.view)
    .map((section) => Object.freeze([section.view, section.label, section.kind])));
}

export function vkAdminUnboundSharedViews(app = VK_ADMIN_APP) {
  const sectionKinds = new Set(app.sections.map((s) => s.kind));
  return SHARED_ADMIN_VIEWS
    .filter((v) => sectionKinds.has(v.kind) && !vkAdminViewId(v.kind, app))
    .map((v) => v.kind);
}

export const VK_ADMIN_TRIGGER_LABELS = adminTriggerLabels(VK_ADMIN_APP);

export function vkAdminShell(app = VK_ADMIN_APP) {
  return Object.freeze({
    appId: app.appId,
    title: app.title,
    brandClass: app.theme.brandClass,
    api: app.api,
    management: app.management,
    views: vkAdminViews(app),
    unboundSharedViews: Object.freeze(vkAdminUnboundSharedViews(app)),
    controls: Object.freeze({
      bindBulkSelect, bulkDeleteConfirmHtml, pruneSelectedIds, rowSelectHtml, sectionHeadHtml,
      openedRemoveButtonHtml, remainingOpenedAfterClear,
    }),
  });
}
