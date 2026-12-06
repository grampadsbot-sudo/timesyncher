import { cleanText } from '../src/vacation/http.mjs';
import { classifyVacationAppCustomerTurnTag } from '../src/vacation/vacation-app-turn-tag.mjs';
import { configuredSeatDollars } from '../src/vacation/seat-price.mjs';
import { customerModality, jevStamp, liveTurnRecord, firstMarkedIntake, produceLiveAppReply } from '../src/vacation/live-app-turn.mjs';
import { produceNoTripStarterReply } from '../src/vacation/no-trip-starter-reply.mjs';
import { loadVacationAppReplyRules } from '../scripts/vacation-app-reply-rules.mjs';
import { applyLiveAppReplyFailureToPayload, persistVacationAppOutboundReply, storeReplyFailure, stampCustomerLivePayload } from '../src/vacation/reply-ship.mjs';
import { logBlockedReplyReasons } from '../src/vacation/blocked-turn-payload.mjs';
import { applyReplyQuality } from '../src/vacation/reply-quality-gate.mjs';
import { tripIntakeJobFields } from '../src/vacation/trip-intake-classify.mjs';
import { tripIntakeJobKind } from '../src/vacation/vacation-from-chat-intake.mjs';
import { intakeExtractedThings, intakeThingsForPersistence, runVacationAppInTurnSearch } from '../src/vacation/chat-place-search.mjs';
import { seatFromSession, transcriptCustomerId } from '../src/vacation/collaborator-app-seat.mjs';
import { vacationAppReplyClaimContext } from '../src/vacation/chat-place-search-when.mjs';
import { runVacationAppTurnActions } from '../src/vacation/vacation-app-turn-actions.mjs';
import { loadOwnerReplyPlanForTurn } from '../src/vacation/reply-plan-entitlement.mjs';
import { placeSearchClientError, recoverSoftSearchReply } from '../src/vacation/place-search-reply-facts.mjs';
import { failedInTurnSearchTurn, replyStageMillis, turnStageTimings } from '../src/vacation/turn-stage-timings.mjs';
import { persistVacationAppCustomerTurn } from '../src/vacation/vacation-app-queue-persist.mjs';
import { prepareChatItineraryEditForQueueTurn } from '../src/vacation/chat-itinerary-edit.mjs';
import { producedDemoLockedChatEditReply } from '../src/vacation/chat-itinerary-edit-day.mjs';
import { createBoundedReplyShipGate, createBoundedRewriteClaim, rewriteVacationAppActionClaim } from '../src/vacation/vacation-app-chat-postgen.mjs';
import { sessionReplyBackend } from '../src/vacation/vk-bot-mcp-reply.mjs';
import { isOrdinaryPlanningTurn, recoverOrdinaryPlanningReply } from '../src/vacation/chat-plan-persist.mjs';
import { openRouterTurnTelemetry, replyInstructionsPayload } from '../src/vacation/openrouter-call-ledger.mjs';
import { prepareProactiveTripState } from '../src/vacation/trip-state-proactive.mjs';
import { createTripStateActions } from '../src/vacation/trip-state-actions.mjs';
import { createTripStateRevisionStore } from '../src/vacation/trip-state-revision-store.mjs';
import { tripStateActionsEnabled } from '../src/vacation/trip-state-actions-enabled.mjs';
import { runVkConversationManagersForTurn } from '../src/vacation/vk-conversation-manager.mjs';
export async function queueVacationAppTurn(db, session, trip, body, hooks, intake = {}) {
  const env = process.env;
  const tripId = trip?.id ?? null;
  const useTripState = Boolean(tripId && tripStateActionsEnabled({ env, trip }));
  const started = Date.now();
  const text = cleanText(intake.requestText || body.text || body.message, 12000);
  const attachments = Array.isArray(body.attachments)
    ? body.attachments.slice(0, 20).map((item) => ({
      name: cleanText(item?.name, 240),
      type: cleanText(item?.type, 160),
      size: Number.parseInt(item?.size || '0', 10) || 0,
      lastModified: Number.parseInt(item?.lastModified || '0', 10) || null,
      inline: Boolean(item?.inline),
      contentDataUrl: cleanText(item?.contentDataUrl, 3_000_000) || null,
      note: cleanText(item?.note, 240) || null,
    }))
    : [];
  if (!text && attachments.length === 0) throw Object.assign(new Error('Message text or an attachment is required.'), { statusCode: 400 });
  const requestText = text || `Uploaded ${attachments.length} vacation file${attachments.length === 1 ? '' : 's'}.`;
  const modality = customerModality(body);
  const seat = seatFromSession(session);
  const transcriptOwnerId = transcriptCustomerId(session);
  const speakerName = seat?.displayName || [session.first_name, session.last_name].filter(Boolean).join(' ') || session.display_name || '';
  const prior = tripId
    ? await db`
      select count(*)::int as n,
        min(coalesce(received_at, created_at)) as started_at,
        count(*) filter (where direction = 'inbound' and speaker = 'customer')::int as customer_n,
        min(coalesce(received_at, created_at)) filter (where direction = 'inbound' and speaker = 'customer') as customer_started_at
      from transcript_turns
      where customer_id = ${transcriptOwnerId}
        and trip_id = ${tripId}
        and channel = 'vacation-app'
        and payload->'liveTranscript' is not null
    `
    : await db`
      select count(*)::int as n,
        min(coalesce(received_at, created_at)) as started_at
      from transcript_turns
      where customer_id = ${transcriptOwnerId}
        and trip_id is null
        and channel = 'vacation-app'
        and payload->'liveTranscript' is not null
    `;
  const priorCount = Number(prior[0]?.n || 0);
  const sessionStartedMs = prior[0]?.started_at ? new Date(prior[0].started_at).getTime() : started;
  const sessionE2eMs = () => Math.max(1, Date.now() - (Number.isFinite(sessionStartedMs) ? sessionStartedMs : started));
  const customerTurnIndex = priorCount + 1;
  const tripStateCustomerTurn = Number(prior[0]?.customer_n || 0) + 1;
  const receivedAt = new Date().toISOString();
  const memoryRows = tripId
    ? await db`
      select speaker, body, payload
      from transcript_turns
      where customer_id = ${transcriptOwnerId}
        and trip_id = ${tripId}
        and channel = 'vacation-app'
        and payload->'liveTranscript' is not null
      order by coalesce(received_at, sent_at, created_at) desc
      limit 120
    `
    : await db`
      select speaker, body, payload
      from transcript_turns
      where customer_id = ${transcriptOwnerId}
        and trip_id is null
        and channel = 'vacation-app'
        and payload->'liveTranscript' is not null
      order by coalesce(received_at, sent_at, created_at) desc
      limit 120
    `;
  const priorTurns = [...memoryRows].reverse().map((row) => {
    const stored = row.payload && typeof row.payload === 'object' ? row.payload : {};
    const live = stored.liveTranscript && typeof stored.liveTranscript === 'object' ? stored.liveTranscript : {};
    return {
      role: row.speaker === 'app' ? 'app' : 'customer',
      text: row.body || '',
      intake: live.intake === true,
    };
  });
  const classification = intake.classification;
  const { placeSearchTurn, webResearchTurn } = intake;
  if (!classification) throw new Error('vacation app queue intake classification is required');
  const firstIntake = firstMarkedIntake({ text: requestText, intake: classification.ok === true && classification.intake === true }, priorTurns);
  const queuedJobType = tripIntakeJobKind();
  const jobFields = tripIntakeJobFields({
    requestText,
    receivedAt,
    classification,
    firstIntake,
    jobKind: queuedJobType,
    savedTripTitle: trip?.title || '',
    savedTripDestination: trip?.destination || '',
  });
  const customerLive = liveTurnRecord({
    turnIndex: customerTurnIndex,
    role: 'customer',
    modality,
    text: requestText,
    at: receivedAt,
    latencyMs: Date.now() - started,
    sessionE2eMs: sessionE2eMs(),
    jev: { jevRan: false, error: 'classify_pending' },
    speakerName,
    intake: classification.ok === true && classification.intake === true,
  });
  const payload = {
    source: 'vacation_app',
    surface: 'vacation-app',
    attachments,
    voiceMode: modality === 'voice',
    browserTranscription: Boolean(body.browserTranscription) && modality === 'voice',
    selectedTripId: tripId || null,
    liveTranscript: customerLive,
    authorName: speakerName,
    authorId: session.customer_id || null,
    intakeEvent: jobFields.intakeEvent,
    wantedThings: jobFields.wantedThings,
    ...(trip?.metadata?.replyBackend === 'trip_state' && tripStateActionsEnabled({ env, trip }) ? {
      committedPlan: classification.understanding?.committedSentenceIndexes?.length > 0,
    } : {}),
    roster: jobFields.roster,
    rosterError: jobFields.rosterError,
    destination: jobFields.destination,
    hasDates: jobFields.hasDates,
    startDate: jobFields.startDate,
    endDate: jobFields.endDate,
    title: jobFields.title,
    titleError: jobFields.titleError,
    intakeError: jobFields.intakeError,
    stageTimings: turnStageTimings({
      classifierMs: intake.classifierMs,
      welcomeMs: intake.welcomeMs,
      ...(intake.tripCreateTimings && typeof intake.tripCreateTimings === 'object' ? intake.tripCreateTimings : {}),
    }),
  };
  customerLive.stageTimings = payload.stageTimings;
  const { turnTag } = await classifyVacationAppCustomerTurnTag({
    requestText,
    tripId,
    placeSearchTurn,
    webResearchTurn,
    classification,
    payload,
    customerLive,
  });
  const intakeLatency = Date.now() - started;
  const {
    requestId,
    requestRow,
    customerTurnId: persistedCustomerTurnId,
    jobId: persistedJobId,
  } = await persistVacationAppCustomerTurn(db, {
    transcriptOwnerId,
    tripId,
    queuedJobType,
    requestText,
    payload,
    turnTag,
    jobFields,
    customerTurnIndex,
    intakeLatency,
  });
  const turnRows = [{ id: persistedCustomerTurnId }];
  const jobRows = [{ id: persistedJobId }];
  let placeResults = [], enforceInTurnSearch = false, activeWebResearchTurn = webResearchTurn, placeSearchReplyFacts = null;
  if (tripId && !useTripState) {
    const searchStarted = Date.now();
    const inTurnSearch = await runVacationAppInTurnSearch({
      db,
      tripId,
      requestId,
      customerTurn: requestText,
      tripDestination: cleanText(trip?.destination || '', 180),
      classification,
      payload,
      customerLive,
      turnId: turnRows[0].id,
      env,
      publishShare: hooks.publishIntakeShare,
      workerJobId: jobRows[0].id,
      workerJobContext: (placeSearchTurn || (firstIntake && tripId)) ? {
        customerId: transcriptOwnerId,
        tripId,
        requestId,
        queuedJobType,
        requestText,
        payload,
        jobFields,
        firstIntake,
        seat,
      } : null,
      placeSearchTurn,
      webResearchTurn,
    });
    customerLive.stageTimings = payload.stageTimings = turnStageTimings({ ...(payload.stageTimings || {}), searchMs: Date.now() - searchStarted });
    await db`update transcript_turns set payload = ${payload} where id = ${turnRows[0].id}`;
    if (!inTurnSearch.ok) {
      return failedInTurnSearchTurn({
        requestId,
        jobId: jobRows[0].id,
        receivedAt: requestRow.received_at,
        queuedAt: requestRow.queued_at,
        turnTag,
        modality,
        turnIndex: customerTurnIndex,
        latencyMs: Date.now() - started,
        sessionE2eMs: sessionE2eMs(),
        jev: customerLive.jev,
        jobFields,
        inTurnSearch,
        stageTimings: payload.stageTimings,
        error: inTurnSearch.status === 'turn_classifier_failed' ? String(inTurnSearch.error || 'classifier down') : placeSearchClientError(inTurnSearch.placeSearch, inTurnSearch.error),
      });
    }
    placeResults = inTurnSearch.inTurnProviderResults || [];
    enforceInTurnSearch = inTurnSearch.enforceInTurnSearch;
    activeWebResearchTurn = inTurnSearch.webResearchTurn;
    if (inTurnSearch.placeSearchReplyFacts) {
      placeSearchReplyFacts = inTurnSearch.placeSearchReplyFacts;
      payload.placeSearchReplyFacts = customerLive.placeSearchReplyFacts = placeSearchReplyFacts;
    }
  }

  let turnActionResults = {};
  if (!seat) {
    turnActionResults = await runVacationAppTurnActions({
      db,
      session,
      tripId,
      requestText,
      classification,
      env,
    });
    payload.turnActionResults = turnActionResults;
    customerLive.turnActionResults = turnActionResults;
    await db`
      update transcript_turns
      set payload = ${payload}
      where id = ${turnRows[0].id}
    `;
  }

  const { replyCustomerTurn, itineraryEditResult, itineraryEditAuthoritative, itineraryEditCannedReply } = await prepareChatItineraryEditForQueueTurn({
    db, trip, seat, tripId, requestText, turnId: turnRows[0]?.id || null, httpReq: intake?.httpReq || null, env,
  });
  const earlierCustomers = [...memoryRows].reverse().filter(({ speaker }) => speaker === 'customer');
  const proactiveHistory = earlierCustomers.map((row, index) => {
    const stored = row.payload && typeof row.payload === 'object' ? row.payload : {};
    return {
      turn: tripStateCustomerTurn - earlierCustomers.length + index,
      text: row.body || '',
      things: Array.isArray(stored.wantedThings) ? stored.wantedThings : [],
    };
  });
  const tripStateStore = hooks?.tripStateStore || createTripStateRevisionStore({ env, pool: hooks?.tripStatePool });
  const tripStateActions = useTripState ? (hooks?.tripStateActions || createTripStateActions({ env })) : null;
  const tripStateRevision = await prepareProactiveTripState({
    trip, requestId, turn: tripStateCustomerTurn, actorId: session.customer_id,
    classification, text: requestText, history: proactiveHistory, wantedThings: jobFields.wantedThings, env,
    pool: hooks?.tripStatePool,
    firstCustomerStartedMs: new Date(prior[0]?.customer_started_at || requestRow.received_at).getTime() || started,
  });
  const tripStateTurn = tripStateRevision?.turn ?? tripStateCustomerTurn;
  const tripStateActionContext = useTripState && tripStateRevision ? {
    trip, tripId, actorId: session.customer_id, requestId, operationKey: `live-turn-${tripStateTurn}`, turn: tripStateTurn,
    customerText: requestText, priorTurns: proactiveHistory.map(({ turn, text: bodyText }) => ({ turn, role: 'customer', text: bodyText })),
    prepareArgs: { trip, requestId, turn: tripStateTurn, actorId: session.customer_id, classification, text: requestText },
  } : null;
  const convManagers = await runVkConversationManagersForTurn({ db, trip, session, body, tripStateRevision, priorTurns, requestText, customerTurnNumber: tripStateTurn, customerTurnId: turnRows[0]?.id || null, env, store: hooks?.adminStore || null });
  let produced;
  const replyStarted = Date.now();
  try {
    const loadOwnerPlan = async (opts) => loadOwnerReplyPlanForTurn({
      session: opts?.session ?? session,
      tripId: opts?.tripId,
      env: opts?.env ?? env,
      db,
    });
    if (!useTripState && itineraryEditCannedReply) produced = producedDemoLockedChatEditReply(itineraryEditCannedReply);
    else if (!tripId) {
      const rules = await loadVacationAppReplyRules(env);
      produced = await produceNoTripStarterReply({
        customerTurn: requestText,
        session,
        env: env,
        rules,
        loadOwnerPlan,
        turnActionResults, understanding: classification.understanding,
      });
    } else {
      produced = await produceLiveAppReply({
        customerTurn: itineraryEditAuthoritative ? requestText : replyCustomerTurn,
        session: { ...session, trip_id: tripId },
        priorTurns,
        tripTitle: trip?.title || '',
        placeResults,
        placeSearchTurn: enforceInTurnSearch,
        webResearchTurn: activeWebResearchTurn,
        env: env,
        seatDollars: seat ? null : configuredSeatDollars(env),
        intake: firstIntake,
        wantedThings: intakeExtractedThings(placeSearchTurn, classification, webResearchTurn),
        roster: Array.isArray(classification.roster) ? classification.roster : [],
        rosterError: classification.ok === true ? null : (classification.error || 'trip intake classification failed'),
        extractedDestination: jobFields.destination,
        extractedTitle: jobFields.title,
        destinationError: jobFields.destinationError,
        titleError: jobFields.titleError,
        savedStart: jobFields.startDate,
        savedEnd: jobFields.endDate,
        loadOwnerPlan,
        turnActionResults: itineraryEditAuthoritative ? { ...(turnActionResults || {}), itineraryEditAuthoritative } : turnActionResults,
        placeSearchReplyFacts, understanding: classification.understanding,
        trip, tripStateRevision, conversationManagerGuidance: convManagers.guidance, ...(useTripState ? { tripStateActions, tripStateActionContext, tripStateStore } : {}),
      });
    }
  } catch (error) {
    const message = String(error?.message || error || 'live_dispatcher_failed');
    console.error('vacation_app_reply_failed', message);
    produced = { reply: null, rules: null, jev: { jevRan: false, error: message }, model: null, reason: message };
  }
  const replyStages = replyStageMillis(produced, Date.now() - replyStarted);
  payload.stageTimings = turnStageTimings({ ...(payload.stageTimings || {}), ...replyStages });
  customerLive.stageTimings = payload.stageTimings;
  customerLive.jev = jevStamp(produced.jev);
  customerLive.rules = produced.rules
    ? { ok: Boolean(produced.rules.ok), via: produced.rules.via || null, slug: produced.rules.slug || null }
    : null;
  stampCustomerLivePayload(payload, customerLive, { firstIntake, produced });
  Object.assign(payload, replyInstructionsPayload());
  await db`
    update transcript_turns
    set payload = ${payload}
    where id = ${turnRows[0].id}
  `;

  const exchangeLatency = Date.now() - started;
  const base = {
    requestId,
    jobId: jobRows[0].id,
    receivedAt: requestRow.received_at,
    queuedAt: requestRow.queued_at,
    turnTag,
    modality,
    turnIndex: customerTurnIndex,
    latencyMs: exchangeLatency,
    sessionE2eMs: sessionE2eMs(),
    jev: customerLive.jev,
    reply: null,
    intakeEvent: jobFields.intakeEvent,
    wantedThings: jobFields.wantedThings,
    roster: jobFields.roster,
    rosterError: jobFields.rosterError,
    destination: jobFields.destination,
    hasDates: jobFields.hasDates,
    startDate: jobFields.startDate,
    endDate: jobFields.endDate,
    title: jobFields.title,
    titleError: jobFields.titleError,
    intakeError: jobFields.intakeError,
    placeSearch: customerLive.placeSearch ?? payload.placeSearch ?? null,
    webSearch: customerLive.webSearch ?? payload.webSearch ?? null,
    turnActionResults,
    stageTimings: payload.stageTimings,
  };
  const replyClaimContext = useTripState ? null : vacationAppReplyClaimContext(trip, placeSearchReplyFacts, { roster: classification.roster, turnActionResults });
  const rewriteClaim = useTripState ? null : createBoundedRewriteClaim({
    turnActionResults,
    replyClaimContext,
    requestText,
    turnId: turnRows[0].id,
    tripId,
    produced,
    env,
    jobFields,
    firstIntake,
    tripStateContext: produced.tripStateContext || null,
  });
  const blockReplyShipGate = createBoundedReplyShipGate({
    tripId,
    db,
    turnId: turnRows[0].id,
    payload,
    customerLive,
    base,
    storeReplyFailure,
    turnActionResults,
    replyClaimContext,
    env,
    tripStateReady: useTripState,
  });
  if (!useTripState && produced.status === 'interim' && produced.pending) {
    const interimDraft = produced.interimReply?.text || '';
    const interimText = await rewriteClaim(interimDraft);
    Object.assign(payload, replyInstructionsPayload());
    if (String(interimDraft || '').trim() && !interimText) {
      const failure = applyLiveAppReplyFailureToPayload(payload, customerLive, produced);
      await storeReplyFailure(db, turnRows[0].id, payload);
      return { ...base, ok: false, status: failure.failureStatus, error: failure.replyFailure, invented: failure.invented, modelId: produced?.model?.responseModel || null, responseModel: produced?.model?.responseModel || null };
    }
    if (produced.interimReply) produced.interimReply.text = interimText;
    const interimBlocked = await blockReplyShipGate(interimText);
    if (interimBlocked) return interimBlocked;
    const pending = {
      ...produced.pending,
      customerTurnIndex,
      customerTurnId: turnRows[0].id,
      requestId,
      speakerName,
      collaborator: Boolean(seat),
      understanding: classification.understanding,
      tripId,
      turnActionResults,
      sessionStartedMs,
      wallStarted: started, ...openRouterTurnTelemetry(),
    };
    await db`
      update onboarding_sessions
      set metadata = coalesce(metadata, '{}'::jsonb) || ${{ pendingRewrite: pending }},
        updated_at = now()
      where id = ${session.id}
    `;
    return {
      ...base,
      ok: true,
      status: 'interim',
      interimReply: produced.interimReply,
      reply: interimText || produced.interimReply?.text || '',
      error: null,
    };
  }
  const replyBackend = sessionReplyBackend(session);
  if (!useTripState) {
    const claimedFrom = produced.reply;
    await rewriteVacationAppActionClaim(produced, { rewriteClaim, turnActionResults, replyClaimContext, seat, replyBackend });
    Object.assign(payload, replyInstructionsPayload());
    await applyReplyQuality(produced, { customerTurn: requestText, env, previousReply: claimedFrom, tripStateContext: produced.tripStateContext || null });
    if (!String(produced?.reply || '').trim() && isOrdinaryPlanningTurn(requestText)) {
      Object.assign(produced, recoverOrdinaryPlanningReply(produced, requestText, { backend: replyBackend, previousReply: claimedFrom }));
    }
    const softSearchRecovered = recoverSoftSearchReply(produced, placeSearchReplyFacts, { backend: replyBackend, destination: cleanText(trip?.destination || '', 180) });
    if (softSearchRecovered) Object.assign(produced, softSearchRecovered);
  }
  if (!produced.reply) {
    const failure = applyLiveAppReplyFailureToPayload(payload, customerLive, produced);
    logBlockedReplyReasons(produced.blockedReasons);
    await storeReplyFailure(db, turnRows[0].id, payload);
    return { ...base, ok: false, status: failure.failureStatus, error: failure.replyFailure, invented: failure.invented, modelId: produced?.model?.responseModel || null, responseModel: produced?.model?.responseModel || null };
  }

  const citationBlocked = await blockReplyShipGate(produced.reply);
  if (citationBlocked) return citationBlocked;

  const shipped = await persistVacationAppOutboundReply({
    db, transcriptOwnerId, tripId, requestId, jobId: jobRows[0].id, produced, base, exchangeLatency, sessionE2eMs: sessionE2eMs(),
    customerTurnIndex, speakerName, seat, classification, jobFields, firstIntake, requestText,
    intakeThings: intakeThingsForPersistence(placeSearchTurn, classification, webResearchTurn, jobFields.wantedThings),
    customerTurnId: turnRows[0].id, recordCustomerThingNotes: hooks.recordCustomerThingNotes, publishIntakeShare: hooks.publishIntakeShare,
    vacationAppTripSummary: hooks.vacationAppTripSummary, replyBackend, tripStateReady: useTripState, tripStateStore,
    postStartedMs: Number(intake.postStartedMs) > 0 ? Number(intake.postStartedMs) : started, postBudgetMs: intake.postBudgetMs ?? null,
    activityCommitDecisionsImpl: intake.activityCommitDecisionsImpl ?? null,
  });
  if (itineraryEditResult?.client) {
    return { ...shipped, itineraryEdit: itineraryEditResult.client };
  }
  return shipped;
}
