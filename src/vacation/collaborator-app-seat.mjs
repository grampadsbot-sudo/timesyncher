import crypto from 'node:crypto';
import { createCollaboratorInvite, loadCollaboratorInviteForEmail } from './collaborators.mjs';
import { queueOrSendCollaboratorInviteEmail } from './email.mjs';
import { publicTripUrl } from './web-access.mjs';
import { upsertCustomer, vacationAppLink } from './onboarding.mjs';
import { isPlaceholderTripRecord } from './owner-shell-trip.mjs';

function clean(value, max = 180) {
  return String(value || '').trim().slice(0, max);
}

function sessionToken() {
  return crypto.randomBytes(18).toString('base64url');
}

function inviteContactForSeat(invite) {
  const metadata = invite?.metadata && typeof invite.metadata === 'object' ? invite.metadata : {};
  const displayName = clean(metadata.displayName || invite?.requested_for, 180);
  const email = clean(metadata.email, 180).toLowerCase();
  const [firstName, ...rest] = displayName.split(/\s+/).filter(Boolean);
  return {
    email,
    displayName,
    firstName: clean(firstName, 80) || null,
    lastName: clean(rest.join(' '), 80) || null,
  };
}

async function ensureInvitePaidForOwnerSeat(db, invite) {
  if (!invite?.id) return null;
  if (invite.status === 'paid' || invite.status === 'accepted') return invite;
  const metadata = invite.metadata && typeof invite.metadata === 'object' ? invite.metadata : {};
  const payer = clean(metadata.payer || 'owner', 40);
  const channel = clean(metadata.channel, 40);
  if (invite.status !== 'pending_payment') {
    throw Object.assign(new Error(`Collaborator invite is ${invite.status}.`), { statusCode: 409 });
  }
  if (payer !== 'owner' && channel !== 'vacation-app') {
    throw Object.assign(new Error(`Collaborator invite is ${invite.status}.`), { statusCode: 409 });
  }
  const rows = await db`
    update vacation_collaborator_invites
    set status = 'paid',
      paid_at = coalesce(paid_at, now()),
      updated_at = now(),
      metadata = metadata || ${{ paidVia: 'owner_app_seat' }}
    where id = ${invite.id}
    returning *
  `;
  return loadCollaboratorInviteForEmail(db, rows[0]?.id || invite.id);
}

export async function ensureCollaboratorAppSeatForInvite(db, invite, env = process.env) {
  const ready = await ensureInvitePaidForOwnerSeat(db, invite);
  const contact = inviteContactForSeat(ready);
  if (!contact.email) {
    throw Object.assign(new Error('Collaborator invite is missing an email address.'), { statusCode: 409 });
  }
  const joined = await joinCollaboratorAppSession(db, { invite: ready, contact, env });
  return { invite: ready, joined, contact };
}

export function seatFromSession(session) {
  const metadata = session?.metadata && typeof session.metadata === 'object' ? session.metadata : {};
  const seat = metadata.seat;
  if (!seat || typeof seat !== 'object') return null;
  if (!seat.ownerCustomerId) return null;
  if (!seat.ownerTripId && !seat.ownerOnboardingSessionId) return null;
  return seat;
}

export function sessionWithTripSeat(session, seat) {
  if (!session || typeof session !== 'object') return session;
  const metadata = session.metadata && typeof session.metadata === 'object' ? session.metadata : {};
  if (!seat && !metadata.seat) return session;
  return {
    ...session,
    metadata: {
      ...metadata,
      seat: seat || null,
    },
  };
}

export async function loadVacationAppTripRows(db, session) {
  if (!session?.customer_id) return [];
  const rows = await db`
    select
      trips.id,
      trips.customer_id,
      trips.title,
      trips.destination,
      trips.start_date,
      trips.end_date,
      trips.status,
      trips.metadata,
      (trips.id = ${session.trip_id}) as current,
      case when trips.customer_id = ${session.customer_id} then 'owner' else 'collaborator' end as role,
      (select count(*)::int from "trip_things" tt where tt.trip_id = trips.id) as item_count,
      exists (
        select 1
        from "trip_things" tt
        where tt.trip_id = trips.id
      ) as has_items,
      exists (
        select 1
        from "onboarding_sessions" os
        where os.trip_id = trips.id
          and os.started_at is null
          and os.status = 'purchase_confirmed'
          and coalesce(os.current_step, '') = 'post_purchase'
      ) as never_started_onboarding
    from trips
    where trips.customer_id = ${session.customer_id}
      or exists (
        select 1
        from vacation_collaborators vc
        join onboarding_sessions seat_os
          on seat_os.customer_id = ${session.customer_id}
          and (
            vc.metadata->>'onboardingToken' = seat_os.token
            or (
              vc.invite_id is not null
              and seat_os.metadata->'seat'->>'inviteId' = vc.invite_id::text
            )
          )
        where vc.status = 'active'
          and (
            vc.trip_id = trips.id
            or (vc.trip_id is null and seat_os.metadata->'seat'->>'ownerTripId' = trips.id::text)
          )
      )
    order by
      (trips.id = ${session.trip_id}) desc,
      trips.updated_at desc nulls last,
      trips.created_at desc nulls last
  `;
  return rows.filter((row) => !isPlaceholderTripRecord(row));
}

export async function seatForSessionTrip(db, session, tripId) {
  if (!session?.customer_id) return null;
  const normalizedTripId = clean(tripId, 80);
  const direct = seatFromSession(session);
  if (!normalizedTripId) {
    if (direct && !direct.ownerTripId && direct.ownerOnboardingSessionId) return direct;
    return null;
  }
  const rows = await db`
    select
      vc.id as collaborator_id,
      vc.invite_id,
      vc.owner_customer_id,
      vc.trip_id,
      vc.display_name,
      vc.status,
      vc.metadata as collaborator_metadata,
      seat_os.token as seat_token,
      seat_os.metadata as seat_session_metadata
    from vacation_collaborators vc
    join onboarding_sessions seat_os
      on seat_os.customer_id = ${session.customer_id}
      and (
        vc.metadata->>'onboardingToken' = seat_os.token
        or (
          vc.invite_id is not null
          and seat_os.metadata->'seat'->>'inviteId' = vc.invite_id::text
        )
      )
    where vc.owner_customer_id <> ${session.customer_id}
      and (
        vc.trip_id = ${normalizedTripId}
        or (vc.trip_id is null and seat_os.metadata->'seat'->>'ownerTripId' = ${normalizedTripId})
      )
    order by
      case when vc.status = 'active' then 0 else 1 end,
      vc.updated_at desc nulls last,
      vc.created_at desc nulls last
    limit 1
  `;
  const row = rows[0] || null;
  if (row) {
    if (row.status && row.status !== 'active') return null;
    const seatSessionMeta = row.seat_session_metadata && typeof row.seat_session_metadata === 'object' ? row.seat_session_metadata : {};
    const seatMeta = seatSessionMeta.seat && typeof seatSessionMeta.seat === 'object' ? seatSessionMeta.seat : {};
    const collabMeta = row.collaborator_metadata && typeof row.collaborator_metadata === 'object' ? row.collaborator_metadata : {};
    const ownerCustomerId = clean(row.owner_customer_id || seatMeta.ownerCustomerId, 80) || null;
    const ownerTripId = clean(row.trip_id || seatMeta.ownerTripId || normalizedTripId, 80) || null;
    if (!ownerCustomerId || !ownerTripId) return null;
    return {
      role: 'collaborator',
      payer: clean(seatMeta.payer || collabMeta.payer || 'owner', 40) || 'owner',
      displayName: clean(seatMeta.displayName || row.display_name || session.display_name, 180) || '',
      ownerCustomerId,
      ownerTripId,
      ownerOnboardingSessionId: clean(seatMeta.ownerOnboardingSessionId || collabMeta.onboardingSessionId, 80) || null,
      inviteId: clean(row.invite_id || seatMeta.inviteId, 80) || null,
      onboardingToken: clean(row.seat_token || collabMeta.onboardingToken, 120) || null,
    };
  }
  const directTripId = clean(direct?.ownerTripId || session?.trip_id, 80);
  if (
    direct
    && (directTripId === normalizedTripId || (!directTripId && direct.ownerOnboardingSessionId))
    && clean(direct.ownerCustomerId, 80) !== clean(session.customer_id, 80)
  ) {
    return direct;
  }
  return null;
}

export function isCollaboratorAppSeat(session) {
  return Boolean(seatFromSession(session));
}

export function transcriptCustomerId(session) {
  return seatFromSession(session)?.ownerCustomerId || session?.customer_id || null;
}

export function collaboratorSeatJoinEvent(seat) {
  if (!seat?.ownerCustomerId || (!seat?.ownerTripId && !seat?.ownerOnboardingSessionId)) {
    throw Object.assign(new Error('Only a collaborator seat records a join.'), { statusCode: 403 });
  }
  return {
    speaker: 'system',
    direction: 'system',
    channel: 'vacation-app',
    body: '',
    payload: {
      source: 'collaborator_seat_join',
      event: 'collaborator_seat_join',
      seat: {
        displayName: clean(seat.displayName, 180) || null,
        payer: clean(seat.payer, 40) || null,
        inviteId: clean(seat.inviteId, 80) || null,
        role: clean(seat.role, 40) || 'collaborator',
        ownerCustomerId: seat.ownerCustomerId,
        ownerTripId: seat.ownerTripId,
      },
    },
  };
}

export async function openCollaboratorAppSeats(db, { ownerCustomerId, tripId, onboardingSessionId = '', seats, env = process.env } = {}) {
  const resolvedTripId = clean(tripId, 80) || null;
  const sessionId = clean(onboardingSessionId, 80) || null;
  if (!ownerCustomerId || (!resolvedTripId && !sessionId)) {
    throw Object.assign(new Error('Owner session is missing a vacation workspace.'), { statusCode: 409 });
  }
  const opened = [];
  for (const raw of Array.isArray(seats) ? seats : []) {
    const name = clean(raw.name || raw.displayName, 180);
    const email = clean(raw.email, 180).toLowerCase();
    const payer = clean(raw.payer || 'owner', 40) || 'owner';
    if (!name || !email) continue;
    const existingCustomers = await db`
      select id, email
      from customers
      where lower(email) = ${email}
      limit 1
    `;
    const existingCustomer = existingCustomers[0] || null;
    const { invite, token } = await createCollaboratorInvite(db, {
      ownerCustomerId,
      tripId: resolvedTripId,
      planCode: 'telegram_collaborators_single_trip',
      requestedFor: name,
      metadata: {
        payer,
        email,
        displayName: name,
        channel: 'vacation-app',
        onboardingSessionId: sessionId,
        deferredWebEditor: !resolvedTripId,
      },
      env,
    });
    if (existingCustomer?.id && payer === 'owner') {
      const { joined } = await ensureCollaboratorAppSeatForInvite(db, invite, env);
      opened.push({
        name,
        email,
        payer,
        inviteId: invite.id,
        inviteToken: token,
        tripId: String(invite.trip_id || resolvedTripId || '').trim() || null,
        emailStatus: 'skipped_existing_customer',
        seatStatus: 'active',
        existingCustomer: true,
        collaboratorCustomerId: joined?.customerId || existingCustomer.id,
      });
      continue;
    }
    let publicUrl = '';
    if (resolvedTripId) {
      const trips = await db`select title, metadata from trips where id = ${resolvedTripId} limit 1`;
      if (trips[0]) publicUrl = publicTripUrl(trips[0], env);
    }
    const sent = await queueOrSendCollaboratorInviteEmail(db, {
      invite,
      token,
      contact: { email, displayName: name, firstName: name.split(/\s+/)[0] || name },
      acceptUrl: '',
      publicUrl,
    }, env);
    opened.push({
      name,
      email,
      payer,
      inviteId: invite.id,
      inviteToken: token,
      tripId: String(invite.trip_id || resolvedTripId || '').trim() || null,
      emailStatus: sent.status,
    });
  }
  if (!opened.length) throw Object.assign(new Error('Name and email are required for each seat.'), { statusCode: 400 });
  return opened;
}

async function recordDialogParty(db, tripId, party) {
  if (!tripId || !party || typeof party !== 'object') {
    throw Object.assign(new Error('A party roster is required.'), { statusCode: 400 });
  }
  await db`
    update trips
    set metadata = coalesce(metadata, '{}'::jsonb) || ${{ dialogParty: party }},
      updated_at = now()
    where id = ${tripId}
  `;
  return party;
}

export async function applyRecordPartyAction(db, session, body = {}) {
  const partyTripId = clean(body.tripId || body.trip_id, 80) || clean(session?.trip_id, 80);
  if (await seatForSessionTrip(db, session, partyTripId) || (!partyTripId && seatFromSession(session))) {
    return { status: 403, body: { ok: false, error: 'A collaborator seat cannot record the roster.' } };
  }
  const party = await recordDialogParty(db, partyTripId, body.party);
  return { status: 200, body: { ok: true, party } };
}

export async function joinCollaboratorAppSession(db, { invite, contact, env = process.env } = {}) {
  if (!invite?.owner_customer_id) {
    throw Object.assign(new Error('Collaborator invite is missing an owner.'), { statusCode: 409 });
  }
  const metadata = invite.metadata && typeof invite.metadata === 'object' ? invite.metadata : {};
  const ownerOnboardingSessionId = clean(metadata.onboardingSessionId, 80) || null;
  const ownerTripId = clean(invite.trip_id, 80) || null;
  if (!ownerTripId && !ownerOnboardingSessionId) {
    throw Object.assign(new Error('Collaborator invite is not attached to a vacation workspace.'), { statusCode: 409 });
  }
  const existingToken = clean(metadata.collaboratorOnboardingToken, 120);
  if (existingToken) {
    const prior = await db`
      select token, customer_id, metadata
      from onboarding_sessions
      where token = ${existingToken}
      limit 1
    `;
    if (prior[0]?.token) {
      await db`
        update vacation_collaborator_invites
        set status = 'accepted',
          accepted_at = coalesce(accepted_at, now()),
          paid_at = coalesce(paid_at, now()),
          updated_at = now()
        where id = ${invite.id}
          and status in ('pending_payment', 'paid')
      `;
      const priorSeat = seatFromSession(prior[0]);
      return {
        token: prior[0].token,
        customerId: prior[0].customer_id || clean(metadata.collaboratorCustomerId, 80) || null,
        vacationAppUrl: vacationAppLink(prior[0].token, env),
        displayName: priorSeat?.displayName || clean(contact?.displayName, 180),
        payer: priorSeat?.payer || clean(metadata.payer || 'owner', 40) || 'owner',
      };
    }
  }
  const displayName = clean(contact?.displayName || metadata.displayName || invite.requested_for, 180);
  const [firstName, ...rest] = displayName.split(/\s+/).filter(Boolean);
  const person = {
    email: clean(contact?.email || metadata.email, 180).toLowerCase() || null,
    phone: null,
    firstName: clean(contact?.firstName || firstName, 80) || null,
    lastName: clean(contact?.lastName || rest.join(' '), 80) || null,
    displayName,
  };
  let customerId = null;
  if (person.email) {
    const existing = await db`
      select id
      from customers
      where lower(email) = ${person.email}
      limit 1
    `;
    if (existing[0]?.id) customerId = existing[0].id;
  }
  if (!customerId) {
    customerId = await upsertCustomer(db, person, { source: 'collaborator_app_seat', inviteId: invite.id });
  }
  const token = sessionToken();
  const seat = {
    role: 'collaborator',
    payer: clean(metadata.payer || 'owner', 40) || 'owner',
    displayName,
    ownerCustomerId: invite.owner_customer_id,
    ownerTripId: ownerTripId,
    ownerOnboardingSessionId,
    inviteId: invite.id,
  };
  const rows = await db`
    insert into onboarding_sessions (
      customer_id, trip_id, token, status, current_step, telegram_deep_link, metadata, updated_at
    )
    values (
      ${customerId}, ${ownerTripId}, ${token}, 'purchase_confirmed',
      'post_purchase', ${null}, ${{ seat, source: 'collaborator_app_seat' }}, now()
    )
    returning *
  `;
  const session = rows[0];
  await db`
    insert into vacation_collaborators (
      invite_id, owner_customer_id, trip_id, display_name, plan_code, scope, status,
      metadata, accepted_at, updated_at
    )
    values (
      ${invite.id}, ${invite.owner_customer_id}, ${ownerTripId}, ${displayName},
      ${invite.plan_code}, ${invite.scope}, 'active',
      ${{ payer: seat.payer, email: person.email, channel: 'vacation-app', onboardingToken: token, onboardingSessionId: ownerOnboardingSessionId }},
      now(), now()
    )
  `;
  await db`
    update vacation_collaborator_invites
    set status = 'accepted',
      accepted_at = coalesce(accepted_at, now()),
      updated_at = now(),
      metadata = metadata || ${{ collaboratorOnboardingToken: token, collaboratorCustomerId: customerId }}
    where id = ${invite.id}
  `;
  return {
    token: session.token,
    customerId,
    vacationAppUrl: vacationAppLink(session.token, env),
    displayName,
    payer: seat.payer,
  };
}

export function liveReplyCommerceGate({
  session,
  suppliedSeatDollars,
  customerTurn,
  intent,
  mergedTrip,
  upsellMode,
  asksPriceFn,
  payerLineFn,
}) {
  if (!isCollaboratorAppSeat(session)) {
    const seatDollars = Number(suppliedSeatDollars);
    const pricedSeat = Number.isFinite(seatDollars) && seatDollars > 0 ? seatDollars : null;
    const payerRows = (Array.isArray(mergedTrip.party?.collaborators) ? mergedTrip.party.collaborators : [])
      .map((person) => ({ name: String(person?.name || '').trim(), payer: String(person?.payer || '').trim() }))
      .filter((row) => row.name && row.payer);
    const extractedSeats = Array.isArray(intent?.seats) && intent.seats.some((seat) => seat?.name && seat?.payer)
      ? intent.seats
      : payerRows;
    const planLine = asksPriceFn(customerTurn, intent) && pricedSeat
      ? payerLineFn(customerTurn, pricedSeat, extractedSeats)
      : '';
    return {
      upsell: upsellMode,
      seatDollars,
      pricedSeat,
      payerRows,
      planLine,
      planTable: planLine ? { dollars_per_collaborator_seat: pricedSeat, payer_line: planLine } : null,
      purchasedPlan: String(mergedTrip.purchased_plan || mergedTrip.ownerPlan?.checkout_plan || '').trim(),
      planOwned: mergedTrip.planOwned === true,
      collaboratorSeat: false,
    };
  }
  return {
    upsell: 'forbidden',
    seatDollars: null,
    pricedSeat: null,
    payerRows: [],
    planLine: '',
    planTable: null,
    purchasedPlan: '',
    planOwned: false,
    collaboratorSeat: true,
  };
}
