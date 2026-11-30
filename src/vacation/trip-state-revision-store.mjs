import { createHash } from 'node:crypto';
import { Pool } from '@neondatabase/serverless';
import { checkoutPlanFromMetadata } from './checkout-pricing.mjs';
import { getDatabaseUrl, sql } from './db.mjs';
import { HOUSEHOLD_PLAN_YEAR_LINE } from './household-plan-year-copy.mjs';
import { tripStateActionsEnabled } from './trip-state-actions-enabled.mjs';
import { tripStateBacking, tripStateSiteLocked } from './trip-state-action-site.mjs';
import { assertTripState, projectTripState } from './trip-state-projector.mjs';
import { digestTripState } from './trip-state-action-site.mjs';

function isCouponMetadata(metadata) {
  return Boolean(metadata && typeof metadata === 'object'
    && (metadata.couponCheckout === true || metadata.couponCheckout === 'true' || metadata.source === 'coupon_checkout'));
}

function verifiedOwnerPlan(row) {
  if (!row || typeof row !== 'object') return null;
  const meta = row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata) ? row.metadata : {};
  const explicit = row.plan || meta.plan || meta.product || (meta.order_bump === true || String(meta.order_bump) === 'true' ? 'unlimited' : '');
  if (!explicit) return null;
  const plan = checkoutPlanFromMetadata({ plan: row.plan, ...meta });
  return plan === 'single' || plan === 'unlimited' ? plan : null;
}

function roleForGrant(grant) {
  if (grant === 'owner') return 'owner';
  if (grant === 'edit') return 'editor';
  if (grant === 'collaborator') return 'collaborator';
  if (grant === 'view') return 'viewer';
  return 'unknown';
}

function coverageSummary(role, status, plan) {
  if (role === 'owner') {
    if (status === 'test_coupon') {
      if (plan === 'unlimited') return `Your owner account is active via coupon coverage. ${HOUSEHOLD_PLAN_YEAR_LINE}`;
      return 'Your owner account is active via coupon coverage for this vacation.';
    }
    if (status === 'owner_active') {
      if (plan === 'unlimited') return `Your owner account is active. ${HOUSEHOLD_PLAN_YEAR_LINE}`;
      if (plan === 'single') return 'Your owner account is active on the single-vacation plan covering this vacation.';
      return 'Your owner account is active for this vacation.';
    }
    if (status === 'pending') return 'Your owner account coverage is still pending confirmation.';
    return 'You are the vacation owner; billing and plan coverage details are not recorded on this vacation yet.';
  }
  if (status === 'collaborator_active') {
    return 'You have collaborator access on this vacation; billing and plan coverage belong to the vacation owner.';
  }
  return 'Account and plan coverage details are not recorded on this vacation yet.';
}

export function buildTripStateAccount({
  trip, grant, entitlement = null, paidOrder = null, couponRedemption = null, pendingInviteCount = 0, saved = null,
} = {}) {
  const role = roleForGrant(grant);
  const activeEntitlement = entitlement?.status === 'active' ? entitlement : null;
  const coupon = Boolean(couponRedemption)
    || isCouponMetadata(entitlement?.metadata)
    || isCouponMetadata(paidOrder?.metadata)
    || isCouponMetadata(trip?.metadata);
  const plan = verifiedOwnerPlan(activeEntitlement)
    || verifiedOwnerPlan(paidOrder)
    || verifiedOwnerPlan(couponRedemption)
    || 'unknown';
  let status = 'unknown';
  if (role === 'owner') {
    if (coupon) status = 'test_coupon';
    else if (activeEntitlement || paidOrder) status = 'owner_active';
    else if (entitlement?.status === 'pending') status = 'pending';
  } else if (role === 'collaborator' || role === 'editor' || role === 'viewer') {
    status = 'collaborator_active';
  }
  const inviteRows = Object.values(saved?.invites || {});
  const held = inviteRows.filter((row) => row?.status === 'held').length;
  const pendingInState = inviteRows.filter((row) => row?.status === 'queued' || row?.status === 'sent').length;
  const pending = Math.max(0, Number(pendingInviteCount) || 0) + pendingInState;
  const accepted = Object.values(saved?.collaborators || {}).filter((row) => row?.status === 'active').length;
  return {
    role,
    status,
    plan,
    coverage: coverageSummary(role, status, plan),
    coupon,
    invites: { held, pending, accepted },
  };
}

export async function listTripStateRevisions(tripId, db = sql()) {
  return db`
    select * from vacation_trip_state_revisions where trip_id = ${tripId} order by revision
  `;
}

export async function getTripStateRevisionForTurn(tripId, turn, db = sql()) {
  const [row] = await db`
    select * from vacation_trip_state_revisions
    where trip_id = ${tripId} and turn = ${turn}
    order by revision desc limit 1
  `;
  return row || null;
}

async function readSite(client, trip, requestId, turn) {
  const { rows: [site] } = await client.query(
    `select
      coalesce((select jsonb_agg(to_jsonb(t) - 'created_at' order by t.created_at, t.id) from (
        select id, category, title, description, metadata, ratings, location, source,
          starts_at::text, ends_at::text, created_at
        from trip_things where trip_id = $1
      ) t), '[]'::jsonb) as things,
      coalesce((select jsonb_object_agg(id, record)
        from vacation_trip_state_held_invites where trip_id = $1), '{}'::jsonb) as invites,
      coalesce((select jsonb_agg(jsonb_build_object('operation_key', operation_key, 'record', record) order by operation_key)
        from vacation_trip_state_action_receipts where trip_id = $1 and request_id = $2), '[]'::jsonb) as receipts,
      coalesce((select jsonb_object_agg(id, jsonb_build_object(
          'name', name, 'access', access, 'status', status, 'via', 'legacy_site', 'turn', $3::integer))
        from (
          select id, nullif(left(trim(display_name), 280), '') as name, 'collaborator' as access, status
          from vacation_collaborators where trip_id = $1
          union all
          select id, nullif(left(trim(display_name), 280), ''),
            case role when 'web_editor' then 'edit' when 'viewer' then 'view'
              when 'owner' then 'owner' else 'collaborator' end,
            case status when 'accepted' then 'active' else 'revoked' end
          from vacation_web_access_grants where trip_id = $1 and status in ('accepted', 'revoked', 'expired')
        ) members), '{}'::jsonb) as collaborators,
      (select jsonb_build_object('plan', e.plan, 'status', e.status, 'metadata', e.metadata)
        from entitlements e
        where e.customer_id = $4::uuid
          and (e.trip_id = $1 or e.trip_id is null)
          and e.status in ('active', 'pending')
        order by case when e.plan in ('single', 'unlimited') then 0 else 1 end,
          case when e.trip_id = $1 then 0 else 1 end,
          case when e.status = 'active' then 0 else 1 end,
          e.updated_at desc
        limit 1) as entitlement,
      (select jsonb_build_object('plan', po.plan, 'status', po.status, 'metadata', po.metadata)
        from paid_orders po
        where (po.trip_id = $1 or (po.trip_id is null and po.customer_id = $4::uuid))
          and po.status = 'paid'
        order by case when po.plan in ('single', 'unlimited') then 0 else 1 end,
          case when po.trip_id = $1 then 0 else 1 end,
          po.paid_at desc
        limit 1) as paid_order,
      (select jsonb_build_object('plan', r.plan, 'status', r.status, 'metadata', r.metadata)
        from checkout_coupon_redemptions r
        where (r.trip_id = $1 or (r.trip_id is null and r.customer_id = $4::uuid))
          and r.status = 'redeemed'
        order by case when r.plan in ('single', 'unlimited') then 0 else 1 end,
          case when r.trip_id = $1 then 0 else 1 end,
          r.created_at desc
        limit 1) as coupon_redemption,
      ((select count(*)::int from vacation_web_access_grants where trip_id = $1 and status = 'invited')
        + (select count(*)::int from vacation_collaborator_invites where trip_id = $1 and status in ('pending_payment', 'paid'))) as pending_invite_count`,
    [trip.id, requestId, turn, trip.customer_id || null],
  );
  return { ...site, trip };
}

async function revisionForRequest(client, tripId, requestId, phase) {
  const { rows: [row] } = await client.query(
    'select * from vacation_trip_state_revisions where trip_id = $1 and request_id = $2 and phase = $3',
    [tripId, requestId, phase],
  );
  return row || null;
}

async function insertRevision(client, requestId, state, replyId = null) {
  assertTripState(state);
  const bytes = JSON.stringify(state);
  const digest = createHash('sha256').update(bytes).digest('hex');
  const { rows: [row] } = await client.query(
    `insert into vacation_trip_state_revisions
      (trip_id, revision, request_id, turn, phase, schema_version, digest, state_json, shipped_reply_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning *`,
    [state.trip_id, state.revision, requestId, state.updated_turn, state.phase, state.version, digest, bytes, replyId],
  );
  return row;
}

async function nextRevision(client, tripId) {
  const { rows: [row] } = await client.query(
    'select coalesce(max(revision), 0) + 1 as revision from vacation_trip_state_revisions where trip_id = $1',
    [tripId],
  );
  return row.revision;
}

function transactionSql(client) {
  return async (parts, ...params) => {
    const statement = parts.reduce((query, part, index) => index ? `${query}$${index}${part}` : part, '');
    return (await client.query(statement, params)).rows;
  };
}

function replyStateDigest({ saved, last_actions, tool_status }) {
  return digestTripState({ saved, last_actions, tool_status });
}

export function createTripStateRevisionStore({ env = process.env, pool } = {}) {
  async function withTripLock(tripId, callback) {
    const activePool = pool || new Pool({ connectionString: getDatabaseUrl(env) });
    try {
      const client = await activePool.connect();
      try {
        await client.query('begin');
        const { rows: [trip] } = await client.query(
          `select id, customer_id, title, destination, start_date::text, end_date::text, metadata, status
           from trips where id = $1 for no key update`, [tripId],
        );
        const value = trip && tripStateActionsEnabled({ env, trip }) ? await callback(client, trip) : null;
        await client.query('commit');
        return value;
      } catch (error) {
        await client.query('rollback');
        throw error;
      } finally {
        client.release();
      }
    } finally {
      if (!pool) await activePool.end();
    }
  }

  return {
    async getForRequest({ tripId, requestId, phase }) {
      if (!tripId || !requestId || !phase) return null;
      return withTripLock(tripId, async (client) => revisionForRequest(client, tripId, requestId, phase));
    },

    async syncHeader({ tripId, actorId, destination, startDate, endDate }) {
      if (!tripId) return null;
      return withTripLock(tripId, async (client, currentTrip) => {
        if (actorId !== currentTrip.customer_id || tripStateBacking(currentTrip) !== 'intake' || tripStateSiteLocked(currentTrip)) {
          return currentTrip;
        }
        const nextDestination = destination || currentTrip.destination || null;
        const nextStart = startDate || currentTrip.start_date || null;
        const nextEnd = endDate || currentTrip.end_date || null;
        if (nextDestination === currentTrip.destination && nextStart === currentTrip.start_date && nextEnd === currentTrip.end_date) {
          return currentTrip;
        }
        const { rows: [updated] } = await client.query(
          `update trips
           set destination = $2, start_date = $3::date, end_date = $4::date, updated_at = now()
           where id = $1
           returning id, customer_id, title, destination, start_date::text, end_date::text, metadata, status`,
          [tripId, nextDestination, nextStart, nextEnd],
        );
        return updated || currentTrip;
      });
    },

    async prepare({ trip, requestId, turn, phase = 'reply_ready', actorId, ...context }) {
      if (!trip?.id || !tripStateActionsEnabled({ env, trip })) return null;
      if (!['planning', 'reply_ready'].includes(phase)) throw new TypeError('Invalid Trip State preparation phase');
      return withTripLock(trip.id, async (client, currentTrip) => {
        const existing = await revisionForRequest(client, trip.id, requestId, phase);
        if (existing) return existing;
        const { rows: [latest] } = await client.query(
          `select turn, state_json from vacation_trip_state_revisions where trip_id = $1
           order by turn desc, revision desc limit 1`,
          [trip.id],
        );
        const planning = await revisionForRequest(client, trip.id, requestId, 'planning');
        const previous = planning || latest;
        const nextTurn = planning?.turn ?? Math.max(turn, (latest?.turn ?? 0) + 1);
        const {
          receipts, entitlement, paid_order: paidOrder, coupon_redemption: couponRedemption,
          pending_invite_count: pendingInviteCount, ...site
        } = await readSite(client, currentTrip, requestId, nextTurn);
        const grant = actorId != null && actorId === currentTrip.customer_id ? 'owner' : context.grant;
        const projected = projectTripState({
          ...context, trip: currentTrip, site, receipts, requestId, phase, env,
          turn: nextTurn, revision: await nextRevision(client, trip.id),
          grant,
          previous: previous && JSON.parse(previous.state_json),
        });
        const account = buildTripStateAccount({
          trip: currentTrip, grant, entitlement, paidOrder, couponRedemption, pendingInviteCount,
          saved: projected.saved,
        });
        const state = {
          ...projected,
          account,
          updates: [...projected.updates, { section: 'account', source: 'site_read', turn: nextTurn }],
        };
        return insertRevision(client, requestId, state);
      });
    },

    async ship({ tripId, requestId, writeReply, pin = null }) {
      return withTripLock(tripId, async (client, trip) => {
        const existing = await revisionForRequest(client, tripId, requestId, 'shipped');
        if (existing) {
          const { rows: [reply] } = await client.query(
            'select id, body from transcript_turns where id = $1', [existing.shipped_reply_id],
          );
          return { reply: { ...reply, duplicateSuppressed: true }, revision: existing };
        }
        const ready = await revisionForRequest(client, tripId, requestId, 'reply_ready');
        if (!ready) return null;
        const readyState = JSON.parse(ready.state_json);
        if (pin) {
          if (pin.trip_id !== tripId || pin.revision !== ready.revision || pin.revision_digest !== ready.digest) return null;
          const { receipts, ...site } = await readSite(client, trip, requestId, ready.turn);
          const current = projectTripState({
            trip, site, receipts, requestId, turn: ready.turn, revision: ready.revision, previous: readyState, env,
          });
          if (replyStateDigest(current) !== replyStateDigest(readyState)) return null;
        }
        const reply = await writeReply(transactionSql(client));
        const state = { ...readyState, phase: 'shipped', revision: await nextRevision(client, tripId) };
        const revision = await insertRevision(client, requestId, state, reply.id);
        return { reply, revision };
      });
    },
  };
}
