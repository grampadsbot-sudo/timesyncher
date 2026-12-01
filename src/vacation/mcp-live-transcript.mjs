import {
  customerModality,
  LIVE_MCP_CHAT_PRODUCER,
  liveTurnRecord,
  runningBuildSha,
} from './live-app-turn.mjs';

export function resolveMcpTurnModality(body = null, explicitModality = '') {
  if (explicitModality === 'voice' || explicitModality === 'text') return explicitModality;
  return customerModality(body);
}

export async function loadMcpLiveTranscriptCursor(db, {
  transcriptOwnerId,
  tripId = null,
  started = Date.now(),
} = {}) {
  const rows = tripId
    ? await db`
      select count(*)::int as n,
        min(coalesce(received_at, sent_at, created_at)) as started_at
      from transcript_turns
      where customer_id = ${transcriptOwnerId}
        and trip_id = ${tripId}
        and channel = 'vacation-app'
        and payload->'liveTranscript' is not null
    `
    : await db`
      select count(*)::int as n,
        min(coalesce(received_at, sent_at, created_at)) as started_at
      from transcript_turns
      where customer_id = ${transcriptOwnerId}
        and trip_id is null
        and channel = 'vacation-app'
        and payload->'liveTranscript' is not null
    `;
  const priorCount = Number(rows?.[0]?.n || 0);
  const parsedStart = rows?.[0]?.started_at ? new Date(rows[0].started_at).getTime() : started;
  const sessionStartedMs = Number.isFinite(parsedStart) ? parsedStart : started;
  return {
    priorCount,
    customerTurnIndex: priorCount + 1,
    appTurnIndex: priorCount + 2,
    sessionStartedMs,
    sessionE2eMs: () => Math.max(1, Date.now() - sessionStartedMs),
  };
}

export function buildMcpCustomerLiveTurn({
  turnIndex,
  modality = 'text',
  text,
  at,
  latencyMs = 1,
  sessionE2eMs = 1,
  speakerName = null,
  reason = 'mcp_chat_turn',
  env = process.env,
}) {
  return liveTurnRecord({
    turnIndex,
    role: 'customer',
    modality: modality === 'voice' ? 'voice' : 'text',
    text,
    at,
    latencyMs: Math.max(1, Math.round(Number(latencyMs) || 1)),
    sessionE2eMs: Math.max(1, Math.round(Number(sessionE2eMs) || 1)),
    jev: { jevRan: false, reason },
    speakerName,
    buildSha: runningBuildSha(env),
  });
}

export function buildMcpAppLiveTurn({
  turnIndex,
  modality = 'text',
  text,
  at,
  latencyMs = 1,
  sessionE2eMs = 1,
  reason = 'mcp_chat_turn',
  env = process.env,
}) {
  return liveTurnRecord({
    turnIndex,
    role: 'app',
    modality: modality === 'voice' ? 'voice' : 'text',
    text,
    at,
    latencyMs: Math.max(1, Math.round(Number(latencyMs) || 1)),
    sessionE2eMs: Math.max(1, Math.round(Number(sessionE2eMs) || 1)),
    jev: { jevRan: false, reason },
    replyProducer: LIVE_MCP_CHAT_PRODUCER,
    buildSha: runningBuildSha(env),
  });
}
