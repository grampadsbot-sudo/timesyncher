// Per-app presets for the shared Admin config adapter (admin-app-config.js).
// Pure data: renderers are named here and bound by each app's own Admin entry.
// Both repos carry this file byte-identical (see scripts/shared-admin-sync.mjs).

const SHARED_MANAGEMENT = {
  openedRemove: true,
  bulkSelect: true,
  bulkDelete: true,
  search: true,
  filters: true,
  runDelete: true,
};

// AI Scan (business-signal-ai). The section order is the run switcher order.
export const AIS_ADMIN_PRESET = {
  appId: 'business-signal-ai',
  title: 'AI Scan Admin',
  theme: { brandClass: 'ais-admin' },
  api: {
    customers: '/api/admin/customers',
    media: '/api/admin/media',
    feedback: '/api/admin/feedback',
    requests: '/api/admin/requests',
  },
  management: SHARED_MANAGEMENT,
  deliverables: [
    { kind: 'report', label: 'Report', renderer: 'fullReport' },
    { kind: 'video', label: 'Video', renderer: 'video' },
    { kind: 'summary', label: '2-page PDF', renderer: 'twoPageSummaryPdf' },
    { kind: 'feedback', label: 'Feedback & QA', shortLabel: 'Feedback', renderer: 'feedbackQa' },
    { kind: 'primer-cheat-sheets', label: 'Primer cheat sheets', renderer: 'primerCheatSheets', inSwitcher: false },
    { kind: 'first-30-days', label: 'First 30 Days Action Sheet', renderer: 'first30DaysActionSheet', inSwitcher: false },
    { kind: 'campaign', label: 'Campaign Results', renderer: 'campaignResults', inSwitcher: false },
  ],
  sections: [
    { kind: 'answers' },
    { kind: 'dialog' },
    { kind: 'managers' },
    { kind: 'run-analysis' },
    { kind: 'overall-analysis' },
    { kind: 'research-analysis' },
    { kind: 'onboarding' },
    { kind: 'captures' },
    { kind: 'report' },
    { kind: 'video' },
    { kind: 'summary' },
    { kind: 'mobile-journey' },
    { kind: 'feedback' },
  ],
};

// VK (timesyncher). Part 2 binds these renderers in VK Admin with no contract change.
export const VK_ADMIN_PRESET = {
  appId: 'timesyncher',
  title: 'VK Admin',
  theme: { brandClass: 'vk-admin' },
  api: {
    customers: '/api/admin/customers',
    media: '/api/admin/media',
  },
  management: SHARED_MANAGEMENT,
  deliverables: [
    { kind: 'itinerary', label: 'Itinerary', renderer: 'itinerary' },
    { kind: 'keepsake', label: 'Keepsake', renderer: 'keepsake' },
    { kind: 'travel-summary', label: 'Travel summary', renderer: 'travelSummary' },
  ],
  sections: [
    { kind: 'answers' },
    { kind: 'dialog' },
    { kind: 'managers' },
    { kind: 'run-analysis' },
    { kind: 'overall-analysis' },
    { kind: 'research-analysis' },
    { kind: 'onboarding' },
    { kind: 'captures' },
    { kind: 'itinerary' },
    { kind: 'keepsake' },
    { kind: 'travel-summary' },
    { kind: 'mobile-journey' },
  ],
};
