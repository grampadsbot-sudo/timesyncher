#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LIVE_OPENER_PRODUCER,
  LIVE_REPLY_PRODUCER,
  LIVE_TRANSCRIPT_CAPTURE,
} from '../src/vacation/live-app-turn.mjs';
import { extractMinimalPdfText } from '../src/vacation/minimal-text-pdf.mjs';
import {
  isKeepsakeReportPlace,
  placeNamesForReport,
  renderSharedTripReportPdf,
} from '../src/vacation/shared-trip-report-pdf.mjs';
import {
  collectPriorityBeatIndex,
  extractPdfText,
  formatPriorityBeatIndex,
  liveV7Pack,
  assessPackShape,
  renderFallbackStoredDialogPdf,
  renderLiveTranscriptPdf,
} from './live-transcript-dialog-pdf.mjs';
import {
  formatInviteCaptureError,
  sanitizeInviteCaptureDetail,
  sharedLandingHeadingText,
  waitForSharedLanding,
} from './harness/admin-onboarding-captures.mjs';
import { STAGING_HARNESS_ORIGIN } from './harness/env.mjs';
import { renderStoredDialog } from './harness/live-outputs.mjs';
import { createLiveSsrHarness } from './harness/live-ssr-harness.mjs';
import { captureInviteOnboarding } from './harness/onboarding-capture.mjs';
import { shotBlank } from './harness/onboarding-screens.mjs';
import { loadVkAdminPlaywright } from './qa/vk-admin-playwright.mjs';

const MODEL = 'anthropic/claude-haiku-5.5';
const BANNER = 'live 0123456789abcdef0123456789abcdef01234567 https://vacation-staging.timesyncher.com';
const DIALOG_SCRIPT = fileURLToPath(new URL('./live-transcript-dialog-pdf.mjs', import.meta.url));

function build101TurnDoc() {
  const turns = [{
    turnIndex: 1, role: 'app', modality: 'text',
    text: 'Welcome, Sofia! Tell me about your Orlando family vacation.',
    at: '2026-11-30T06:00:00.000Z', latencyMs: null, sessionE2eMs: null,
    jevScoreDraft: null, jevScoreRaw: null, draftJevScoreRaw: null,
    jev: { jevRan: false, reason: 'fixed_onboarding_opener', modelTier: null, routeType: null },
    replyProducer: LIVE_OPENER_PRODUCER, fixedOpener: true, invented: false, beats: null,
  }];
  for (let pair = 1; pair <= 50; pair += 1) {
    const custIdx = pair * 2;
    const appIdx = pair * 2 + 1;
    const isIntake = pair === 1;
    const isPricing = pair === 4;
    const isFinal = pair === 50;
    const routeType = isPricing ? 'access_pricing' : (pair % 7 === 0 ? 'place_search' : 'itinerary_advice');
    const custText = isIntake
      ? 'We are planning a 5-day Orlando family trip from April 5 to April 9, 2027 with kids ages 6 and 9.'
      : isPricing
        ? 'How much is it for collaborators and can they get view access or edit access?'
        : `Customer planning message ${pair} for Orlando days (café, crème, naïve, résumé — “quoted” ‘note’ … · ° € £ ¥ × ÷ ±).`;
    const appText = isIntake
      ? 'I am building the itinerary from what you told me. View access lets family and friends see the days. Edit access lets them add notes after you approve an email invite. Welcome them onto this vacation as collaborators. The household plan covers the family\'s vacations for the whole year.'
      : isPricing
        ? 'You can give family view access or edit access. The household plan is $129 per year for unlimited vacations.'
        : isFinal
          ? 'Final turn 101 summary: all five Orlando days, Pop Century Resort, and pool breaks are saved.'
          : `App reply ${pair} keeping Magic Kingdom and Pop Century Resort balanced for the kids.`;
    turns.push({
      turnIndex: custIdx, role: 'customer', modality: 'text', intake: isIntake,
      text: custText, speakerName: 'Sofia Lopez',
      at: `2026-11-30T06:${String(pair).padStart(2, '0')}:00.000Z`,
      latencyMs: 12, sessionE2eMs: pair * 2000,
      jev: { jevRan: true, modelTier: 2, routeType, via: 'openrouter-decisions' }, beats: null,
    });
    turns.push({
      turnIndex: appIdx, role: 'app', modality: 'text', text: appText,
      at: `2026-11-30T06:${String(pair).padStart(2, '0')}:02.000Z`,
      latencyMs: 1800, sessionE2eMs: pair * 2000 + 1800,
      jev: { jevRan: true, modelTier: 2, routeType, via: 'openrouter-decisions', responseModel: MODEL, jevLatencyMs: 180, jevBeforeModel: true },
      replyProducer: LIVE_REPLY_PRODUCER, invented: false, modelId: MODEL,
      jevLatencyMs: 180, genLatencyMs: 1500, jevBeforeModel: true,
      quality: { judged: true, score: 4, scoreRaw: 3, disposition: 'keep', jevFocus: 'keep', comment: null, rewritten: false, model: 'typesafe/jev-1.13', judgeMs: 180 },
      shippedModel: MODEL, draftModel: MODEL, jevScoreDraft: 4, jevNote: null, jevNoteReason: 'jev_no_free_text',
      beats: null, cost: { status: 'measured', currency: 'USD', dollars: 0.0021 },
    });
  }
  return { live: true, capture: LIVE_TRANSCRIPT_CAPTURE, targetPerson: 'Sofia', customerName: 'Sofia Lopez', deployBanner: BANNER, turns };
}

const fullDoc = build101TurnDoc();
assert.equal(fullDoc.turns.length, 101);
const beatEntries = collectPriorityBeatIndex(fullDoc);
assert.ok(beatEntries.some((entry) => entry.beat === 'intake' && entry.turns.includes(3)));
assert.ok(beatEntries.some((entry) => entry.beat === 'post_intake_collab' && entry.turns.includes(3)));
assert.ok(beatEntries.some((entry) => entry.beat === 'pricing' && entry.turns.includes(9)));
assert.ok(beatEntries.some((entry) => entry.beat === 'collaborator_access' && entry.turns.includes(9)));
assert.ok(beatEntries.some((entry) => entry.beat === 'itinerary_advice' && entry.turns.includes(101)));

const beatSummary = formatPriorityBeatIndex(fullDoc);
assert.notEqual(beatSummary, '(none stored)');
assert.match(beatSummary, /intake \(T3\)/);
assert.match(beatSummary, /pricing \(T9\)/);

const pack = liveV7Pack(fullDoc, assessPackShape(fullDoc, { trip: 'Orlando Family' }));
assert.notEqual(pack.beats, '(none stored)');
assert.match(pack.beats, /intake \(T3\)/);
assert.ok(Array.isArray(pack.priority_beat_index) && pack.priority_beat_index.length >= 4);
assert.equal(pack.turns.length, 101);
assert.equal(pack.turns[100].label, 'T101 APP');

const v7Pdf = renderLiveTranscriptPdf(fullDoc, { trip: 'Orlando Family' });
const v7Text = extractPdfText(v7Pdf);
assert.match(v7Text, /Priority beats covered/);
assert.match(v7Text, /Beat index/);
assert.doesNotMatch(v7Text, /Priority beats covered\s*\(none stored\)/);
assert.doesNotMatch(v7Text, /Beat index\s*\(none stored\)/);
assert.match(v7Text, /T99 APP/);
assert.match(v7Text, /T100 SOFIA/);
assert.match(v7Text, /T101 APP/);
assert.match(v7Text, /Final turn 101 summary/);

const shuffledBroken = {
  ...fullDoc,
  turns: [...fullDoc.turns]
    .sort((left, right) => String(left.turnIndex).localeCompare(String(right.turnIndex)))
    .map((turn) => (turn.turnIndex === 101 ? { ...turn, quality: { judged: false }, genLatencyMs: null, jevLatencyMs: null } : turn)),
  flaggedTurns: [{ n: 51, reason: 'turn-not-stored', code: 'timeout', text: 'Trailing flagged customer check.' }],
};

const fallbackBuf = renderFallbackStoredDialogPdf(shuffledBroken, { failed: false });
const fallbackMinText = extractMinimalPdfText(fallbackBuf);
const fallbackPypdfText = extractPdfText(fallbackBuf);
for (const text of [fallbackMinText, fallbackPypdfText]) {
  assert.match(text, /Turn 99 \(T99\) APP/);
  assert.match(text, /Turn 100 \(T100\) Customer/);
  assert.match(text, /Turn 101 \(T101\) APP/);
  assert.match(text, /Final turn 101 summary/);
  assert.match(text, /Customer line 51 FLAG: turn-not-stored \(timeout\)/);
  assert.match(text, /Priority beats covered:/);
  assert.match(text, /Beat index:/);
  assert.ok(text.indexOf('Turn 99 (T99)') < text.indexOf('Turn 100 (T100)'));
  assert.ok(text.indexOf('Turn 100 (T100)') < text.indexOf('Turn 101 (T101)'));
}

const degradedBuf = renderLiveTranscriptPdf(shuffledBroken, { recordRefusals: true, trip: 'Orlando Family' });
const degradedText = extractPdfText(degradedBuf);
assert.match(degradedText, /T100/);
assert.match(degradedText, /T101/);
assert.match(degradedText, /Final turn 101 summary/);

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vk-1303-test-'));
try {
  const transcriptPath = path.join(tmpDir, 'broken-101.json');
  const cliOut = path.join(tmpDir, 'dialog.fallback-stored.pdf');
  const stateOut = path.join(tmpDir, 'qa-input.json');
  fs.writeFileSync(transcriptPath, JSON.stringify(shuffledBroken));
  const cli = spawnSync(
    process.execPath,
    [DIALOG_SCRIPT, '--transcript', transcriptPath, '--out', cliOut, '--state', stateOut, '--fallback-stored'],
    { encoding: 'utf8' },
  );
  assert.equal(cli.status, 0, cli.stderr || cli.stdout);
  const cliText = extractPdfText(fs.readFileSync(cliOut));
  assert.match(cliText, /Turn 99 \(T99\) APP/);
  assert.match(cliText, /Turn 100 \(T100\) Customer/);
  assert.match(cliText, /Turn 101 \(T101\) APP/);
  assert.match(cliText, /Final turn 101 summary/);
  const qaState = JSON.parse(fs.readFileSync(stateOut, 'utf8'));
  assert.equal(qaState.turns.length, 101);
  assert.equal(qaState.turns[100].n, 101);
  assert.ok(Array.isArray(qaState.priority_beats) && qaState.priority_beats.length >= 4);

  const storedRes = renderStoredDialog({
    transcript: shuffledBroken,
    outDir: tmpDir,
    secrets: ['secret-token-xyz'],
    failed: false,
    filename: 'dialog.fallback-stored-harness.pdf',
  });
  assert.equal(storedRes.ok, true);
  const storedText = extractPdfText(fs.readFileSync(storedRes.out));
  assert.match(storedText, /Turn 100 \(T100\) Customer/);
  assert.match(storedText, /Turn 101 \(T101\) APP/);
  assert.match(storedText, /Priority beats covered:/);

  const adminArtifacts = { dialogPdf: true, errors: [] };
  const ssrHarness = createLiveSsrHarness({
    liveCustomer: true,
    liveSsrRespond: null,
    ssrReactions: [],
    adminArtifacts,
    story: { story_id: 'vk-001', customer: { name: 'Sofia Lopez' } },
    played: { liveShaStart: '0'.repeat(40), reason: '' },
    tripId: '11111111-0000-0000-0000-000000001303',
    putArtifact: async () => {},
    outDir: tmpDir,
    recordArtifactFailure: () => {},
    stampLivePdf: (doc) => doc,
    storedTranscript: shuffledBroken,
    created: { token: 'tok-1303' },
    secrets: ['tok-1303'],
    origin: STAGING_HARNESS_ORIGIN,
    fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({}) }),
    replyBackend: 'trip_state',
  });
  const ssrDialog = await ssrHarness.renderLiveDialogWithSsr({ ok: true });
  assert.equal(ssrDialog.ok, false);
  assert.equal(adminArtifacts.dialogPdf, true);

  const garbageTitles = [
    'We will see the aquarium first',
    'Nobody has paid yet',
    'Sounds good',
    'Yes please',
    'Keep the evening light',
    'With a pool break in the afternoon',
    'And rest up for tomorrow',
    'Or maybe later',
    '2 adults and 2 kids',
    'Kids ages 6 and 9',
    'Mid-range budget',
    '$129 per year household plan',
    'Edit access for collaborators',
    'Day 1',
    'Tuesday',
    'Morning',
    'Check in on April 5',
    'Grab a quick bite nearby',
    'Please keep the steps simple',
    'Looking for casual seafood dinners',
    'casual dinner spot near our hotel with short waits',
    'intake-a1b2c3d4e5f6',
    '- bullet point fragment',
    'What does the first day look like?',
    'Thanks so much',
  ];
  assert.equal(garbageTitles.length, 25);

  const keepsakeTrip = {
    trip: {
      id: 1303,
      title: 'Orlando Family Vacation',
      start_date: '2027-04-05',
      end_date: '2027-04-09',
    },
    days: [
      { id: 101, day_number: 1, date: '2027-04-05' },
      { id: 102, day_number: 2, date: '2027-04-06' },
    ],
    places: [
      { id: 1, name: 'Pop Century Resort', category_name: 'Hotel', lat: 28.3506, lng: -81.5435, address: '1050 Century Dr, Lake Buena Vista, FL' },
      { id: 2, name: 'Magic Kingdom', category_name: 'Activity', lat: 28.4177, lng: -81.5812 },
      { id: 3, name: 'Carbone', category_name: 'Restaurant' },
      { id: 4, name: 'Check-in: Pop Century Resort', category_name: 'Activity' },
      { id: 5, name: 'EPCOT', category_name: 'Activity', lat: 28.3747, lng: -81.5494 },
      { id: 6, name: 'Disney Springs', category_name: 'Store', address: '1486 Buena Vista Dr, Lake Buena Vista, FL', source: 'vk-search' },
      { id: 7, name: 'Water Park Backup', category_name: 'Activity' },
      { id: 8, name: 'Character breakfast', category_name: 'Restaurant' },
      { id: 9, name: 'Pool break', category_name: 'Activity' },
      { id: 10, name: 'Botanical Gardens', category_name: 'Activity' },
      { id: 11, name: 'Space 220 Restaurant', category_name: 'Restaurant' },
      { id: 12, name: 'Magic Kingdom', category_name: 'Activity' },
      ...garbageTitles.map((name, index) => ({
        id: 100 + index,
        name,
        category_name: 'Activity',
      })),
    ],
    assignments: {
      101: [
        { id: 501, day_id: 101, place_id: 1, place: { id: 1, name: 'Pop Century Resort' } },
        { id: 502, day_id: 101, place_id: 4, place: { id: 4, name: 'Check-in: Pop Century Resort' } },
      ],
      102: [
        { id: 503, day_id: 102, place_id: 2, place: { id: 2, name: 'Magic Kingdom' } },
        { id: 504, day_id: 102, place_id: 3, place: { id: 3, name: 'Carbone' } },
      ],
    },
    thingOverrides: {},
  };

  const keptNames = placeNamesForReport(keepsakeTrip, { report: 'complete-list' });
  const expectedKept = [
    'Pop Century Resort',
    'Magic Kingdom',
    'Carbone',
    'Check-in: Pop Century Resort',
    'EPCOT',
    'Disney Springs',
    'Water Park Backup',
    'Character breakfast',
    'Pool break',
    'Botanical Gardens',
    'Space 220 Restaurant',
  ];
  for (const name of expectedKept) {
    assert.ok(keptNames.includes(name), `expected keepsake to preserve "${name}"`);
  }
  assert.equal(keptNames.filter((name) => name === 'Magic Kingdom').length, 1);
  for (const junk of garbageTitles) {
    assert.equal(keptNames.includes(junk), false, `expected keepsake to filter garbage "${junk}"`);
    assert.equal(isKeepsakeReportPlace({ place: { id: 999, name: junk }, override: {} }), false, junk);
  }

  const keepsakePdf = renderSharedTripReportPdf(keepsakeTrip, { report: 'complete-list' });
  const keepsakeText = extractMinimalPdfText(keepsakePdf);
  for (const name of expectedKept) {
    assert.ok(keepsakeText.includes(name), `keepsake.pdf missing "${name}"`);
  }
  for (const junk of garbageTitles) {
    assert.equal(keepsakeText.includes(junk), false, `keepsake.pdf leaked garbage "${junk}"`);
  }

  assert.equal(sharedLandingHeadingText('Orlando, Florida harness'), 'Orlando, Florida harness');
  assert.equal(sharedLandingHeadingText('intake-0123456789ab'), '');
  assert.equal(
    sanitizeInviteCaptureDetail(new Error('failed at https://vacation-staging.timesyncher.com/x?session=abc&token=def')),
    'failed at [url-redacted]',
  );
  assert.equal(
    formatInviteCaptureError('web_editor', 'first-view', new Error('token=secret123 mismatch')),
    'web_editor-first-view-capture-or-upload-failed: token=[redacted] mismatch',
  );

  const { chromium } = loadVkAdminPlaywright();
  const browser = await chromium.launch();
  try {
    const tripTitle = 'Orlando, Florida harness';
    const sharedSlug = 'intake-0123456789ab';
    const sharedUrl = `${STAGING_HARNESS_ORIGIN}/shared/${sharedSlug}/`;
    const acceptUrl = `${STAGING_HARNESS_ORIGIN}/api/vacation-itinerary?webAccess=1&action=accept&token=fixture-token`;
    const viewport = '<meta name="viewport" content="width=device-width, initial-scale=1">';

    const makeOpenPage = ({ editorCookie = true, bootError = '' } = {}) => async () => {
      const context = await browser.newContext({ isMobile: true, hasTouch: true });
      await context.route('**/*', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        const html = (body, headers = {}) => route.fulfill({
          contentType: 'text/html',
          body: `<html><head>${viewport}</head><body>${body}</body></html>`,
          headers,
        });
        if (url.pathname === '/api/vacation-itinerary' && url.searchParams.get('action') === 'accept') {
          return html(
            `<main><h1>Website editing enabled</h1><a href="/shared/${sharedSlug}/">Open ${tripTitle}</a></main>`,
            editorCookie ? { 'set-cookie': 'ts_vacation_web_access=fixture-edit; Path=/; Secure' } : {},
          );
        }
        if (url.pathname === `/shared/${sharedSlug}/`) {
          if (bootError) {
            return html(`<div id="root"><div data-shared-boot-error="1" role="alert">${bootError}</div></div>`);
          }
          return html(
            `<div data-ts-shared-header="1"><select data-trip-switcher="1"><option value="${tripTitle}">${tripTitle}</option></select></div>`
            + `<main style="background:#0f172a;color:#fff;padding:24px"><h1>${tripTitle}</h1><p>Day 1 Magic Kingdom</p></main>`,
          );
        }
        if (url.pathname === `/api/shared/${sharedSlug}/edit-access`) {
          const hasCookie = (await request.headerValue('cookie') || '').includes('ts_vacation_web_access=fixture-edit');
          return route.fulfill({ json: { canEdit: hasCookie, ...(hasCookie ? { role: 'web_editor' } : {}) } });
        }
        return route.abort();
      });
      return { page: await context.newPage(), close: () => context.close() };
    };

    const putCalls = [];
    const put = async (vacationId, artifact, bytes) => {
      assert.equal(shotBlank(bytes), false, `blank shot for ${artifact}`);
      putCalls.push({ vacationId, artifact });
    };

    const editorResult = await captureInviteOnboarding({
      invite: {
        role: 'web_editor',
        name: 'Morgan Reed',
        email: 'morgan@harness.invalid',
        subject: 'Edit Orlando, Florida harness',
        html: `<html><body><p>Join as editor</p><a href="${acceptUrl}">Accept invite</a></body></html>`,
      },
      origin: STAGING_HARNESS_ORIGIN,
      sharedUrl,
      title: tripTitle,
      vacationId: '11111111-0000-0000-0000-000000001303',
      guest: 'abcdef012345',
      outDir: tmpDir,
      put,
      openPage: makeOpenPage({ editorCookie: true }),
    });
    assert.equal(editorResult.error, '', `web_editor capture failed: ${editorResult.error}`);
    assert.deepEqual(
      editorResult.uploaded.filter((row) => row.width === 390).map((row) => row.screen),
      ['invite-email', 'accept-link', 'sign-in-or-join', 'first-view'],
    );

    const viewerResult = await captureInviteOnboarding({
      invite: { role: 'viewer', invite_id: 'shared' },
      origin: STAGING_HARNESS_ORIGIN,
      sharedUrl,
      title: tripTitle,
      vacationId: '11111111-0000-0000-0000-000000001303',
      guest: '123456abcdef',
      outDir: tmpDir,
      put,
      openPage: makeOpenPage({ editorCookie: false }),
    });
    assert.equal(viewerResult.error, '', `viewer capture failed: ${viewerResult.error}`);
    assert.deepEqual(
      viewerResult.uploaded.map((row) => `${row.screen}-${row.width}`),
      ['shared-landing-390', 'shared-landing-430'],
    );

    const mismatchResult = await captureInviteOnboarding({
      invite: {
        role: 'web_editor',
        name: 'Morgan Reed',
        email: 'morgan@harness.invalid',
        subject: 'Edit Orlando, Florida harness',
        html: `<html><body><p>Join as editor</p><a href="${acceptUrl}">Accept invite</a></body></html>`,
      },
      origin: STAGING_HARNESS_ORIGIN,
      sharedUrl,
      title: tripTitle,
      vacationId: '11111111-0000-0000-0000-000000001303',
      guest: 'abcdef012345',
      outDir: tmpDir,
      put,
      openPage: makeOpenPage({ editorCookie: false }),
    });
    assert.match(mismatchResult.error, /^web_editor-first-view-capture-or-upload-failed: shared vacation access did not match web_editor \(canEdit=false, role=none\)$/);

    const bootPage = await makeOpenPage({ bootError: 'This itinerary is not available right now.' })();
    try {
      await bootPage.page.goto(sharedUrl, { waitUntil: 'domcontentloaded' });
      await assert.rejects(
        () => waitForSharedLanding(bootPage.page, tripTitle, { timeout: 600 }),
        /shared landing boot error: This itinerary is not available right now\./,
      );
    } finally {
      await bootPage.close();
    }
  } finally {
    await browser.close();
  }
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log('test_1303_pdf_keepsake_and_invite_captures: ok');
