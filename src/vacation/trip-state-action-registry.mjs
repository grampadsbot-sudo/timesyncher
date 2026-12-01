import { HOUSEHOLD_PLAN_YEAR_LINE } from './household-plan-year-copy.mjs';
import { tripStateActionsEnabled } from './trip-state-actions-enabled.mjs';

const CATALOG_REVISION = 'vk-catalog-v1';

export const DEFAULT_ACCESS_RIGHTS = Object.freeze({
  view: Object.freeze([
    'View access lets family and friends open the shared link to see the vacation days, schedule, and places without signing in.',
    'Viewers cannot edit the itinerary, add notes, or send invites.',
  ]),
  edit_after_accept: Object.freeze([
    'Edit access lets an invited family member or collaborator add notes and suggest or update day details after the vacation owner approves and sends an email invite and the invitee accepts.',
    'Only the vacation owner manages the account, approves and sends collaborator invites, and owns the vacation link.',
  ]),
});

export const DEFAULT_PRODUCT_FACTS = Object.freeze([
  Object.freeze({
    key: 'family_sharing',
    value: 'Anyone with the shared vacation link gets free view access to see the days and places without signing in.',
    catalog_revision: CATALOG_REVISION,
  }),
  Object.freeze({
    key: 'collaborator_invites',
    value: 'Edit access requires the vacation owner to ask to send an email invite; nothing is emailed automatically, and pending or held invites stay paused until the owner approves sending.',
    catalog_revision: CATALOG_REVISION,
  }),
  Object.freeze({
    key: 'travelers_vs_access',
    value: 'Listing family members or kids on the vacation records who is traveling together and does not automatically grant edit access or send an invite.',
    catalog_revision: CATALOG_REVISION,
  }),
  Object.freeze({
    key: 'keepsake_book',
    value: 'Each vacation builds a printable keepsake itinerary book with the saved days, stories, photos, and maps configured for the vacation.',
    catalog_revision: CATALOG_REVISION,
  }),
  Object.freeze({
    key: 'plan_coverage',
    value: `${HOUSEHOLD_PLAN_YEAR_LINE} A single-vacation plan covers this vacation, and plan billing always belongs to the vacation owner.`,
    catalog_revision: CATALOG_REVISION,
  }),
  Object.freeze({
    key: 'chat_planning_scope',
    value: 'Chat helps plan, organize, and save the itinerary, and does not book hotels, flights, or tickets or handle purchases in chat.',
    catalog_revision: CATALOG_REVISION,
  }),
]);

function defaultProductFacts() {
  return DEFAULT_PRODUCT_FACTS.map((fact) => ({ ...fact }));
}

function defaultAccessRights() {
  return {
    view: [...DEFAULT_ACCESS_RIGHTS.view],
    edit_after_accept: [...DEFAULT_ACCESS_RIGHTS.edit_after_accept],
  };
}

const definitions = {
  set_time: ['existing', ['item', 'day', 'time']],
  add_bar_before: ['existing', ['anchor', 'day']],
  undo: ['existing', ['edit_id']],
  search_places: ['adapter', ['area', 'category', 'criteria']],
  invite_collaborator: ['adapter', ['name', 'email', 'access', 'send_request']],
  place_on_day: ['new', ['item', 'day', 'role']],
  remove_item: ['new', ['item']],
  add_from_search: ['new', ['candidate']],
  add_named_item: ['new', ['type', 'label', 'evidence']],
  set_stay: ['new', ['hotel', 'check_in', 'check_out']],
  save_plan: ['new', ['operations', 'authority']],
  hold_invite: ['new', ['name', 'access']],
};

const WIRED_ACTIONS = new Set([
  'set_time',
  'undo',
  'search_places',
  'invite_collaborator',
  'place_on_day',
  'remove_item',
  'add_from_search',
  'add_named_item',
  'set_stay',
  'save_plan',
  'hold_invite',
]);

export function tripStateCapabilities({
  env, trip, backing, grant, locked, read, serviceAvailable, emailHeld, accessRights, productFacts,
} = {}) {
  const actions = Object.fromEntries(Object.entries(definitions).map(([name, [wiring, requires]]) => {
    let reason = 'ready';
    if (name === 'invite_collaborator' && emailHeld) reason = 'on_hold';
    else if (!WIRED_ACTIONS.has(name) || !tripStateActionsEnabled({ env, trip }) || backing !== 'intake') reason = 'not_wired';
    else if (locked) reason = 'trip_locked';
    else if (grant !== 'owner' && (grant !== 'edit' || name === 'hold_invite' || name === 'invite_collaborator')) reason = 'no_grant';
    else if (serviceAvailable === false) reason = 'service_unavailable';
    else if (read !== 'current') reason = 'reader_unavailable';
    return [name, { wiring, requires: [...requires], enabled: reason === 'ready', reason }];
  }));
  return {
    actions, booking: false, payment: false, email: emailHeld ? 'held' : 'explicit_request_only',
    product_facts: productFacts ?? defaultProductFacts(),
    access_rights: accessRights ?? defaultAccessRights(),
  };
}
