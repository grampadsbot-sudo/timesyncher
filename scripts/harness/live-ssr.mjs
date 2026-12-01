import { collectCheckpointReactions, getCheckpointDefinition } from '../customer_suite/ssr/checkpoints.mjs';
import { formatCustomerTranscript, personaSeed, speakCustomer } from './customer-live.mjs';

export async function collectLiveSsrCheckpoint(checkpointId, respond, extra = {}) {
  const scopedRespond = async (ctx) => respond({
    ...ctx,
    ...(Array.isArray(extra.transcript) ? { transcript: extra.transcript } : {}),
    ...(extra.travelSummary !== undefined ? { travelSummary: extra.travelSummary } : {}),
    ...(extra.appReply !== undefined ? { appReply: extra.appReply } : {}),
    ...(extra.index !== undefined ? { index: extra.index } : {}),
  });
  const rows = await collectCheckpointReactions({
    checkpoints: [getCheckpointDefinition(checkpointId)],
    respond: scopedRespond,
    keepsakeStatus: extra.keepsakeStatus,
    keepsakeNote: extra.keepsakeNote,
  });
  return rows[0];
}

export function createLiveSsrRespond({
  story,
  customerAsk,
  customerLanes = null,
  env = process.env,
  transcript = [],
  travelSummary = null,
  getConversationState = null,
} = {}) {
  if (typeof customerAsk !== 'function') {
    throw new Error('refused: live SSR requires HARNESS_CUSTOMER_MODEL_URL');
  }
  const persona = personaSeed(story);
  return async (ctx = {}) => {
    const live = typeof getConversationState === 'function' ? (getConversationState(ctx) || {}) : {};
    const rawTranscript = Array.isArray(ctx.transcript)
      ? ctx.transcript
      : (Array.isArray(live.transcript) ? live.transcript : transcript);
    const formatted = formatCustomerTranscript(rawTranscript);
    const customerTurns = formatted.filter((turn) => turn.role === 'customer').length;
    const explicitIndex = Number(ctx.index ?? live.index);
    const index = Number.isInteger(explicitIndex) && explicitIndex > 0
      ? explicitIndex
      : Math.max(1, customerTurns);
    const summary = ctx.travelSummary !== undefined
      ? ctx.travelSummary
      : (live.travelSummary !== undefined ? live.travelSummary : travelSummary);
    const keepsakeDetail = ctx.checkpoint === 'after_keepsake' && ctx.keepsake_status
      ? ` (Keepsake status: ${ctx.keepsake_status}${ctx.keepsake_note ? ` — ${ctx.keepsake_note}` : ''})`
      : '';
    const surveyPrompt = `${String(ctx.prompt || '').trim()}${keepsakeDetail}`.trim();
    const appReply = ctx.appReply !== undefined ? String(ctx.appReply || '') : surveyPrompt;
    const spoken = await speakCustomer({
      persona,
      appReply,
      index,
      transcript: formatted,
      travelSummary: summary,
      ask: customerAsk,
      order: customerLanes,
      env,
      goal: surveyPrompt,
      mode: 'ssr_survey',
    });
    return spoken.text;
  };
}