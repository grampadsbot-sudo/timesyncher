#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from '../src/vacation/db.mjs';
import { abReplyBackends } from '../src/vacation/lane-order-config.mjs';
import {
  LIVE_MCP_CHAT_PRODUCER,
  LIVE_OPENER_PRODUCER,
  LIVE_REPLY_PRODUCER,
  LIVE_TRANSCRIPT_CAPTURE,
  customerAsksAccessChoice,
  customerAsksPrice,
  formatQualityLine,
  inventedVenueNames,
  rewriteCreditLabel,
  heldRewriteLine,
  isTemplateInterim,
  interimProblems,
  rewriteReplacesDraft,
  completeRosterParty,
  item34BanHit,
  loadLiveTranscriptByToken,
  transcriptToJsonl,
} from '../src/vacation/live-app-turn.mjs';
import { priceAnswered } from '../src/vacation/seat-price.mjs';
import { postIntakeCollabCopyMissing } from '../src/vacation/post-intake-collab-copy.mjs';
import { DIALOG_TEST_FINGERPRINT, INTERIM_MODEL, bakeoffTierModels, isBakeoffModelId } from './vacation-app-reply-rules.mjs';
import { pdfTextHasSha, readTipSha } from './void-stale-build.mjs';
import { buildUsedVsTipLine, driveBanner, driveShaFromTranscript, isUntrustedPack } from './build-used-vs-tip.mjs';
import { attachSsrToDialogPack } from './customer_suite/ssr/dialog-hook.mjs';
import { collectPriorityBeatIndex, formatPriorityBeatIndex, orderedDialogTurns, renderFallbackStoredDialogPdf, turnBeatLabel } from './dialog-pdf-beats.mjs';
export { collectPriorityBeatIndex, formatPriorityBeatIndex, renderFallbackStoredDialogPdf };
const V6_GPT5_MINI_P50_MS = 28834;
const V6_GPT5_MINI_P95_MS = 39693;
const ROSTER_NAMES = ['Kimberly', 'Tyler', 'Lauren'];
const BANNED_GENERATORS = /dialog_vacation_test_turn|dialog-pdf-openrouter-selfcall|openrouter-selfcall/i;
const CANNED_APP_REPLY = 'Got it. I saved that';
function fail(error) {
  const message = error?.message || String(error);
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
}
function storedNoteIsScript(note) {
  return /the reply (covers|misses) this turn\b|\bkeep the reply\b|^(?:answers?|name the price|take out the place|name the seats)\b|stays with that wording/i.test(String(note || '').trim());
}
export function assertLiveTranscript(doc, { recordItem34 = false } = {}) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new Error('refused: Dialog PDF needs a live transcript document');
  }
  const generator = [doc.generator, doc.source, doc.capture, doc.via].filter(Boolean).join(' ');
  if (BANNED_GENERATORS.test(generator)) {
    throw new Error('refused: Dialog PDF will not render an OpenRouter self-call or dialog_vacation_test_turn pack');
  }
  if (doc.live !== true || doc.capture !== LIVE_TRANSCRIPT_CAPTURE) {
    throw new Error('refused: Dialog PDF requires a live vacation-app transcript (capture live-vacation-app)');
  }
  const targetPerson = String(doc.targetPerson || '').trim();
  if (!targetPerson) throw new Error('refused: Dialog PDF needs target_person for APP to <target_person> labels');
  const turns = Array.isArray(doc.turns) ? doc.turns : [];
  if (turns.length === 0) throw new Error('refused: live transcript has no turns');
  const contentFails = [], interimFlags = [], item34Flags = [];
  let expect = 'customer';
  let start = 0;
  if (turns[0]?.role === 'app') start = 1;
  for (let index = 0; index < turns.length; index += 1) {
    const turn = turns[index];
    if (turn.role !== 'customer' && turn.role !== 'app') {
      throw new Error(`refused: turn ${turn.turnIndex} role must be customer or app`);
    }
    if (index >= start) {
      if (turn.role !== expect) {
        throw new Error(`refused: turn ${turn.turnIndex} is ${turn.role}; expected ${expect} so every customer turn has the live app reply`);
      }
      expect = turn.role === 'customer' ? 'app' : 'customer';
    }
    const text = String(turn.text || '');
    if (!text.trim()) throw new Error(`refused: turn ${turn.turnIndex} text is empty`);
    if (item34BanHit(text)) {
      const flag = item34Finding(turn);
      if (!recordItem34) throw new Error(`refused: ${flag}`);
      item34Flags.push(flag);
    }
    if (turn.storedText != null && String(turn.storedText) !== text) {
      throw new Error(`refused: turn ${turn.turnIndex} stored text does not match the customer-visible body`);
    }
    if (turn.modality !== 'text' && turn.modality !== 'voice') {
      throw new Error(`refused: turn ${turn.turnIndex} modality must be text or voice`);
    }
    if (!turn.jev || typeof turn.jev !== 'object') {
      throw new Error(`refused: turn ${turn.turnIndex} is missing Jev output`);
    }
    if (turn.jev.jevRan === true) {
      if (!Number.isInteger(Number(turn.jev.modelTier))) {
        throw new Error(`refused: turn ${turn.turnIndex} Jev ran without a model tier`);
      }
    } else if (turn.jev.jevRan !== false || !String(turn.jev.reason || '').trim()) {
      throw new Error(`refused: turn ${turn.turnIndex} Jev was skipped without jevRan false and a reason`);
    }
    const openerTurn = index === 0 && turn.role === 'app' && (turn.fixedOpener === true || turn.replyProducer === LIVE_OPENER_PRODUCER);
    if (openerTurn) {
      if (turn.latencyMs != null || turn.sessionE2eMs != null || turn.jevScoreDraft != null) {
        throw new Error(`refused: turn ${turn.turnIndex} opener timing and jevScoreDraft must be null`);
      }
    } else if (!Number.isFinite(Number(turn.latencyMs)) || !Number.isFinite(Number(turn.sessionE2eMs))) {
      throw new Error(`refused: turn ${turn.turnIndex} is missing latency_ms or session e2e`);
    }
    if (turn.role === 'app') {
      if (turn.invented === true) throw new Error(`refused: turn ${turn.turnIndex} app text is marked invented`);
      if (text.includes(DIALOG_TEST_FINGERPRINT) || text.includes(CANNED_APP_REPLY) || BANNED_GENERATORS.test(text)) {
        throw new Error(`refused: turn ${turn.turnIndex} app text is invented or stamped for a dialog pack`);
      }
      const fixedOpener = index === 0 && (turn.fixedOpener === true || turn.replyProducer === LIVE_OPENER_PRODUCER);
      if (fixedOpener) {
        if (turn.replyProducer !== LIVE_OPENER_PRODUCER) {
          throw new Error(`refused: turn ${turn.turnIndex} fixed opener did not come from ${LIVE_OPENER_PRODUCER}`);
        }
        if (turn.jev.jevRan !== false || !String(turn.jev.reason || '').trim()) {
          throw new Error(`refused: turn ${turn.turnIndex} fixed opener must record jevRan false and a reason`);
        }
      } else if (turn.replyProducer === LIVE_MCP_CHAT_PRODUCER) {
        if (turn.jev.jevRan !== false || !/^mcp_[a-z0-9_]+$/i.test(String(turn.jev.reason || '').trim())) {
          throw new Error(`refused: turn ${turn.turnIndex} MCP chat turn must record jevRan false and an mcp_* reason`);
        }
        if (!(Number(turn.sessionE2eMs) > 0)) {
          throw new Error(`refused: turn ${turn.turnIndex} sessionE2eMs is not a real elapsed time`);
        }
      } else {
        if (turn.replyProducer !== LIVE_REPLY_PRODUCER) {
          throw new Error(`refused: turn ${turn.turnIndex} app text did not come from ${LIVE_REPLY_PRODUCER}`);
        }
      if (turn.jev.jevRan !== true) {
        throw new Error(`refused: turn ${turn.turnIndex} app text exists without a real Jev classify`);
      }
      const modelId = String(turn.modelId || turn.model?.responseModel || turn.jev?.responseModel || '').trim();
      if (!isBakeoffModelId(modelId)) {
        throw new Error(`refused: turn ${turn.turnIndex} model is outside the bake-off map`);
      }
      const jevMs = Number(turn.jevLatencyMs ?? turn.jev?.jevLatencyMs);
      const genMs = Number(turn.genLatencyMs ?? turn.model?.genLatencyMs);
      if (!Number.isFinite(jevMs) || !Number.isFinite(genMs)) {
        throw new Error(`refused: turn ${turn.turnIndex} is missing Jev classify ms or gen ms`);
      }
      if (turn.jevBeforeModel !== true && turn.jev?.jevBeforeModel !== true) {
        throw new Error(`refused: jev_first_then_model turn ${turn.turnIndex}`);
      }
      const qualityLine = formatQualityLine(turn.quality);
      if (!qualityLine || /not judged/i.test(qualityLine) || turn.quality?.judged !== true) {
        throw new Error(`refused: quality_not_judged turn ${turn.turnIndex} quality is not judged`);
      }
      const placeResults = Array.isArray(turn.placeResults) ? turn.placeResults : (Array.isArray(doc.placeResults) ? doc.placeResults : []);
      const venues = inventedVenueNames(text, placeResults);
      if (venues.length) contentFails.push(`FAIL. Turn ${turn.turnIndex} names ${venues.join(', ')}`);
      const priorCustomer = turns.slice(0, index).reverse().find((item) => item.role === 'customer');
      if (priorCustomer && customerAsksPrice(priorCustomer.text, priorCustomer.intent)) {
        if (!priceAnswered(text, { text: priorCustomer.text, seats: priorCustomer.intent?.seats }) || item34BanHit(text)) {
          contentFails.push(`FAIL. Turn ${turn.turnIndex} price question has no per-payer dollar price`);
        }
      }
      if (priorCustomer && customerAsksAccessChoice(priorCustomer.text, priorCustomer.intent) && !(/\bview access\b/i.test(text) && /\bedit access\b/i.test(text))) {
        contentFails.push(`FAIL. Turn ${turn.turnIndex} does not offer view access and edit access`);
      }
      const shippedModel = String(turn.shippedModel || '').trim();
      if (!isBakeoffModelId(shippedModel)) {
        throw new Error(`refused: turn ${turn.turnIndex} shipped model is not a bake-off tier`);
      }
      const rewriteMarked = turn.quality?.rewritten === true || turn.flagged === true;
      if (rewriteMarked && !String(turn.draftModel || '').trim()) {
        throw new Error(`refused: turn ${turn.turnIndex} rewrite is missing draftModel`);
      }
      if (rewriteMarked && !String(turn.rewriteModel || '').trim()) {
        throw new Error(`refused: turn ${turn.turnIndex} rewrite is missing rewriteModel`);
      }
      if (turn.quality?.rewritten === true && !String(turn.rewriteText || '').trim()) {
        throw new Error(`refused: turn ${turn.turnIndex} rewrite is missing the rewrite text`);
      }
      if (turn.flagged === true && !String(turn.rewriteText || '').trim() && !String(turn.rewriteFailReason || '').trim()) {
        throw new Error(`refused: turn ${turn.turnIndex} failed rewrite has no text and no error`);
      }
      if (!turn.fixedOpener && turn.replyProducer !== 'vacation-app-onboarding-opener' && !(Number(turn.sessionE2eMs) > 0)) {
        throw new Error(`refused: turn ${turn.turnIndex} sessionE2eMs is not a real elapsed time`);
      }
      if (!String(turn.draftModel || '').trim() || !isBakeoffModelId(String(turn.draftModel))) {
        throw new Error(`refused: turn ${turn.turnIndex} draftModel is outside the bake-off map`);
      }
      const jevNote = turn.jevNote == null ? '' : String(turn.jevNote).trim();
      const jevNoteReason = String(turn.jevNoteReason || turn.quality?.jevNoteReason || '').trim();
      if (!jevNote) {
        if (!jevNoteReason) throw new Error(`refused: turn ${turn.turnIndex} jevNote is null without a reason`);
      } else if (storedNoteIsScript(jevNote)) {
        throw new Error(`refused: turn ${turn.turnIndex} Jev note is a template`);
      }
      if (String(turn.quality?.comment || '').trim() && storedNoteIsScript(turn.quality.comment)) {
        throw new Error(`refused: turn ${turn.turnIndex} Jev note is a template`);
      }
      const labeledDraft = Number(turn.jevScoreDraft);
      if (!Number.isFinite(labeledDraft) || labeledDraft < 1 || labeledDraft > 5) {
        throw new Error(`refused: turn ${turn.turnIndex} is missing jevScoreDraft`);
      }
      const rewriteRan = turn.quality?.rewritten === true || turn.flagged === true || Boolean(String(turn.rewriteModel || '').trim());
      if (turn.jevScoreRewrite === 0) {
        throw new Error(`refused: quality_not_judged turn ${turn.turnIndex} rewrite score is 0`);
      }
      if (rewriteRan) {
        const rewriteModel = String(turn.quality?.rewriteModel || turn.rewriteModel || '');
        if (!isBakeoffModelId(rewriteModel) || rewriteModel === 'typesafe/jev-1.13') {
          throw new Error(`refused: turn ${turn.turnIndex} rewrite must be the tier model`);
        }
        if (!String(turn.rewriteText || '').trim() && !String(turn.rewriteFailReason || '').trim() && turn.quality?.rewritten === true) {
          throw new Error(`refused: turn ${turn.turnIndex} rewrite is missing the rewrite text`);
        }
        const labeledRewrite = Number(turn.jevScoreRewrite);
        const shippedRewrite = turn.quality?.rewritten === true;
        if (shippedRewrite && (!Number.isFinite(labeledRewrite) || labeledRewrite < 1 || labeledRewrite > 5)) {
          throw new Error(`refused: quality_not_judged turn ${turn.turnIndex} rewrite score is missing`);
        }
        if (!shippedRewrite && turn.jevScoreRewrite != null && (!Number.isFinite(labeledRewrite) || labeledRewrite < 1 || labeledRewrite > 5)) {
          throw new Error(`refused: quality_not_judged turn ${turn.turnIndex} rewrite score is missing`);
        }
        const interimText = String(turn.interimReply?.text || '').trim();
        const interimReal = interimText && !isTemplateInterim(interimText, priorCustomer?.text || '', turn.interimReply?.judge) && turn.interimReply?.model === INTERIM_MODEL;
        if (!interimReal) interimFlags.push(`turn ${turn.turnIndex} rewrite has no real interim reply`);
        const attempt = Array.isArray(turn.rewriteAttempts) ? turn.rewriteAttempts[0] : null;
        if (!attempt || !String(attempt.model || '').trim() || !Number.isFinite(Number(attempt.ms)) || (!String(attempt.text || '').trim() && !String(attempt.error || '').trim())) {
          throw new Error(`refused: turn ${turn.turnIndex} rewrite attempt was not logged`);
        }
        if (turn.quality?.rewritten === true && !rewriteReplacesDraft(turn.quality?.draft || '', text)) {
          throw new Error(`refused: turn ${turn.turnIndex} rewrite is the draft plus a lead line`);
        }
        if (!String(turn.quality?.draft || turn.log?.draftText || '').trim() && turn.quality?.rewritten === true) {
          throw new Error(`refused: turn ${turn.turnIndex} rewrite is missing the true draft`);
        }
      } else if (String(turn.interimReply?.text || '').trim()) {
        throw new Error(`refused: turn ${turn.turnIndex} non-rewrite turn has an interim reply`);
      }
    }
    }
  }
  const intakeCustomer = turns.find((turn) => turn.role === 'customer' && turn.intake === true);
  if (intakeCustomer) {
    const intakeReply = turns.find((turn) => turn.role === 'app' && turn.turnIndex === intakeCustomer.turnIndex + 1);
    const intakeText = String(intakeReply?.text || '');
    const intakeOk = /build(?:ing)? (?:the|your) itinerary/i.test(intakeText) && !postIntakeCollabCopyMissing(intakeText);
    if (!intakeOk) contentFails.push('FAIL. post_intake_itinerary_collab_upsell');
  }
  const commentCounts = {};
  for (const turn of turns) {
    const comment = String(turn.quality?.comment || '').trim();
    if (!comment) continue;
    commentCounts[comment] = (commentCounts[comment] || 0) + 1;
  }
  const repeated = Object.entries(commentCounts).find(([, count]) => count >= 5);
  if (repeated) throw new Error(`refused: Jev comment repeats ${repeated[1]} times`);
  const interim = interimProblems(turns).filter((line) => !/missing an interim reply/.test(line) && !/interim model is not /.test(line));
  if (interim.length) throw new Error(`refused: ${interim[0]}`);
  if (expect === 'app') throw new Error('refused: live transcript ends on a customer turn with no app reply');
  if (contentFails.length) throw new Error(contentFails.join('\n'));
  return { ...doc, targetPerson, turns, contentFails: item34Flags, interimFlags };
}
function item34Finding(turn) { return `turn ${turn.turnIndex} uses split-payment jargon`; }
export function buildTimingSummary(doc) {
  const turns = doc.turns || [];
  const last = turns[turns.length - 1];
  return {
    capture: doc.capture,
    targetPerson: doc.targetPerson,
    sessionE2eMs: last ? Number(last.sessionE2eMs) : null,
    turnCount: turns.length,
    customerTurns: turns.filter((turn) => turn.role === 'customer').length,
    appTurns: turns.filter((turn) => turn.role === 'app').length,
    voiceTurns: turns.filter((turn) => turn.modality === 'voice').length,
    turns: turns.map((turn) => ({
      turnIndex: turn.turnIndex,
      role: turn.role,
      modality: turn.modality,
      latencyMs: Number(turn.latencyMs),
      sessionE2eMs: Number(turn.sessionE2eMs),
      jevRan: turn.jev?.jevRan === true,
      modelTier: turn.jev?.jevRan === true ? turn.jev.modelTier : null,
      routeType: turn.jev?.routeType || null,
      modelId: turn.modelId || turn.model?.responseModel || turn.jev?.responseModel || null,
      jevLatencyMs: Number.isFinite(Number(turn.jevLatencyMs ?? turn.jev?.jevLatencyMs)) ? Number(turn.jevLatencyMs ?? turn.jev?.jevLatencyMs) : null,
      genLatencyMs: Number.isFinite(Number(turn.genLatencyMs ?? turn.model?.genLatencyMs)) ? Number(turn.genLatencyMs ?? turn.model?.genLatencyMs) : null,
      jevBeforeModel: turn.jevBeforeModel === true || turn.jev?.jevBeforeModel === true,
    })),
  };
}

function pdfAscii(value) {
  return String(value ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[^\n\x20-\x7E·]/g, '?');
}

function appTimingLines(turn) {
  const fixed = turn.fixedOpener === true || (turn.replyProducer === LIVE_OPENER_PRODUCER && turn.jev?.jevRan !== true);
  if (fixed || turn.jev?.jevRan !== true) return [];
  const gen = Number(turn.genLatencyMs ?? turn.model?.genLatencyMs);
  const tier = turn.jev?.modelTier;
  const model = turn.modelId || turn.model?.responseModel || turn.jev?.responseModel || 'unknown';
  const backend = String(turn.backend || turn.model?.backend || '').trim();
  return [`timing: gen=${gen}ms · tier=${tier} · model=${model}${backend ? ` · backend=${backend}` : ''}`];
}

function modelIdOf(turn) {
  return String(turn.modelId || turn.model?.responseModel || turn.jev?.responseModel || '').trim();
}

function wrapLines(text, width) {
  const out = [];
  for (const paragraph of pdfAscii(text).split('\n')) {
    let rest = paragraph;
    if (!rest) {
      out.push('');
      continue;
    }
    while (rest.length > width) {
      let cut = rest.lastIndexOf(' ', width);
      if (cut < 1) cut = width;
      out.push(rest.slice(0, cut));
      rest = rest.slice(cut).replace(/^ /, '');
    }
    out.push(rest);
  }
  return out;
}

export function assessPackShape(doc, options = {}) {
  const checked = options.skipAssert ? doc : assertLiveTranscript(doc, options);
  const summary = buildTimingSummary(checked);
  const missingAppOpen = checked.turns[0]?.role !== 'app';
  const corpus = (checked.turns || []).map((turn) => turn.text || '').join('\n');
  const inferredTrip = /big island/i.test(corpus) ? 'Big Island' : '';
  const trip = String(options.trip || checked.tripTitle || checked.trip || inferredTrip).trim() || 'untitled';
  const head = String(options.head || checked.head || 'not-recorded');
  const dpl = String(options.dpl || checked.dpl || 'not-recorded');
  const tierCounts = {};
  const modelIds = new Set();
  let generated = 0;
  let jevFirst = 0;
  for (const turn of checked.turns) {
    if (turn.role !== 'app' || turn.jev?.jevRan !== true) continue;
    generated += 1;
    const key = String(turn.jev.modelTier);
    tierCounts[key] = (tierCounts[key] || 0) + 1;
    const modelId = modelIdOf(turn);
    if (modelId) modelIds.add(modelId);
    if (turn.jevBeforeModel === true || turn.jev?.jevBeforeModel === true) jevFirst += 1;
  }
  const tiersUsed = Object.keys(tierCounts).sort();
  const modelsUsed = [...modelIds].sort();
  const voiceStatus = summary.voiceTurns > 0
    ? `${summary.voiceTurns} voice turn(s) in this live transcript`
    : 'PARTIAL: no voice/STT turn in this live transcript';
  return {
    status: missingAppOpen || checked.contentFails?.length ? 'PARTIAL' : 'DONE',
    missing_app_open: missingAppOpen,
    missing_app_open_next: missingAppOpen
      ? 'Next live session must capture an app line the customer already saw before the first customer turn (onboarding opener). Do not invent that line.'
      : null,
    pack_id: `live-dialog-${summary.turnCount}`,
    trip,
    trip_title_source: (options.trip || checked.tripTitle || checked.trip || inferredTrip) ? (inferredTrip && !(options.trip || checked.tripTitle || checked.trip) ? 'inferred' : 'provided') : 'untitled_not_inferred',
    source: 'live-app',
    capture: checked.capture,
    sessionToken: checked.sessionToken || null,
    targetPerson: checked.targetPerson,
    head,
    dpl,
    voiceStatus,
    summary,
    tierCounts,
    tiersUsed,
    modelsUsed,
    jevFirst: generated > 0 && jevFirst === generated,
    grading: 'live text only',
  };
}

function percentile(values, p) {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (!sorted.length) return null;
  if (p === 50) return trueMedian(sorted);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

function generatedAppTurns(doc) {
  return (doc.turns || []).filter((turn) => turn.role === 'app' && turn.jev?.jevRan === true);
}

function packPages(doc, shape) {
  const name = doc.targetPerson;
  const summary = shape.summary;
  const tiersUsed = (shape.tiersUsed || []).join(', ') || 'none';
  const modelsUsed = (shape.modelsUsed || []).join(', ') || 'none';
  const generated = generatedAppTurns(doc);
  const gens = generated.map((turn) => Number(turn.genLatencyMs ?? turn.model?.genLatencyMs));
  const p50 = percentile(gens, 50);
  const p95 = percentile(gens, 95);
  const speed = p50 ? (V6_GPT5_MINI_P50_MS / p50).toFixed(1) : 'n/a';
  const map = bakeoffTierModels();
  const roster = ROSTER_NAMES.filter((person) => (doc.turns || []).some((turn) => String(turn.text || '').includes(person)));
  const cover = [
    `Dialog Pack - ${shape.trip} v7 Tier 1-4`,
    `pack_id: ${shape.pack_id}`,
    `turns=${summary.turnCount} (customer ${summary.customerTurns} / app ${summary.appTurns})`,
    'no_gpt5mini: True',
    'source=live-app (not sim)',
    `tiers used: ${tiersUsed}`,
    `models used: ${modelsUsed}; backends: ${[...new Set((doc.turns || []).filter((turn) => turn.role === 'app').map((turn) => String(turn.backend || turn.model?.backend || '').trim()).filter(Boolean))].sort().join(', ') || 'none'}`,
    '',
    'SPEED',
    'gen-only is model generation time. It is not the time the customer waited.',
    'real per-turn latency is the stored turn latency, including Jev, the draft, and any rewrite.',
    'metric | v6 gpt-5-mini gen-only | this session gen-only | this session real per-turn',
    `p50 ms | ${V6_GPT5_MINI_P50_MS} | ${p50 ?? 'n/a'} | ${percentile(generated.map((turn) => Number(turn.latencyMs)), 50) ?? 'n/a'}`,
    `p95 ms | ${V6_GPT5_MINI_P95_MS} | ${p95 ?? 'n/a'} | ${percentile(generated.map((turn) => Number(turn.latencyMs)), 95) ?? 'n/a'}`,
    `v6 gen p50 is ${speed}× this gen-only median | 1x | ${speed}x | n/a`,
    `session wall time ms | n/a | n/a | ${summary.sessionE2eMs ?? 'n/a'}`,
    '',
    'Per-tier models',
    'tier | model',
    ...[1, 2, 3, 4].map((tier) => `T${tier} | ${map[tier]}`),
    '',
    'Per-tier mean overall',
    'tier | model | turns | mean gen ms',
    ...[1, 2, 3, 4].map((tier) => {
      const rows = generated.filter((turn) => Number(turn.jev?.modelTier) === tier);
      const mean = rows.length
        ? Math.round(rows.reduce((sum, turn) => sum + Number(turn.genLatencyMs ?? turn.model?.genLatencyMs ?? 0), 0) / rows.length)
        : 'n/a';
      return `T${tier} | ${map[tier]} | ${rows.length} | ${mean}`;
    }),
    '',
    'TIMINGS',
    'turn | tier | jev ms | model | gen ms',
    ...(generated.length
      ? generated.map((turn) => {
        const gen = Number(turn.genLatencyMs ?? turn.model?.genLatencyMs);
        const jev = Number(turn.jevLatencyMs ?? turn.jev?.jevLatencyMs);
        const model = modelIdOf(turn);
        return `${turn.turnIndex} | ${turn.jev?.modelTier} | ${jev} | ${model} | ${gen}`;
      })
      : ['none']),
    '',
    'Roster / Collaborators',
    roster.length ? `named in this live transcript: ${roster.join(', ')}` : 'named in this live transcript: none recorded',
  ];
  const meta = [
    'Meta',
    'source=live-app (not sim)',
    `pack_id: ${shape.pack_id}`,
    `turns: ${summary.turnCount}`,
    `tiers used: ${tiersUsed}`,
    `models used: ${modelsUsed}; backends: ${[...new Set((doc.turns || []).filter((turn) => turn.role === 'app').map((turn) => String(turn.backend || turn.model?.backend || '').trim()).filter(Boolean))].sort().join(', ') || 'none'}`,
    'session: withheld',
    `HEAD: ${shape.head}`,
    `dpl: ${shape.dpl}`,
    `voice: ${shape.voiceStatus}`,
    `status: ${shape.status}`,
    `missing_app_open: ${shape.missingAppOpen === true || shape.missing_app_open === true}`,
    `jev_first: ${shape.jevFirst === true ? 'yes' : 'no'}`,
    `session_e2e_ms: ${summary.sessionE2eMs}`,
    shape.missing_app_open
      ? 'APP open: missing from this live transcript. Not invented.'
      : 'APP open: stored live opener before the first customer line.',
    shape.missing_app_open_next || '',
  ].filter((line) => line !== undefined);
  const transcript = [];
  for (const turn of doc.turns) {
    const label = turn.role === 'app' ? `APP to ${name}:` : `${name}:`;
    transcript.push(label);
    if (turn.role === 'app' && Array.isArray(turn.beats)) {
      for (const beat of turn.beats) {
        const value = String(beat || '').trim();
        if (value) transcript.push(`beat: ${value}`);
      }
    }
    transcript.push(...wrapLines(turn.role === 'customer' && turn.appError ? `${turn.text}\napp status: ${turn.appStatus || 'reply_unavailable'} error: ${turn.appError} model: ${turn.customerModel || 'none'}` : turn.text, 88));
    if (turn.role === 'app') transcript.push(...appTimingLines(turn));
    transcript.push('');
  }
  const notes = [
    'Correction notes',
    '',
    'Blank page for a highlight pass.',
    'No invented app copy on this page.',
  ];
  return [cover, meta, transcript, notes].map((lines) => lines.flatMap((line) => wrapLines(line, 92)));
}

export function formatLiveTimingLine({ gen, model, tier, jevMs, maxTokens, backend = '' }, options = {}) {
  const allowed = abReplyBackends(options);
  const line = `timing: jev=${jevMs}ms gen=${gen}ms model=${model} tier=${tier} max_tokens=${maxTokens}${allowed.includes(backend) ? ` backend=${backend}` : ''}`;
  if (/zev/i.test(line)) throw new Error('refused: timing line contained zev');
  const pattern = new RegExp(`^timing: jev=\\d+ms gen=\\d+ms model=\\S+ tier=[1-4] max_tokens=\\d+( backend=(${allowed.map((item) => item.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')}))?$`);
  if (!pattern.test(line)) {
    throw new Error('refused: timing line is not jev first then model');
  }
  return line;
}

export function assertRosterRoleBlock(doc) {
  const party = completeRosterParty(doc);
  const lines = rosterLines({ ...doc, party });
  const blob = lines.join('\n');
  const corpus = (doc?.turns || []).filter((turn) => turn?.role !== 'app').map((turn) => String(turn?.text || '')).join('\n');
  const needsBlock = (/Torren/i.test(corpus) && /Marcus Chen/i.test(corpus) && /Aunt Jean/i.test(corpus))
    || ((party.preference_subjects || []).length && ((party.viewers || []).length || (party.editors || []).length));
  if (needsBlock && (!/Kids \(silent\):/.test(blob) || !/\bViewer:/.test(blob) || !/\bEditor:/.test(blob))) {
    throw new Error('refused: roster_role_block missing Kids, Viewer, or Editor');
  }
  return lines;
}

export function trueMedian(values) {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2) return sorted[mid];
  return Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function timingStats(values) {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (!sorted.length) return { count: 0, p50: 'n/a', p95: 'n/a', mean: 'n/a', max: 'n/a' };
  const pick = (p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
  const mean = Math.round(sorted.reduce((sum, value) => sum + value, 0) / sorted.length);
  const median = trueMedian(sorted);
  return { count: sorted.length, p50: median ?? 'n/a', p95: pick(95), mean, max: sorted[sorted.length - 1] };
}

export function rosterLines(doc) {
  const party = doc?.party || {};
  const primary = party.primary || {};
  const owner = primary.name || doc?.customerName || doc?.targetPerson || 'unknown';
  const lines = [`Owner: ${owner} (${primary.role || 'Owner'})`];
  const collaborators = Array.isArray(party.collaborators) ? party.collaborators : [];
  if (collaborators.length) {
    lines.push(`Collaborators: ${collaborators.map((person) => (person.payer ? `${person.name} (payer=${person.payer})` : person.name)).join(', ')}`);
  }
  const kids = Array.isArray(party.preference_subjects) ? party.preference_subjects : [];
  if (kids.length) lines.push(`Kids (silent): ${kids.map((kid) => `${kid.name} ${kid.age}`).join(', ')}`);
  const viewers = Array.isArray(party.viewers) ? party.viewers : [];
  const editors = Array.isArray(party.editors) ? party.editors : [];
  if (viewers.length || editors.length) {
    lines.push(`Viewer: ${viewers.map((person) => person.name).join(', ')} · Editor: ${editors.map((person) => person.name).join(', ')}`);
  }
  return lines;
}

export function dialogPackTitle(trip) {
  const raw = String(trip || '').trim();
  if (/^Dialog Pack\b/.test(raw)) return raw;
  const label = raw.replace(/\s+v7(?:\s+Tier\s+1[–-]4)?\s*$/i, '').trim() || 'untitled';
  return `Dialog Pack \u2014 ${label} v7 Tier 1\u20134`;
}

export function liveV7Pack(doc, shape) {
  const orderedTurns = orderedDialogTurns(doc.turns);
  const generated = orderedTurns.filter((turn) => turn.role === 'app' && turn.jev?.jevRan === true);
  const labeledOf = (turn) => {
    const raw = Number(turn.quality?.scoreRaw);
    if (Number.isFinite(raw)) {
      const labeled = Math.round((raw + 1) * 1000) / 1000;
      if (labeled >= 1 && labeled <= 5) return labeled;
    }
    const score = Number(turn.quality?.score);
    return Number.isFinite(score) && score >= 1 && score <= 5 ? score : null;
  };
  const scores = generated.map(labeledOf).filter((score) => score != null);
  const meanQuality = scores.length ? (scores.reduce((sum, score) => sum + score, 0) / scores.length).toFixed(3) : '0';
  const bins = scores.map((score) => Math.max(1, Math.min(5, Math.round(score))));
  const histogram = [5, 4, 3, 2, 1].map((score) => `${score}×${bins.filter((item) => item === score).length}`).join(', ');
  const needsRepair = scores.filter((score) => score <= 2).length;
  const responseReady = Number(meanQuality) >= 3 && !doc.contentFails?.length;
  const gens = generated.map((turn) => Number(turn.genLatencyMs ?? turn.model?.genLatencyMs));
  const overall = timingStats(gens);
  const map = bakeoffTierModels();
  const trip = shape.trip || 'untitled';
  const title = dialogPackTitle(trip);
  const timingRows = [
    ['Pack', 'Model(s)', 'n', 'p50 ms', 'p95 ms', 'mean ms', 'max ms'],
    ['v6', 'openai/gpt-5-mini', '23', '28834', '39693', '27833', '44762'],
    ['v7 overall', 'T1–4 cycle', String(overall.count), String(overall.p50), String(overall.p95), String(overall.mean), String(overall.max)],
  ];
  for (const tier of [1, 2, 3, 4]) {
    const rows = generated.filter((turn) => Number(turn.jev?.modelTier) === tier);
    const stats = timingStats(rows.map((turn) => Number(turn.genLatencyMs ?? turn.model?.genLatencyMs)));
    timingRows.push([`v7 T${tier}`, map[tier], String(stats.count), String(stats.p50), String(stats.p95), String(stats.mean), String(stats.max)]);
  }
  const speed = Number.isFinite(Number(overall.p50)) && Number(overall.p50) > 0
    ? (V6_GPT5_MINI_P50_MS / Number(overall.p50)).toFixed(2)
    : 'n/a';
  const realTurn = timingStats(generated.map((turn) => realTurnLatencyMs(turn)));
  const wall = shape.summary.sessionE2eMs ?? 'n/a';
  timingRows.push(['v7 real per-turn', 'latencyMs', String(realTurn.count), String(realTurn.p50), String(realTurn.p95), String(realTurn.mean), String(realTurn.max)]);
  const name = String(doc.targetPerson || 'customer').toUpperCase();
  return attachSsrToDialogPack({
    title,
    deploy_banner: String(doc.deployBanner || '').trim(),
    build_vs_tip: String(doc.buildVsTip || '').trim(),
    void: doc.void === true || String(doc.deployBanner || '').startsWith('VOID'),
    content_fails: doc.contentFails || [],
    interim_flags: Array.isArray(doc.interimFlags) ? doc.interimFlags : [],
    pack_id: shape.pack_id,
    footer_id: shape.pack_id,
    turns_line: `turns=${shape.summary.turnCount} (customer ${shape.summary.customerTurns} / app ${shape.summary.appTurns}) · session wall time ${wall}ms`,
    cover_fit: [
      `tiers used: ${(shape.tiersUsed || []).join(', ') || 'none'}`,
      `models used: ${(shape.modelsUsed || []).join(', ') || 'none'}; backends: ${[...new Set((doc.turns || []).filter((turn) => turn.role === 'app').map((turn) => String(turn.backend || turn.model?.backend || '').trim()).filter(Boolean))].sort().join(', ') || 'none'}`,
      ...[1, 2, 3, 4].map((tier) => `T${tier} ${map[tier]}`),
    ],
    headline: `Live app capture. Jev judged every generated reply on the labeled scale (raw + 1), the 1-5 criterion legend. The mean is that labeled scale. v6 3.913 is a different scale. Session wall time is ${wall}ms. The timing table median is gen-only. Real per-turn latency, including both Jev calls on a rewrite, is the last row.`,
    quality_rows: [
      ['Metric', 'v6 gpt-5-mini', 'v7 Tier 1–4'],
      ['App turns', '23', String(generated.length)],
      ['Mean overall_quality', '3.913 (different scale)', meanQuality],
      ['Histogram (overall)', '5×6, 4×13, 2×4', histogram],
      ['needs_repair', '15', String(needsRepair)],
      ['Dialog rollup overall', '3', meanQuality],
      ['Dialog needs_repair', 'True', needsRepair > 0 ? 'True' : 'False'],
      ['Dialog response_ready', 'False', responseReady ? 'True' : 'False'],
    ],
    tier_rows: [
      ['Tier', 'Model', 'Mean overall'],
      ...[1, 2, 3, 4].map((tier) => {
        const tierScores = generated.filter((turn) => Number(turn.jev?.modelTier) === tier).map(labeledOf).filter((score) => score != null);
        const tierMean = tierScores.length
          ? (tierScores.reduce((sum, score) => sum + score, 0) / tierScores.length).toFixed(3)
          : '0';
        return [`T${tier}`, map[tier], tierMean];
      }),
    ],
    timing_rows: timingRows,
    speedup: `gen-only median is ${overall.p50}ms. The v6 gen-only p50 of ${V6_GPT5_MINI_P50_MS}ms is ${speed}× this session's gen-only median. Real per-turn latency median is ${realTurn.p50}ms and counts both Jev calls on a rewrite turn. Session wall time is ${wall}ms. gen-only is not the time the customer waited.`,
    recipe: [
      ['mode', 'live-app'],
      ['canonical', 'tier_models.json'],
      ['no_gpt5mini', 'True'],
      ['no_freestyle_app', 'True'],
      ['no_dialog_app_respond', 'True'],
      ['no_dialog_vacation_test_turn', 'True'],
      ['source', 'live-vacation-app'],
      ['tier_models', 'dialog-runners/tier_models.json'],
    ],
    roster: assertRosterRoleBlock(doc),
    beats: formatPriorityBeatIndex({ ...doc, turns: orderedTurns }),
    priority_beat_index: collectPriorityBeatIndex({ ...doc, turns: orderedTurns }),
    judge: `response_ready=${responseReady} · needs_repair=${needsRepair > 0}. scores: mean ${meanQuality} on the Jev labeled scale (raw + 1). Jev scored every generated reply.`,
    turns: [...orderedTurns.map((turn, index) => {
      const app = turn.role === 'app';
      const generatedTurn = app && turn.jev?.jevRan === true;
      const priorCustomer = orderedTurns.slice(0, index).reverse().find((item) => item.role === 'customer') || null;
      const beat = turnBeatLabel(turn, priorCustomer);
      const model = modelIdOf(turn);
      const meta = [`n=${turn.turnIndex}`, `beat=${beat}`];
      if (generatedTurn) meta.push(`model=${model}`, `tier=${turn.jev.modelTier}`);
      else if (app && (turn.fixedOpener === true || turn.replyProducer === LIVE_OPENER_PRODUCER)) meta.push('model=non-model greeting');
      else if (app && turn.replyProducer === LIVE_MCP_CHAT_PRODUCER) meta.push('model=mcp workflow');
      const gen = Number(turn.genLatencyMs ?? turn.model?.genLatencyMs);
      const jevMs = Number(turn.jevLatencyMs ?? turn.jev?.jevLatencyMs);
      const maxTokens = Number(turn.maxTokens ?? turn.model?.maxTokens ?? 900);
      const speaker = app ? 'APP' : String(turn.speakerName || name).split(/\s+/)[0].toUpperCase();
      return {
        label: `T${turn.turnIndex} ${speaker}`, meta: meta.join(' · '), app, text: String(turn.text || ''),
        item34_flag: doc.contentFails?.includes(item34Finding(turn)) ? item34Finding(turn) : '',
        rewrite_label: shippedRewriteLabel(turn), jev_ran: generatedTurn ? jevRanLine(turn) : '',
        producer_log: app ? producerLogLine(turn) : '', quality: generatedTurn ? qualityBar(turn) : '',
        interim_flag: (doc.interimFlags || []).includes(`turn ${turn.turnIndex} rewrite has no real interim reply`) ? `FLAG. turn ${turn.turnIndex} rewrite has no real interim reply. Not invented.` : '',
        timing: generatedTurn ? formatLiveTimingLine({ gen, model, tier: turn.jev.modelTier, jevMs, maxTokens, backend: String(turn.backend || turn.model?.backend || '').trim() }) : '',
      };
    }), ...(doc.flaggedTurns || []).map((turn) => ({
      label: `CUSTOMER LINE ${turn.n} FLAG`,
      meta: `${turn.reason}${turn.code ? ` (${turn.code})` : ''}${turn.httpStatus ? ` · HTTP ${turn.httpStatus}` : ''}`,
      app: false, text: String(turn.text || ''),
    }))],
  }, doc.ssrSummary || doc.ssr || null);
}

function jevRanLine(turn) {
  const model = String(turn.quality?.model || 'typesafe/jev-1.13');
  const score = Number.isFinite(Number(turn.quality?.score)) ? Number(turn.quality.score) : Number(turn.jevScoreDraft);
  const shown = Number.isFinite(score) ? (Number.isInteger(score) ? String(score) : String(Math.round(score * 1000) / 1000)) : '';
  const judgeMs = Number(turn.quality?.judgeMs ?? turn.modelLatency?.jevDraft);
  const ms = Number.isFinite(judgeMs) ? Math.round(judgeMs) : 0;
  const disposition = String(turn.jevDisposition || turn.quality?.disposition || 'none');
  const focus = String(turn.jevFixFocus || turn.quality?.jevFocus || 'none');
  return `jevRan: true · model ${model} · score ${shown} · judge ${ms}ms · disposition ${disposition} · fix_focus ${focus}`;
}

function realTurnLatencyMs(turn) {
  const stored = Number(turn.latencyMs);
  const latency = turn.modelLatency || {};
  const bothJev = Number(latency.jevDraft) + Number(latency.jevRewrite);
  if (Number.isFinite(bothJev) && bothJev > 0 && Number.isFinite(stored)) return stored;
  return stored;
}

function producerLogLine(turn) {
  const latency = turn.modelLatency || {};
  const interim = turn.interimReply && typeof turn.interimReply === 'object' ? turn.interimReply : {};
  return [
    `draftModel: ${turn.draftModel || ''}`,
    `rewriteModel: ${turn.rewriteModel || 'none'}`,
    `shippedModel: ${turn.shippedModel || ''}`,
    `jevScoreDraft: ${turn.jevScoreDraft == null ? 'null' : turn.jevScoreDraft}`,
    `jevScoreRewrite: ${turn.jevScoreRewrite ?? 'none'}`,
    `jevNote: ${turn.jevNote == null || String(turn.jevNote).trim() === '' ? 'null' : turn.jevNote}`,
    `jevNoteReason: ${turn.jevNoteReason || 'none'}`,
    `interimReply.text: ${interim.text || 'none'}`,
    `interimReply.model: ${interim.model || 'none'}`,
    `interimReply.ms: ${interim.ms == null ? 'null' : Number(interim.ms)}`,
    `genOnlyMs: draft=${latency.draft == null ? 'null' : latency.draft} rewrite=${latency.rewrite == null ? 'null' : latency.rewrite}`,
    `realPerTurnMs: ${turn.latencyMs == null ? 'null' : Number(turn.latencyMs)}`,
    `sessionE2eMs: ${turn.sessionE2eMs == null ? 'null' : Number(turn.sessionE2eMs)}`,
    `rewriteFailReason: ${turn.rewriteFailReason || 'none'}`,
    `rewriteAttempt: ${Array.isArray(turn.rewriteAttempts) && turn.rewriteAttempts[0] ? `${turn.rewriteAttempts[0].model || ''} ${turn.rewriteAttempts[0].ms}ms ${turn.rewriteAttempts[0].error || 'ok'}` : 'none'}`,
    `flagged: ${turn.held === true ? 'held' : turn.flagged === true}`,
    `held: ${turn.held === true}`,
    `jevScoreRaw: ${printedRaw(turn.jevScoreRaw == null ? turn.quality?.scoreRaw : turn.jevScoreRaw)}`,
    `jevDisposition: ${turn.jevDisposition || turn.quality?.disposition || 'none'}`,
    `jevFixFocus: ${turn.jevFixFocus || turn.quality?.jevFocus || 'none'}`,
    `draftJevScoreRaw: ${printedRaw(turn.draftJevScoreRaw)}`,
    `draftJevDisposition: ${turn.draftJevDisposition || 'none'}`,
    `draftJevFixFocus: ${turn.draftJevFixFocus || 'none'}`,
    `rewriteJevScoreRaw: ${turn.rewriteJevScoreRaw == null ? 'null' : Number(turn.rewriteJevScoreRaw)}`,
    `rewriteJevDisposition: ${turn.rewriteJevDisposition || 'none'}`,
    `rewriteJevFixFocus: ${turn.rewriteJevFixFocus || 'none'}`,
    `draftFactCheck: ${turn.draftFactCheck || 'none'}`,
    `rewriteFactCheck: ${turn.rewriteFactCheck || 'none'}`,
    `rejudgeMs: ${turn.rejudgeMs == null ? 'null' : Number(turn.rejudgeMs)}`,
    `savedTrip: ${turn.savedTrip ? JSON.stringify(turn.savedTrip) : 'null'}`,
    `appModel: ${turn.modelId || turn.model?.responseModel || 'none'}`,
    `appCost: ${turn.appCost == null ? 'none' : turn.appCost}`,
    `customerCost: ${turn.customerCost == null ? 'none' : turn.customerCost}`,
    `qaRating: ${turn.qaRating || 'slot'}`,
    `survey: ${turn.survey ? JSON.stringify(turn.survey) : 'none'}`,
  ].join(' | ');
}

function printedRaw(value) {
  if (value == null || value === '') return 'null';
  const number = Number(value);
  return Number.isFinite(number) ? String(number) : 'none';
}

function qualityBar(turn) {
  const score = turn?.qualityLine != null ? String(turn.qualityLine) : formatQualityLine(turn.quality);
  const held = turn?.heldRewriteLine != null ? String(turn.heldRewriteLine) : heldRewriteLine(turn);
  if (score && held) return `${score} · ${held}`;
  return score || held;
}

export function shippedRewriteLabel(turn) {
  if (!turn || turn.held === true || turn.quality?.rewritten !== true) return '';
  if (turn.rewriteCredit != null) return String(turn.rewriteCredit);
  return rewriteCreditLabel(turn.rewriteModel || turn.quality?.rewriteModel, turn.rewriterChange || turn.quality?.rewriterChange);
}

function foldPdfText(value) {
  return String(value || '')
    .replace(/\u2019/g, "'")
    .replace(/\u2018/g, "'")
    .replace(/\u201c/g, '"')
    .replace(/\u201d/g, '"')
    .replace(/\u2014/g, '-')
    .replace(/\u2013/g, '-')
    .replace(/\u02bb/g, "'")
    .replace(/\u02bc/g, "'")
    .replace(/\u2026/g, '...')
    .replace(/\s+/g, ' ')
    .trim();
}

export function jevRewriteLabelCounts(doc, pdfText) {
  const rewritten = (doc?.turns || []).filter((turn) => shippedRewriteLabel(turn));
  const pdf = foldPdfText(pdfText);
  const rewriteLabels = rewritten.filter((turn) => {
    const label = foldPdfText(shippedRewriteLabel(turn));
    return label && pdf.includes(label);
  }).length;
  return { rewrittenTurns: rewritten.length, rewriteLabels, ok: rewritten.length === rewriteLabels };
}

export function assertJevRewriteLabels(doc, pdfText) {
  const counts = jevRewriteLabelCounts(doc, pdfText);
  if (!counts.ok) {
    throw new Error(`refused: bar 15 rewritten turns ${counts.rewrittenTurns} but PDF labels ${counts.rewriteLabels}`);
  }
  return counts;
}

export function renderLiveTranscriptPdf(doc, options = {}) {
  if (options.fallbackStored) return renderFallbackStoredDialogPdf(doc, options);
  let refusal = '';
  let checked = doc;
  if (options.recordRefusals) {
    try { checked = assertLiveTranscript(doc, options); } catch (error) { refusal = error.message; checked = doc; }
  } else {
    checked = assertLiveTranscript(doc, options);
  }
  checked = {
    ...checked,
    void: doc.void === true || String(doc.deployBanner || '').startsWith('VOID'),
    deployBanner: [doc.deployBanner, refusal].filter(Boolean).join(' '),
  };
  let pack;
  try {
    const shape = assessPackShape(checked, { ...options, skipAssert: Boolean(refusal) });
    pack = liveV7Pack(checked, shape);
  } catch (error) {
    if (options.recordRefusals) return renderFallbackStoredDialogPdf(checked, options);
    throw error;
  }
  const script = fileURLToPath(new URL('./live_v7_dialog_pdf.py', import.meta.url));
  const args = !refusal && options.recordItem34 && pack.content_fails.length ? [script, '--record-item34'] : [script];
  const result = spawnSync('python3', args, { input: JSON.stringify(pack), maxBuffer: 16 * 1024 * 1024 });
  if (result.status !== 0) {
    if (options.recordRefusals) return renderFallbackStoredDialogPdf(checked, options);
    throw new Error(`refused: v7 PDF chrome failed: ${result.stderr?.toString() || result.status}`);
  }
  const pdf = Buffer.from(result.stdout);
  if (options.recordRefusals) {
    try { assertJevRewriteLabels(checked, extractPdfText(pdf)); } catch (error) { void error; }
  } else {
    assertJevRewriteLabels(checked, extractPdfText(pdf));
  }
  return pdf;
}

export function extractPdfText(buffer) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-pdf-text-'));
  const file = path.join(dir, 'in.pdf');
  fs.writeFileSync(file, Buffer.from(buffer));
  const result = spawnSync('python3', ['-c', 'from pypdf import PdfReader; import sys; print("\\n".join((p.extract_text() or "") for p in PdfReader(sys.argv[1]).pages))', file], { encoding: 'utf8' });
  fs.rmSync(dir, { recursive: true, force: true });
  if (result.status !== 0) throw new Error(result.stderr || 'pdf text extract failed');
  return result.stdout;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function transcriptFromJsonl(file) {
  const lines = fs.readFileSync(file, 'utf8').split('\n').map((line) => line.trim()).filter(Boolean);
  if (lines.length === 0) throw new Error('refused: Dialog PDF needs a live transcript document');
  const header = JSON.parse(lines[0]);
  const turns = lines.slice(1).map((line) => {
    const row = JSON.parse(line);
    if (row.type === 'turn') {
      const { type, ...turn } = row;
      return turn;
    }
    return row;
  });
  return { ...header, turns: header.turns || turns };
}

function parseArgs(argv) {
  const out = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) out[key] = true;
    else {
      out[key] = value;
      index += 1;
    }
  }
  return out;
}

async function loadTranscript(args) {
  if (args.transcript) return readJson(args.transcript);
  if (args.jsonl) return transcriptFromJsonl(args.jsonl);
  if (args.session) return loadLiveTranscriptByToken(sql(process.env), args.session);
  throw new Error('refused: pass --transcript, --jsonl, or --session. Dialog PDF will not invent a transcript.');
}

function qaInput(doc, shape) {
  return {
    pack_id: shape.pack_id,
    source: 'live-app',
    grading: 'live text only',
    status: shape.status,
    ...(doc.contentFails?.length ? { content_fails: doc.contentFails } : {}),
    missing_app_open: shape.missing_app_open,
    missing_app_open_next: shape.missing_app_open_next,
    sessionToken: shape.sessionToken,
    targetPerson: shape.targetPerson,
    trip: shape.trip,
    head: shape.head,
    dpl: shape.dpl,
    voice: shape.voiceStatus,
    capture: shape.capture,
    priority_beats: collectPriorityBeatIndex(doc),
    turns: orderedDialogTurns(doc.turns).map((turn) => ({
      n: turn.turnIndex,
      speaker: turn.role === 'app' ? `APP to ${doc.targetPerson}` : doc.targetPerson,
      role: turn.role,
      modality: turn.modality,
      text: turn.text,
      latency_ms: Number(turn.latencyMs),
      session_e2e_ms: Number(turn.sessionE2eMs),
      jevRan: turn.jev?.jevRan === true,
      tier: turn.jev?.jevRan === true ? turn.jev.modelTier : null,
      route: turn.jev?.routeType || null,
      modelId: turn.modelId || turn.model?.responseModel || turn.jev?.responseModel || null,
      jevLatencyMs: Number.isFinite(Number(turn.jevLatencyMs ?? turn.jev?.jevLatencyMs)) ? Number(turn.jevLatencyMs ?? turn.jev?.jevLatencyMs) : null,
      genLatencyMs: Number.isFinite(Number(turn.genLatencyMs ?? turn.model?.genLatencyMs)) ? Number(turn.genLatencyMs ?? turn.model?.genLatencyMs) : null,
      jevBeforeModel: turn.jevBeforeModel === true || turn.jev?.jevBeforeModel === true,
    })),
  };
}

function exitUntrusted(error) {
  process.stderr.write(`${error?.message || error}\n`);
  process.exit(2);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.out) throw new Error('refused: --out PDF path is required');
  const recordItem34 = args['record-item34'] === true;
  const fallbackStored = args['fallback-stored'] === true;
  const loaded = await loadTranscript(args);
  const transcript = fallbackStored ? { ...loaded, turns: orderedDialogTurns(loaded?.turns) } : assertLiveTranscript(loaded, { recordItem34 });
  let driveSha = '';
  if (!args.fixture && !fallbackStored) {
    try {
      driveSha = driveShaFromTranscript(transcript);
      transcript.buildVsTip = buildUsedVsTipLine(driveSha, readTipSha());
      transcript.deployBanner = driveBanner(driveSha);
    } catch (error) {
      if (!isUntrustedPack(error)) throw error;
      exitUntrusted(error);
    }
  }
  const shape = assessPackShape(transcript, { trip: args.trip, head: args.head, dpl: args.dpl, recordItem34, skipAssert: fallbackStored });
  const pdf = renderLiveTranscriptPdf(transcript, { trip: args.trip, head: args.head, dpl: args.dpl, recordItem34, fallbackStored });
  const labelCounts = jevRewriteLabelCounts(transcript, extractPdfText(pdf));
  const rendered = extractPdfText(pdf);
  if (driveSha && (!rendered.includes(driveSha) || !rendered.includes('build used vs tip:'))) {
    exitUntrusted(new Error('untrusted: dialog PDF does not print the drive build'));
  }
  fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
  fs.writeFileSync(args.out, pdf);
  if (driveSha && !pdfTextHasSha(args.out, driveSha)) {
    fs.unlinkSync(args.out);
    exitUntrusted(new Error('untrusted: dialog PDF on disk does not print the drive build'));
  }
  const failLines = Array.isArray(transcript.contentFails) ? transcript.contentFails : [];
  const failsPath = args.fails || String(args.out).replace(/\.pdf$/i, '.content-fails.txt');
  const noted = [...failLines, ...(transcript.interimFlags || []).map((line) => `FLAG. ${line}. Not invented.`)];
  fs.writeFileSync(failsPath, `${noted.length ? noted.join('\n') : 'Content checks: none.'}\n`);
  if (args.verify) {
    fs.appendFileSync(args.verify, `\n## Dialog content checks\n\n${failLines.length ? failLines.map((line) => `- ${line}`).join('\n') : '- Content checks: none.'}\n`);
  }
  if (args.dump) fs.writeFileSync(args.dump, `${JSON.stringify(transcript, null, 2)}\n`);
  if (args.jsonlOut) fs.writeFileSync(args.jsonlOut, transcriptToJsonl(transcript));
  if (args.timing) fs.writeFileSync(args.timing, `${JSON.stringify(buildTimingSummary(transcript), null, 2)}\n`);
  if (args.state) fs.writeFileSync(args.state, `${JSON.stringify(qaInput(transcript, shape), null, 2)}\n`);
  process.stdout.write(`${JSON.stringify({
    ok: true,
    status: shape.status,
    missing_app_open: shape.missing_app_open,
    out: path.resolve(args.out),
    pack_id: shape.pack_id,
    turns: transcript.turns.length,
    rewrittenTurns: labelCounts.rewrittenTurns,
    rewriteLabels: labelCounts.rewriteLabels,
    contentFails: failLines,
    interimFlags: transcript.interimFlags || [],
    targetPerson: transcript.targetPerson,
    sessionE2eMs: shape.summary.sessionE2eMs,
  })}\n`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((error) => {
    fail(error);
    process.exit(process.exitCode || 1);
  });
}
