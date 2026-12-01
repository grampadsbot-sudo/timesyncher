import { sayVacationNotTrip } from './customer-visible-copy.mjs';
import { finalizeCustomerReplyText } from './reply-customer-wording.mjs';
import { syncFirstIntakeCustomerInputOnTurn } from './first-intake-customer-input.mjs';
import { transcriptCustomerId } from './collaborator-app-seat.mjs';

export function stampCustomerLivePayload(payload, customerLive, { firstIntake, produced } = {}) {
  payload.liveTranscript = customerLive;
  syncFirstIntakeCustomerInputOnTurn(payload, customerLive, { firstIntake, produced });
}
import { finishTierRewrite, liveTurnRecord } from './live-app-turn.mjs';
import { appReplyTelemetry, logVacationAppReplyTelemetry } from './reply-telemetry.mjs';
import { attachBlockedFirstIntakeDraft } from './blocked-turn-payload.mjs';
import { assertCustomerReplyShippable } from './reply-id-citation.mjs';
import { replyClaimContextFromIntent } from './reply-action-claim.mjs';
import { rewriteBlockedActionClaim } from './reply-action-claim-rewrite.mjs';
import { savedThingFieldsForTurn } from './turn-saved-thing-ids.mjs';
import { sessionReplyBackend } from './vk-bot-mcp-reply.mjs';
import { bindOpenRouterLedger, openRouterTurnTelemetry, pendingOpenRouterCalls, replyInstructionsPayload } from './openrouter-call-ledger.mjs';
import { scheduleBackgroundWork } from './deferred-work.mjs';
import { createTripStateRevisionStore } from './trip-state-revision-store.mjs';
import { tripStateNeedsRewrite } from './trip-state-model-context.mjs';
import { isTripStateRewriteFallback } from './trip-state-live-turn.mjs';

function tripStateReplyFailure(error) {
  return { ok: false, status: 'reply_unavailable', reply: null, error };
}

export function vacationAppChatPostStatus(postStatus, queued) {
  return postStatus === 201 && queued.replyRecovered === true ? 200 : postStatus;
}

async function withPostReplyCallTelemetry(db, requestId, appLive, work) {
  let storedCalls = appLive.openrouterTotals?.calls ?? 0;
  const save = async () => {
    const telemetry = openRouterTurnTelemetry();
    const calls = telemetry.openrouterTotals?.calls ?? 0;
    if (calls <= storedCalls) return;
    try {
      await db`
        update transcript_turns
        set payload = jsonb_set(payload, '{liveTranscript}', (payload->'liveTranscript') || ${telemetry}::jsonb)
        where request_id = ${requestId} and speaker = 'app' and channel = 'vacation-app' and direction = 'outbound'
          and coalesce(jsonb_array_length(payload->'liveTranscript'->'openrouterCalls'), 0) < ${calls}
      `;
      storedCalls = calls;
    } catch (error) {
      console.error('vacation_app_openrouter_telemetry_store_failed');
    }
  };
  try {
    return await work();
  } finally {
    const pending = pendingOpenRouterCalls();
    await save();
    if (pending) {
      void scheduleBackgroundWork(async () => {
        await pending;
        await save();
      });
    }
  }
}

export async function outboundAppReplyForRequest(db, requestId) {
  const id = String(requestId || '').trim();
  if (!id) return null;
  const rows = await db`
    select id, body
    from transcript_turns
    where request_id = ${id}
      and speaker = 'app'
      and channel = 'vacation-app'
      and direction = 'outbound'
    order by sent_at asc
    limit 1
  `;
  return rows[0] || null;
}

async function writeOutboundAppTurn({
  db, tripId, requestId, transcriptOwnerId, appLive, body, latency, turnActionResults,
  tripStatePin, tripStateStore, deduplicate = false,
}) {
  const writeReply = async (query) => {
    if (deduplicate || tripStatePin) {
      const existing = await outboundAppReplyForRequest(query, requestId);
      if (existing) return { ...existing, duplicateSuppressed: true };
    }
    logVacationAppReplyTelemetry(appLive);
    const [row] = await query`
      insert into transcript_turns (
        customer_id, trip_id, request_id, speaker, channel, body, payload, direction,
        sent_at, response_latency_ms
      )
      values (
        ${transcriptOwnerId}, ${tripId}, ${requestId}, 'app', 'vacation-app', ${body},
        ${{
          source: 'vacation_app', surface: 'vacation-app', selectedTripId: tripId, liveTranscript: appLive,
          ...replyInstructionsPayload(),
          ...(turnActionResults?.invite?.ok === false ? { inviteActionFailed: true } : {}),
        }},
        'outbound', now(), ${latency}
      )
      returning transcript_turns.id, body
    `;
    return row;
  };
  if (tripStatePin) {
    const shipped = await (tripStateStore || createTripStateRevisionStore()).ship({ tripId, requestId, pin: tripStatePin, writeReply });
    return shipped?.reply ?? null;
  }
  return writeReply(db);
}

export async function markWorkerJobLiveHandled(db, jobId) {
  const id = String(jobId || '').trim();
  if (!id) return;
  await db`
    update worker_jobs
    set status = 'completed',
      result = ${JSON.stringify({ liveAppReply: true })},
      updated_at = now()
    where id = ${id}
      and status in ('pending', 'retry')
  `;
}

export async function storeReplyFailure(db, turnId, payload) {
  await db`
    update transcript_turns
    set payload = ${payload}
    where id = ${turnId}
  `;
}

function liveAppReplyFailureOutcome(produced = {}) {
  const replyFailure = String(produced.reason || 'live dispatcher returned no reply');
  const failureStatus = produced.status === 'unsourced_place' ? 'unsourced_place' : 'reply_unavailable';
  return {
    replyFailure,
    failureStatus,
    invented: produced.status === 'unsourced_place' ? (produced.invented || []) : undefined,
  };
}

export { attachBlockedFirstIntakeDraft, vacationAppTurnPayloadForClient } from './blocked-turn-payload.mjs';

export function applyLiveAppReplyFailureToPayload(payload, customerLive, produced = {}) {
  const failure = liveAppReplyFailureOutcome(produced);
  payload.replyFailure = failure.replyFailure;
  customerLive.replyFailure = failure.replyFailure;
  attachBlockedFirstIntakeDraft(payload, produced);
  if (produced.status === 'unsourced_place') {
    const record = {
      status: produced.status,
      invented: Array.isArray(produced.invented) ? produced.invented : [],
      error: failure.replyFailure,
    };
    payload.unsourcedPlaceReply = record;
    customerLive.unsourcedPlaceReply = record;
  }
  return failure;
}

export async function persistVacationAppOutboundReply({
  db,
  transcriptOwnerId,
  tripId,
  requestId,
  jobId,
  produced,
  base,
  exchangeLatency,
  sessionE2eMs,
  customerTurnIndex,
  speakerName,
  seat,
  classification,
  jobFields,
  firstIntake,
  requestText,
  intakeThings,
  customerTurnId = null,
  recordCustomerThingNotes,
  publishIntakeShare,
  vacationAppTripSummary, replyBackend = '',
  postStartedMs = null,
  postBudgetMs = null,
  activityCommitDecisionsImpl = null,
  tripStateReady = false,
  tripStateStore = null,
}) {
  const judgedQuality = produced?.model?.quality?.judged === true
    ? produced.model.quality
    : (produced?.quality?.judged === true ? produced.quality : null);
  if (!judgedQuality) {
    return {
      ...base,
      ok: false,
      status: 'reply_unavailable',
      reply: null,
      error: String(produced?.quality?.reason || produced?.reason || 'quality_not_judged'),
    };
  }
  const tripStatePin = tripStateReady ? produced.tripStateContext?.pin : null;
  if (tripStateReady && (!tripStatePin || (tripStateNeedsRewrite(judgedQuality) && !isTripStateRewriteFallback(produced)))) {
    return { ...base, ...tripStateReplyFailure('trip_state_reply_unverified') };
  }
  if (!tripStateReady && produced?.reply) {
    produced.reply = sayVacationNotTrip(produced.reply);
    produced.reply = finalizeCustomerReplyText(produced.reply);
  }
  const appLive = liveTurnRecord({
    turnIndex: customerTurnIndex + 1,
    role: 'app',
    modality: 'text',
    text: produced.reply,
    at: new Date().toISOString(),
    latencyMs: exchangeLatency,
    sessionE2eMs,
    jev: produced.jev,
    model: produced.model?.quality?.judged === true ? produced.model : { ...(produced.model || {}), quality: judgedQuality },
    rules: produced.rules, backend: replyBackend,
  });
  Object.assign(appLive, openRouterTurnTelemetry());
  const outbound = await writeOutboundAppTurn({
    db, tripId, requestId, transcriptOwnerId, appLive, body: produced.reply, latency: exchangeLatency,
    turnActionResults: base?.turnActionResults, tripStatePin, tripStateStore, deduplicate: true,
  });
  if (tripStateReady && !outbound) return { ...base, ...tripStateReplyFailure('trip_state_revision_changed') };
  if (outbound?.duplicateSuppressed) {
    await markWorkerJobLiveHandled(db, jobId);
    return { ...base, ok: true, status: 'replied', reply: outbound.body, duplicateSuppressed: true, error: null };
  }
  const itinerary = await withPostReplyCallTelemetry(db, requestId, appLive, () => recordCustomerThingNotes(
    db,
    tripId,
    requestText,
    {
      collaborator: Boolean(seat),
      speakerName,
      appReply: produced.reply,
      roster: Array.isArray(classification.roster) ? classification.roster : [],
      rosterError: classification.ok === true ? null : (classification.error || 'trip intake classification failed'),
      askRoster: classification.ok !== true || (classification.intake === true && !(classification.roster || []).length),
      extractedDestination: jobFields.destination,
      extractedTitle: jobFields.title,
      destinationError: jobFields.destinationError,
      titleError: jobFields.titleError,
      customerTurnId,
      wantedThings: Array.isArray(jobFields.wantedThings) ? jobFields.wantedThings : [],
      requestId,
      postStartedMs,
      postBudgetMs,
      activityCommitDecisionsImpl,
      understanding: classification.understanding,
    },
    firstIntake ? requestText : '',
    intakeThings,
  ));
  if (itinerary.length) await publishIntakeShare(db, tripId);
  const savedFields = await savedThingFieldsForTurn(db, tripId, itinerary?.savedThingIds || []);
  const deferredWork = itinerary?.deferredWork?.deferred ? itinerary.deferredWork : null;
  const postReplyTimings = itinerary?.postReplyTimings || null;
  if (customerTurnId) {
    await db`
      update transcript_turns
      set payload = coalesce(payload, '{}'::jsonb) || ${{
        thingId: savedFields.thingId,
        sharedDayIds: savedFields.sharedDayIds,
        savedThings: savedFields.savedThings,
        ...(deferredWork ? { deferredWork } : {}),
        ...(postReplyTimings ? { postReplyTimings } : {}),
      }}
      where id = ${customerTurnId}
    `;
  }
  await markWorkerJobLiveHandled(db, jobId);
  const vacationRows = await db`
    select id, title, destination, start_date, end_date, status, metadata
    from trips
    where id = ${tripId}
    limit 1
  `;
  const itineraryItemCount = Array.isArray(itinerary) ? itinerary.length : 0;
  const vacationRow = vacationRows[0]
    ? {
      ...vacationRows[0],
      item_count: vacationRows[0].item_count ?? itineraryItemCount,
      has_items: vacationRows[0].has_items ?? (itineraryItemCount > 0),
    }
    : null;
  return {
    ...base,
    ok: true,
    status: 'replied',
    reply: produced.reply,
    ...(tripStateReady && appLive.rewriteFactCheck === 'unbacked_change_claim' ? { replyRecovered: true } : {}),
    ...appReplyTelemetry(appLive),
    appTurnIndex: appLive.turnIndex,
    itinerary,
    thingId: savedFields.thingId,
    sharedDayIds: savedFields.sharedDayIds,
    savedThings: savedFields.savedThings,
    ...(deferredWork ? { deferredWork } : {}),
    ...(postReplyTimings ? { postReplyTimings } : {}),
    vacation: vacationRow ? vacationAppTripSummary(vacationRow) : null,
    error: null,
  };
}

export async function finishPendingReply(db, session, pending, hooks) {
  bindOpenRouterLedger(pending);
  const finished = pending.resolved?.reply ? pending.resolved : await finishTierRewrite({ pending });
  if (!finished.reply) {
    const { modelRules } = replyInstructionsPayload();
    if (pending.customerTurnId && modelRules) {
      await db`
        update transcript_turns
        set payload = jsonb_set(payload, '{modelRules}', coalesce(payload->'modelRules', '[]'::jsonb) || ${JSON.stringify(modelRules)}::jsonb)
        where id = ${pending.customerTurnId}
      `;
    }
    return { status: 502, body: { ok: false, error: finished.reason || 'The rewrite did not produce a reply.' } };
  }
  return { status: 200, body: await commitShippedRewrite(db, session, pending, finished, hooks) };
}

export async function commitShippedRewrite(db, session, pending, finished, { recordCustomerThingNotes, publishIntakeShare, postStartedMs = null, postBudgetMs = null, tripStateStore = null }) {
  const tripStateReady = pending.tripStateReady === true || Boolean(pending.tripStateContext);
  const claimContext = tripStateReady ? null : replyClaimContextFromIntent({
    ...(pending.intent && typeof pending.intent === 'object' ? pending.intent : {}),
    turnActionResults: pending.turnActionResults || null,
    classification: pending.turnActionResults?.invite
      ? { inviteeName: pending.turnActionResults.invite.inviteeName }
      : null,
  });
  try {
    assertCustomerReplyShippable(finished.reply, pending.tripId, pending.turnActionResults || null, claimContext, { tripStateReady });
  } catch (error) {
    if (error?.name !== 'reply_action_claim_blocked') throw error;
    const recovered = await rewriteBlockedActionClaim({
      draft: finished.reply,
      reason: error.reason,
      customerTurn: pending.customerTurn || '',
      customerTurnId: pending.customerTurnId || '',
      tripId: pending.tripId || '',
      turnActionResults: pending.turnActionResults || null,
      replyClaimContext: claimContext,
      jev: finished.jev || pending.jev || null,
      rules: finished.rules || null,
      travelSummary: pending.travelSummary, tripStateContext: pending.tripStateContext || null,
    });
    if (!recovered.reply || recovered.reason) {
      return { ok: false, status: 'reply_unavailable', reply: null, error: 'reply_unavailable' };
    }
    finished = { ...finished, reply: recovered.reply, model: recovered.model || finished.model };
  }
  const judgedQuality = finished?.model?.quality?.judged === true
    ? finished.model.quality
    : (finished?.quality?.judged === true ? finished.quality : null);
  if (!judgedQuality) {
    return { ok: false, status: 'reply_unavailable', reply: null, error: String(finished?.quality?.reason || finished?.reason || 'quality_not_judged') };
  }
  const tripStatePin = tripStateReady ? pending.tripStateContext?.pin : null;
  if (tripStateReady && (!tripStatePin || (tripStateNeedsRewrite(judgedQuality) && !isTripStateRewriteFallback(finished)))) {
    return tripStateReplyFailure('trip_state_reply_unverified');
  }
  if (!tripStateReady) {
    finished = { ...finished, reply: sayVacationNotTrip(finished.reply) };
    finished.reply = finalizeCustomerReplyText(finished.reply);
  }
  const wallMs = Math.max(1, Date.now() - (Number(pending.wallStarted) || Date.now()));
  const appLive = liveTurnRecord({
    turnIndex: Number(pending.customerTurnIndex) + 1,
    role: 'app',
    modality: 'text',
    text: finished.reply,
    at: new Date().toISOString(),
    latencyMs: wallMs,
    sessionE2eMs: Math.max(1, Date.now() - (Number(pending.sessionStartedMs) || Date.now())),
    jev: finished.jev,
    model: finished.model?.quality?.judged === true ? finished.model : { ...(finished.model || {}), quality: judgedQuality },
    rules: finished.rules, backend: sessionReplyBackend(session),
    speakerName: pending.speakerName || null,
  });
  Object.assign(appLive, openRouterTurnTelemetry());
  const outbound = await writeOutboundAppTurn({
    db, tripId: pending.tripId, requestId: pending.requestId, transcriptOwnerId: transcriptCustomerId(session),
    appLive, body: finished.reply, latency: wallMs, turnActionResults: pending.turnActionResults,
    tripStatePin, tripStateStore,
  });
  if (tripStateReady && !outbound) return tripStateReplyFailure('trip_state_revision_changed');
  const itinerary = await withPostReplyCallTelemetry(db, pending.requestId, appLive, () => recordCustomerThingNotes(
    db,
    pending.tripId,
    pending.customerTurn,
    {
      collaborator: pending.collaborator === true,
      speakerName: pending.speakerName || '',
      appReply: finished.reply,
      roster: Array.isArray(pending.roster) ? pending.roster : [],
      rosterError: pending.rosterError || null,
      askRoster: Boolean(pending.rosterError),
      extractedDestination: pending.extractedDestination || '',
      extractedTitle: pending.extractedTitle || '',
      destinationError: pending.destinationError || null,
      titleError: pending.titleError || null,
      customerTurnId: pending.customerTurnId || null,
      requestId: pending.requestId || null,
      postStartedMs,
      postBudgetMs,
      understanding: pending.understanding,
    },
    pending.postIntake === true ? pending.customerTurn : '',
    pending.wantedThings || [],
  ));
  if (itinerary.length) await publishIntakeShare(db, pending.tripId);
  const savedFields = await savedThingFieldsForTurn(db, pending.tripId, itinerary?.savedThingIds || []);
  const deferredWork = itinerary?.deferredWork?.deferred ? itinerary.deferredWork : null;
  const postReplyTimings = itinerary?.postReplyTimings || null;
  if (pending.customerTurnId) {
    await db`
      update transcript_turns
      set payload = coalesce(payload, '{}'::jsonb) || ${{
        thingId: savedFields.thingId,
        sharedDayIds: savedFields.sharedDayIds,
        savedThings: savedFields.savedThings,
        ...(deferredWork ? { deferredWork } : {}),
        ...(postReplyTimings ? { postReplyTimings } : {}),
      }}
      where id = ${pending.customerTurnId}
    `;
  }
  await db`
    update onboarding_sessions
    set metadata = coalesce(metadata, '{}'::jsonb) - 'pendingRewrite',
      updated_at = now()
    where id = ${session.id}
  `;
  return {
    ok: true,
    status: 'replied',
    reply: outbound?.duplicateSuppressed ? outbound.body : finished.reply,
    ...appReplyTelemetry(appLive),
    interimReply: finished.log?.interimReply || pending.interimReply || null,
    itinerary,
    thingId: savedFields.thingId,
    sharedDayIds: savedFields.sharedDayIds,
    savedThings: savedFields.savedThings,
    ...(deferredWork ? { deferredWork } : {}),
    ...(postReplyTimings ? { postReplyTimings } : {}),
    error: null,
  };
}
