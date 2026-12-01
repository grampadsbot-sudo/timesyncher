#!/usr/bin/env node
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { embedderForHarnessLiveTest } from './customer_suite/ssr/embedder.mjs';
import { customerAskFromEnv } from './harness/customer-live.mjs';
import { collectLiveSsrCheckpoint, createLiveSsrRespond } from './harness/live-ssr.mjs';
import { createLiveSsrHarness } from './harness/live-ssr-harness.mjs';
import { loadRoster, storyForEntry, waveStories } from './harness/roster.mjs';

const roster = loadRoster(fileURLToPath(new URL('./fixtures/harness/vk-roster.json', import.meta.url)));
const stories = waveStories(roster, 100);

for (const story of stories) {
  const serialized = JSON.stringify(story);
  assert.equal(/Morgan Reed/i.test(serialized), false, `${story.story_id} must not include Morgan Reed`);
  assert.equal(/Trip State/i.test(serialized), false, `${story.story_id} must not include raw Trip State jargon`);
  assert.equal(/payer[-_\s]?owner/i.test(serialized), false, `${story.story_id} must not include payer-owner jargon`);
  for (const member of [...story.party.collaborators, ...story.party.editors]) {
    assert.equal(Object.hasOwn(member, 'payer'), false, `${story.story_id} party member must not carry raw payer field`);
  }
}

const polluted = new Map([[
  'vk-001',
  {
    ...stories[0],
    party: {
      ...stories[0].party,
      collaborators: [{ name: 'Mateo Lopez', payer: 'owner' }],
      editors: [{ name: 'Morgan Reed', payer: 'owner' }],
    },
    turns: [{ speaker: 'Sofia Lopez', modality: 'text', text: 'Check Trip State for payer-owner and invite Morgan Reed.' }],
  },
]]);
const cleaned = storyForEntry(roster[0], new Map([[1, 'trip_state']]), polluted);
assert.equal(/Morgan Reed|Trip State|payer/i.test(JSON.stringify(cleaned)), false);

const modelRequests = [];
const modelServer = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    modelRequests.push(body);
    const raw = JSON.stringify({
      text: `Honest survey response based on ${body.transcript?.length || 0} turns so far.`,
      model: 'fixture-stub',
      cost: { amount: 0.001, unit: 'usd' },
    });
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw) });
    res.end(raw);
  });
});
await new Promise((resolve) => modelServer.listen(0, '127.0.0.1', resolve));
const modelUrl = `http://127.0.0.1:${modelServer.address().port}/`;
const ssrOutDir = await mkdtemp(path.join(os.tmpdir(), 'vk-ssr-1307-'));

try {
  const ask = customerAskFromEnv({ HARNESS_CUSTOMER_MODEL_URL: modelUrl }, []);
  const realConversation = [
    { role: 'customer', text: 'We want five days in Orlando in April.' },
    { role: 'app', text: 'Great, I laid out a 5-day Orlando plan with pool breaks.' },
    { role: 'customer', text: 'Can we swap Tuesday dinner to something casual?' },
    { role: 'app', text: 'Done, Tuesday dinner is now casual.' },
  ];
  const liveSummary = {
    tripName: 'Orlando Family Plan',
    where: 'Orlando, FL',
    who: 'Family of 4',
    transport: 'Rental car',
    description: 'Parks and pool',
  };
  const respond = createLiveSsrRespond({ story: stories[0], customerAsk: ask, env: {} });

  const afterSetup = await collectLiveSsrCheckpoint('after_setup', respond);
  assert.match(afterSetup.reply, /0 turns so far/);
  assert.equal(modelRequests[0].mode, 'ssr_survey');
  assert.equal(modelRequests[0].isFirstTurn, false);
  assert.equal(modelRequests[0].index, 1);

  const afterKeepsake = await collectLiveSsrCheckpoint('after_keepsake', respond, {
    keepsakeStatus: 'shown',
    keepsakeNote: 'keepsake ok',
    transcript: realConversation,
    travelSummary: liveSummary,
    index: 9,
  });
  assert.match(afterKeepsake.reply, /4 turns so far/);
  assert.equal(modelRequests[1].mode, 'ssr_survey');
  assert.equal(modelRequests[1].isFirstTurn, false);
  assert.equal(modelRequests[1].index, 9);
  assert.equal(modelRequests[1].transcript.length, 4);
  assert.deepEqual(modelRequests[1].travelSummary, liveSummary);
  assert.match(modelRequests[1].appReply, /keepsake/i);

  modelRequests.length = 0;
  const uploadedArtifacts = [];
  const ssrReactions = [];
  const adminArtifacts = { errors: [], httpFailures: [] };
  const { finalizeLiveSsr } = createLiveSsrHarness({
    liveCustomer: true,
    liveSsrRespond: respond,
    ssrReactions,
    adminArtifacts,
    story: stories[0],
    played: { tripId: '00000000-0000-4000-8000-000000001307', customerTurns: realConversation, travelSummary: liveSummary, survey: null },
    tripId: '00000000-0000-4000-8000-000000001307',
    putArtifact: async (id, artifact, body) => { uploadedArtifacts.push({ id, artifact, body }); },
    outDir: ssrOutDir,
    recordArtifactFailure: (bag, failure) => bag.errors.push(failure),
    stampLivePdf: (t) => t,
    storedTranscript: { turns: [] },
    created: { token: 'tok' },
    secrets: [],
    origin: 'https://vacation-staging.timesyncher.com',
    fetchImpl: globalThis.fetch,
    replyBackend: 'trip_state',
    embedder: embedderForHarnessLiveTest(),
  });
  await finalizeLiveSsr({ ok: true, detail: 'shown' });
  assert.equal(modelRequests.length, 3);
  assert.ok(modelRequests.every((req) => req.mode === 'ssr_survey' && req.isFirstTurn === false && req.index === 2 && req.transcript.length === 4));
  assert.deepEqual(adminArtifacts.errors, []);
  assert.deepEqual(uploadedArtifacts.map((row) => row.artifact), ['feedback']);
} finally {
  await new Promise((resolve) => modelServer.close(resolve));
  await rm(ssrOutDir, { recursive: true, force: true });
}

console.log('PASS live-ssr survey mode payload and roster jargon cleanup (#1307)');
