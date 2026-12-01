import fs from 'node:fs';
import path from 'node:path';
import { buildFeedbackArtifact } from '../../src/vacation/vk-admin-feedback.mjs';
import { scoreCustomerCheckpoints } from '../customer_suite/ssr/scorer.mjs';
import { collectLiveSsrCheckpoint, createLiveSsrRespond } from './live-ssr.mjs';
import { renderDialog, renderStoredDialog } from './live-outputs.mjs';
import { storeDialogPdf } from './admin-review-artifacts.mjs';

export async function primeLiveSsr({ liveCustomer, story, ready, bannedHosts, customerAskFromEnv }) {
  const ssrReactions = [];
  const ssrSetupErrors = [];
  let liveSsrRespond = null;
  if (liveCustomer) {
    liveSsrRespond = createLiveSsrRespond({
      story,
      customerAsk: customerAskFromEnv(ready, bannedHosts),
      env: ready,
    });
    try {
      ssrReactions.push(await collectLiveSsrCheckpoint('after_setup', liveSsrRespond));
    } catch {
      ssrSetupErrors.push('ssr-after-setup-failed');
    }
  }
  return { ssrReactions, ssrSetupErrors, liveSsrRespond };
}

export function createLiveSsrHarness({
  liveCustomer, liveSsrRespond, ssrReactions, adminArtifacts, story, played, tripId,
  putArtifact, outDir, recordArtifactFailure, stampLivePdf, storedTranscript,
  created, secrets, origin, fetchImpl, replyBackend, embedder,
}) {
  async function finalizeLiveSsr(keepsakeDecision) {
    if (!liveCustomer || !liveSsrRespond) return null;
    const keepsakeStatus = keepsakeDecision?.ok === true ? 'shown' : 'skipped';
    const keepsakeNote = keepsakeDecision?.detail || '';
    const conversationTranscript = Array.isArray(played?.customerTurns) && played.customerTurns.length
      ? played.customerTurns
      : (Array.isArray(storedTranscript?.turns) ? storedTranscript.turns : []);
    const conversationState = {
      transcript: conversationTranscript,
      travelSummary: played?.travelSummary ?? null,
    };
    for (const [checkpointId, extra] of [
      ['after_keepsake', { keepsakeStatus, keepsakeNote, ...conversationState }],
      ['pricing_10', { ...conversationState }],
      ['pricing_17', { ...conversationState }],
    ]) {
      try {
        ssrReactions.push(await collectLiveSsrCheckpoint(checkpointId, liveSsrRespond, extra));
      } catch {
        adminArtifacts.errors.push(`ssr-${checkpointId}-failed`);
      }
    }
    try {
      const ssr = scoreCustomerCheckpoints({
        storyId: story.story_id,
        customerName: story.customer?.name || '',
        reactions: ssrReactions,
        ...(embedder ? { embedder } : {}),
      });
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, 'ssr-receipt.json'), `${JSON.stringify({ reactions: ssrReactions, ssr }, null, 2)}\n`);
      try {
        await putArtifact(tripId, 'feedback', buildFeedbackArtifact({
          story,
          played: { ...played, tripId, survey: played.survey },
          reactions: ssrReactions,
          ssr,
        }));
      } catch (error) {
        recordArtifactFailure(adminArtifacts, 'feedback-artifact-upload-failed', error);
      }
      return ssr;
    } catch {
      adminArtifacts.errors.push('ssr-score-failed');
      return null;
    }
  }

  async function renderLiveDialogWithSsr(ssrRecord) {
    const transcript = stampLivePdf(storedTranscript, played);
    const ssrDialog = await renderDialog({
      token: created.token,
      outDir,
      secrets,
      buildSha: played.liveShaStart,
      origin,
      fetchImpl,
      replyBackend,
      ssrSummary: ssrRecord,
      loadTranscript: async () => transcript,
      redactForAdmin: true,
    });
    const upload = ssrDialog.ok
      ? ssrDialog
      : (!adminArtifacts.dialogPdf ? renderStoredDialog({ transcript, outDir, secrets, failed: Boolean(played.reason) }) : null);
    if (upload) {
      try {
        adminArtifacts.dialogPdf = await storeDialogPdf(putArtifact, tripId, upload);
      } catch (error) {
        recordArtifactFailure(adminArtifacts, 'dialog-pdf-upload-failed', error);
      }
    }
    return ssrDialog;
  }

  return { finalizeLiveSsr, renderLiveDialogWithSsr };
}