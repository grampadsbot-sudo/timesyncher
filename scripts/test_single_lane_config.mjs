#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LANE_ORDER_FILE,
  abReplyBackends,
  bakeoffTierConfig,
  customerLaneOrder,
  customerPrimaryLane,
  defaultReplyBackend,
  familyAliases,
  loadLaneOrderConfig,
  outOfRotationLanes,
  replyBackends,
  resolveFamilyAlias,
  vkSearchBackendsConfig,
} from '../src/vacation/lane-order-config.mjs';
import { vkSearchBackend } from '../src/vacation/vk-neon-search.mjs';
import { sessionReplyBackend } from '../src/vacation/vk-bot-mcp-reply.mjs';
import { REPLY_BACKENDS, assignReplyBackends } from './harness/backends.mjs';
import { customerLane, pickCustomerLane } from './harness/customer-live.mjs';
import { stampRunReplyBackend } from './harness/drive-build.mjs';
import { abArmLabel } from './harness/dry.mjs';
import { abArms, storyForEntry } from './harness/roster.mjs';
import { loadStorySchema } from './harness/schema.mjs';
import { confirmStoredTurns } from './harness/stored-turn.mjs';
import { formatLiveTimingLine } from './live-transcript-dialog-pdf.mjs';
import { assertBakeoffMap, bakeoffTierModels } from './vacation-app-reply-rules.mjs';
import {
  buildLaneConfigVocab,
  scanRepoSingleLaneConfig,
  scanSingleLaneConfigText,
} from './check-single-lane-config.mjs';

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const GUARD_SCRIPT = path.join(REPO, 'scripts', 'check-single-lane-config.mjs');
const tempDirs = [];

function makeTemp(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeConfig(dir, cfg, name = 'lane-order.json') {
  const file = path.join(dir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(cfg, null, 2)}\n`);
  return file;
}

function runPython(code, extraEnv = {}) {
  return spawnSync('python3', ['-B', '-c', code], {
    cwd: REPO,
    encoding: 'utf8',
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', ...extraEnv },
  });
}

try {
  const baseCfg = loadLaneOrderConfig();
  assert.equal(baseCfg.schema, 'tsv-lane-order-export/v1');
  assert.equal(baseCfg.app, 'timesyncher');
  assert.equal(baseCfg.generated_by, 'tsv-dispatch/bin/export-lane-order.py');

  const vercel = JSON.parse(fs.readFileSync(path.join(REPO, 'vercel.json'), 'utf8'));
  const includeFiles = String(vercel.functions['api/[...route].mjs'].includeFiles || '');
  assert.ok(includeFiles.length <= 256, `vercel.json includeFiles must be <= 256 chars, got ${includeFiles.length}`);
  const included = includeFiles.replace(/^\{|\}$/g, '').split(',').map((item) => item.trim()).filter(Boolean);
  assert.ok(included.includes('dialog-runners/lane-order.json'));
  assert.ok(included.includes('dialog-runners/tier_models.json'));
  assert.ok(included.includes('scripts/vacation-app-reply-rules-snapshot.json'));
  assert.ok(included.includes('content/onboarding-welcome.json'));
  assert.ok(included.includes('scripts/fixtures/vk-search-census/results/*.json'));
  assert.ok(included.includes('scripts/fixtures/vk-admin-review/*.json'));
  assert.ok(
    included.includes('config/chat-itinerary-edit-trips.json') || included.includes('config/*.json'),
    'vercel.json includeFiles must bundle config/chat-itinerary-edit-trips.json',
  );
  assert.ok(fs.existsSync(path.join(REPO, 'config/chat-itinerary-edit-trips.json')));

  const dispatchRoot = process.env.TSV_DISPATCH_ROOT || path.join(os.homedir(), 'tsv-dispatch');
  const exportScript = path.join(dispatchRoot, 'bin', 'export-lane-order.py');
  const liveCanonical = path.join(dispatchRoot, 'state', 'lane-order.json');
  if (fs.existsSync(exportScript) && fs.existsSync(liveCanonical)) {
    const syncCheck = spawnSync('python3', [
      exportScript,
      '--root', dispatchRoot,
      '--app', 'timesyncher',
      '--vk-out', LANE_ORDER_FILE,
      '--check',
    ], { encoding: 'utf8' });
    assert.equal(syncCheck.status, 0, `dialog-runners/lane-order.json drifted from canonical source:\n${syncCheck.stdout}\n${syncCheck.stderr}`);
    const syncJson = JSON.parse(syncCheck.stdout);
    assert.equal(syncJson.ok, true);
    assert.equal(syncJson.files[0].in_sync, true);

    const driftDir = makeTemp('lane-order-drift-');
    const driftedCfg = structuredClone(baseCfg);
    driftedCfg.app_settings.customer_primary_lane = 'claude';
    const driftedPath = writeConfig(driftDir, driftedCfg);
    const driftCheck = spawnSync('python3', [
      exportScript,
      '--root', dispatchRoot,
      '--app', 'timesyncher',
      '--vk-out', driftedPath,
      '--check',
    ], { encoding: 'utf8' });
    assert.notEqual(driftCheck.status, 0, 'drift check must fail when exported copy disagrees with canonical source');
    assert.equal(JSON.parse(driftCheck.stdout).files[0].action, 'drifted');
  }

  const badDir = makeTemp('lane-order-invalid-');
  const missingPath = path.join(badDir, 'does-not-exist.json');
  const badJsonPath = path.join(badDir, 'bad.json');
  fs.writeFileSync(badJsonPath, '{not valid json');
  const wrongSchemaPath = writeConfig(badDir, { ...structuredClone(baseCfg), schema: 'wrong/v0' }, 'wrong-schema.json');
  const emptyOrderCfg = structuredClone(baseCfg);
  emptyOrderCfg.app_settings.customer_lane_order = [];
  const emptyOrderPath = writeConfig(badDir, emptyOrderCfg, 'empty-order.json');

  assert.throws(() => loadLaneOrderConfig({ laneOrderPath: missingPath }), /missing or unreadable/);
  assert.throws(() => loadLaneOrderConfig({ laneOrderPath: badJsonPath }), /invalid JSON/);
  assert.throws(() => loadLaneOrderConfig({ laneOrderPath: wrongSchemaPath }), /schema mismatch/);
  assert.throws(() => customerLane(undefined, { laneOrderPath: missingPath }), /missing or unreadable/);
  assert.throws(() => customerLane(undefined, { laneOrderPath: emptyOrderPath }), /customer_lane_order/);
  assert.throws(() => assignReplyBackends([], { laneOrderPath: missingPath }), /missing or unreadable/);
  assert.throws(() => abArms([], { laneOrderPath: missingPath }), /missing or unreadable/);
  assert.throws(() => vkSearchBackend({}, { laneOrderPath: missingPath }), /missing or unreadable/);
  assert.throws(() => assertBakeoffMap({}, { laneOrderPath: missingPath }), /missing or unreadable/);
  assert.throws(() => loadStorySchema({ laneOrderPath: missingPath }), /missing or unreadable/);

  assert.deepEqual(customerLaneOrder(), ['gemini', 'claude', 'codex']);
  assert.equal(customerPrimaryLane(), 'gemini');
  assert.deepEqual(REPLY_BACKENDS, ['openrouter', 'vk_bot_mcp', 'trip_state']);
  assert.deepEqual(replyBackends(), ['openrouter', 'vk_bot_mcp', 'trip_state']);
  assert.deepEqual(abReplyBackends(), ['openrouter', 'vk_bot_mcp']);
  assert.equal(defaultReplyBackend(), 'openrouter');
  assert.deepEqual(vkSearchBackendsConfig(), { defaultBackend: 'grok', valid: ['grok', 'neon'] });
  assert.deepEqual(bakeoffTierConfig().tiers, [1, 2, 3, 4]);
  assert.equal(resolveFamilyAlias('neon'), 'gemini');
  assert.equal(resolveFamilyAlias('codex-ubuntu'), 'gpt');
  assert.equal(familyAliases().anthropic, 'claude');

  const rulesSrc = fs.readFileSync(path.join(REPO, 'scripts', 'vacation-app-reply-rules.mjs'), 'utf8');
  assert.equal(rulesSrc.includes('BAKEOFF_TIER_MODELS'), false);
  assert.equal(rulesSrc.includes('anthropic/claude-haiku-5.5'), false);
  const tierFile = JSON.parse(fs.readFileSync(path.join(REPO, 'dialog-runners', 'tier_models.json'), 'utf8'));
  const currentTiers = bakeoffTierModels();
  for (const tier of [1, 2, 3, 4]) {
    assert.equal(currentTiers[tier], tierFile.models[String(tier)]);
    assert.equal(currentTiers[tier], 'anthropic/claude-haiku-5.5');
  }

  const mutDir = makeTemp('lane-order-mut-');
  const mutCfg = structuredClone(baseCfg);
  mutCfg.app_settings.customer_lane_order = ['claude', 'gemini'];
  mutCfg.app_settings.customer_primary_lane = 'claude';
  mutCfg.families.aliases['custom-alias'] = 'gemini';
  mutCfg.app_settings.reply_backends = ['vk_bot_mcp', 'openrouter', 'custom_arm'];
  mutCfg.app_settings.ab_reply_backends = ['vk_bot_mcp', 'openrouter'];
  mutCfg.app_settings.default_reply_backend = 'vk_bot_mcp';
  mutCfg.app_settings.bakeoff_tier_models = {
    1: 'vendor/test-tier-model',
    2: 'vendor/test-tier-model',
    3: 'vendor/test-tier-model',
    4: 'vendor/test-tier-model',
  };
  mutCfg.app_settings.search_backends = { default: 'neon', valid: ['neon', 'grok', 'custom'] };
  mutCfg.app_settings.idle_capacity_lanes = { gemini_lane: 75, codex: 55 };
  mutCfg.families.known = ['custom_family'];
  const mutPath = writeConfig(mutDir, mutCfg);
  const mutOpts = { laneOrderPath: mutPath };

  assert.equal(customerLane(undefined, mutOpts), 'claude');
  assert.equal(customerLane(['claude', 'custom-alias'], mutOpts), 'claude');
  assert.throws(() => customerLane(['gemini', 'claude'], mutOpts), /claude/);
  const fakeDispatch = makeTemp('fake-dispatch-');
  fs.writeFileSync(path.join(fakeDispatch, 'lane_router.py'), '# stub\n');
  const pickedDefault = pickCustomerLane(
    { TSV_DISPATCH_ROOT: fakeDispatch },
    () => ({ status: 0, stdout: 'model=test-model', stderr: '' }),
  );
  assert.equal(pickedDefault.lane, 'gemini');
  const pickedMut = pickCustomerLane(
    { TSV_DISPATCH_ROOT: fakeDispatch, TSV_LANE_ORDER_PATH: mutPath },
    () => ({ status: 0, stdout: 'model=test-model', stderr: '' }),
  );
  assert.equal(pickedMut.lane, 'claude');

  const tenBlank = Array.from({ length: 10 }, (_, idx) => ({ story_id: `s${idx}` }));
  const assignedMut = assignReplyBackends(tenBlank, mutOpts);
  assert.deepEqual(assignedMut.slice(0, 5).map((item) => item.reply_backend), Array(5).fill('vk_bot_mcp'));
  assert.deepEqual(assignedMut.slice(5, 10).map((item) => item.reply_backend), Array(5).fill('openrouter'));
  const keptCustom = assignReplyBackends([{ story_id: 'kept', reply_backend: 'custom_arm' }], mutOpts);
  assert.equal(keptCustom[0].reply_backend, 'custom_arm');

  const sampleCustomers = [
    {
      id: 1, customer_label: 'Alvarez family', party_type: 'Family', party_detail: '2 adults, 1 kid age 8',
      travelers: 3, destination: 'Austin', country: 'USA', length_days: 4, budget_band: 'Mid-range',
      tech_comfort: 'Medium', planner: 'Mom', planner_device: 'her phone', test_coupon: 'VK-TEST-001',
      payment_mode: 'test_coupon', is_edge_case: false,
    },
    {
      id: 2, customer_label: 'Baker couple', party_type: 'Couple', party_detail: '2 adults',
      travelers: 2, destination: 'Seattle', country: 'USA', length_days: 3, budget_band: 'Budget',
      tech_comfort: 'High', planner: 'Dad', planner_device: 'his phone', test_coupon: 'VK-TEST-002',
      payment_mode: 'test_coupon', is_edge_case: false,
    },
  ];
  assert.equal(abArms(sampleCustomers).get(1), 'openrouter');
  assert.equal(abArms(sampleCustomers).get(2), 'vk_bot_mcp');
  assert.equal(abArms(sampleCustomers, mutOpts).get(1), 'vk_bot_mcp');
  assert.equal(abArms(sampleCustomers, mutOpts).get(2), 'openrouter');
  assert.equal(storyForEntry(sampleCustomers[0], new Map()).reply_backend, 'openrouter');
  assert.equal(storyForEntry(sampleCustomers[0], new Map(), null, mutOpts).reply_backend, 'vk_bot_mcp');

  assert.equal(bakeoffTierModels(mutOpts)[1], 'vendor/test-tier-model');
  assert.equal(assertBakeoffMap(mutCfg.app_settings.bakeoff_tier_models, mutOpts), true);
  assert.throws(() => assertBakeoffMap(tierFile.models, mutOpts), /drifted/);

  assert.equal(vkSearchBackend({}), 'grok');
  assert.equal(vkSearchBackend({}, mutOpts), 'neon');
  assert.equal(vkSearchBackend({ SEARCH_BACKEND: 'custom' }, mutOpts), 'custom');
  assert.throws(() => vkSearchBackend({ SEARCH_BACKEND: 'nope' }, mutOpts), /neon or grok or custom/);

  const mutAb2Cfg = structuredClone(baseCfg);
  mutAb2Cfg.app_settings.reply_backends = ['openrouter', 'vk_bot_mcp', 'custom_arm'];
  mutAb2Cfg.app_settings.ab_reply_backends = ['custom_arm', 'vk_bot_mcp'];
  mutAb2Cfg.app_settings.default_reply_backend = 'custom_arm';
  const mutAb2Path = writeConfig(mutDir, mutAb2Cfg, 'lane-order-ab2.json');
  const mutAb2Opts = { laneOrderPath: mutAb2Path };

  assert.equal(stampRunReplyBackend({ turns: [{ role: 'app', model: {} }] }, 'custom_arm').turns[0].backend, undefined);
  assert.equal(stampRunReplyBackend({ turns: [{ role: 'app', model: {} }] }, 'custom_arm', mutAb2Opts).turns[0].backend, 'custom_arm');
  assert.equal(abArmLabel({ reply_backend: 'openrouter', roster: { id: 1 } }), 'A openrouter');
  assert.equal(abArmLabel({ reply_backend: 'vk_bot_mcp', roster: { id: 1 } }, {}, mutOpts), 'A vk_bot_mcp');
  assert.equal(abArmLabel({ reply_backend: 'openrouter', roster: { id: 1 } }, {}, mutOpts), 'B openrouter');
  assert.deepEqual(loadStorySchema(mutOpts).properties.reply_backend.enum, ['vk_bot_mcp', 'openrouter', 'custom_arm']);
  const timingCustom = formatLiveTimingLine(
    { gen: 100, model: 'm', tier: 1, jevMs: 10, maxTokens: 500, backend: 'custom_arm' },
    mutAb2Opts,
  );
  assert.match(timingCustom, /backend=custom_arm$/);
  const storedCustom = confirmStoredTurns(
    { turns: [{ turnIndex: 1, role: 'app', backend: 'custom_arm', modelId: 'm', jev: { jevRan: true }, quality: { judged: true, score: 4 } }] },
    '',
    'custom_arm',
    mutAb2Opts,
  );
  assert.equal(storedCustom.rows[0].stored_backend, 'custom_arm');
  assert.equal(sessionReplyBackend({ replyBackend: 'custom_arm' }, mutAb2Opts), 'custom_arm');
  assert.equal(sessionReplyBackend({ replyBackend: 'custom_arm-chat' }, mutAb2Opts), 'custom_arm');

  const pyRes = runPython(`
import json, sys, tempfile
sys.path.insert(0, 'scripts/ops/dispatch')
sys.path.insert(0, 'scripts/ops/gateb')
import idle_capacity as ic
import managing_dr_judge as mdj

assert ic.LANES == {'claude': 100, 'codex': 90, 'cursor_models': 100, 'other_models': 100, 'supergrok': 100, 'grok_build': 100}, ic.LANES
mut_lanes = ic.load_idle_capacity_lanes(${JSON.stringify(mutPath)})
assert mut_lanes == {'gemini_lane': 75, 'codex': 55}, mut_lanes
with tempfile.TemporaryDirectory() as root:
    readings = ic.read_meters(ic.stamp('2026-10-18T03:00:00Z'), root, reader=lambda _: '', dry=True, config_path=${JSON.stringify(mutPath)})
    assert set(readings.keys()) == {'gemini_lane', 'codex'}, set(readings.keys())
plan = ic.format_dry_plan(readings, {}, [], config_path=${JSON.stringify(mutPath)})
assert plan[0] == 'DRY PLAN lanes: codex, gemini_lane', plan[0]

for bad in (${JSON.stringify(missingPath)}, ${JSON.stringify(badJsonPath)}, ${JSON.stringify(wrongSchemaPath)}):
    try:
        ic.load_idle_capacity_lanes(bad)
        raise AssertionError('expected failure for ' + bad)
    except (RuntimeError, ValueError):
        pass
    try:
        mdj.load_reviewers(bad)
        raise AssertionError('expected failure for ' + bad)
    except (RuntimeError, ValueError):
        pass

assert {'gpt', 'grok', 'gemini', 'claude', 'claude-code', 'dr-eggbot'}.issubset(mdj.REVIEWERS)
mut_rev = mdj.load_reviewers(${JSON.stringify(mutPath)})
assert 'custom_family' in mut_rev and 'gpt' not in mut_rev
print('py-ok')
`);
  assert.equal(pyRes.status, 0, pyRes.stderr || pyRes.stdout);
  assert.match(pyRes.stdout, /py-ok/);

  const aliases = familyAliases();
  const grokNames = new Set(['grok', ...Object.entries(aliases).filter(([, v]) => v === 'grok').map(([k]) => k)]);
  const outOfRotation = new Set(outOfRotationLanes());
  assert.ok(outOfRotation.has('grokbuild-kim'), 'grokbuild-kim must remain out of rotation');
  assert.ok(baseCfg.restrictions.out_of_rotation.models.includes('grokbuild-kim'));
  assert.ok(baseCfg.restrictions.out_of_rotation.slots.includes('grokbuild-kim'));
  assert.equal(baseCfg.families.known.includes('grokbuild-kim'), false);
  assert.equal(Object.hasOwn(baseCfg.families.aliases, 'grokbuild-kim'), false);

  const custOrder = customerLaneOrder();
  assert.equal(custOrder[0], 'gemini');
  assert.equal(custOrder[1], 'claude');
  for (const lane of custOrder) {
    assert.equal(grokNames.has(lane), false, `customer_lane_order must never include grok (${lane})`);
    assert.equal(outOfRotation.has(lane), false, `customer_lane_order must never include out-of-rotation lane (${lane})`);
  }
  assert.throws(() => customerLane(['gemini', 'grok']), /banned/);
  assert.throws(() => customerLane(['gemini', 'grok-ubuntu']), /banned/);
  assert.throws(() => customerLane(['gemini', 'grokbuild-kim']), /banned/);

  const aisCust = baseCfg.roles.ai_scan_customer_run;
  assert.equal(aisCust.rankings.coding[0], 'gemini');
  assert.ok(aisCust.disallowed_families.includes('gpt'));
  for (const list of Object.values(aisCust.rankings)) {
    for (const item of list) {
      const lower = String(item).toLowerCase();
      assert.equal(grokNames.has(lower), false, `ai_scan_customer_run must never include grok (${item})`);
      assert.equal(outOfRotation.has(lower), false, `ai_scan_customer_run must never include grokbuild-kim (${item})`);
    }
  }

  const wb = baseCfg.roles.website_builder;
  const wbFamilies = [];
  for (const slot of wb.eligible_customer_slots) {
    const fam = resolveFamilyAlias(slot);
    assert.ok(fam, `website_builder slot must resolve via canonical aliases (${slot})`);
    assert.equal(grokNames.has(fam), false, `website_builder must never include grok (${slot})`);
    assert.equal(outOfRotation.has(slot.toLowerCase()), false, `website_builder must never include grokbuild-kim (${slot})`);
    if (!wbFamilies.includes(fam)) wbFamilies.push(fam);
  }
  assert.deepEqual(wbFamilies, ['gemini', 'gpt', 'claude']);
  assert.equal(wb.rankings.coding[0], 'gemini');
  assert.equal((baseCfg.roles.coder.projects.vk.admit || []).includes('grokbuild-kim'), false);

  const repoScan = scanRepoSingleLaneConfig(REPO);
  assert.equal(repoScan.findings.length, 0, JSON.stringify(repoScan.findings, null, 2));
  assert.ok(repoScan.filesScanned > 50);

  const vocab = buildLaneConfigVocab(baseCfg);
  const badSamples = [
    ['src/bad-list.mjs', "const LANES = ['gemini', 'claude', 'codex'];\n", 'HARDCODED-LANE-LIST'],
    ['src/bad-inline.mjs', "function ok(lane) { return ['gemini', 'claude'].includes(lane); }\n", 'HARDCODED-LANE-LIST'],
    ['scripts/bad_inline.py', "def ok(lane):\n    return lane in ('gemini', 'claude', 'gpt')\n", 'HARDCODED-LANE-LIST'],
    ['src/bad-chain.mjs', "function ok(x) { return x === 'gemini' || x === 'claude'; }\n", 'HARDCODED-CHAINED-LANE-CHECK'],
    ['scripts/bad_chain.py', "def ok(b):\n    return b == 'openrouter' or b == 'vk_bot_mcp'\n", 'HARDCODED-CHAINED-LANE-CHECK'],
    ['src/bad-switch.mjs', "function pick(f) { switch (f) { case 'gemini': return 1; case 'claude': return 2; } }\n", 'HARDCODED-CHAINED-LANE-CHECK'],
    ['src/bad-alias.mjs', "const ALIASES = { neon: 'gemini', codex: 'gpt' };\n", 'HARDCODED-ALIAS-OR-LANE-MAP'],
    ['scripts/bad_map.py', "LANES = {'claude': 100, 'codex': 90}\n", 'HARDCODED-ALIAS-OR-LANE-MAP'],
    ['scripts/bad-tiers.mjs', "const TIERS = { 1: 'anthropic/claude-haiku-5.5', 2: 'anthropic/claude-haiku-5.5' };\n", 'HARDCODED-ALIAS-OR-LANE-MAP'],
    ['src/bad-ternary.mjs', "const arm = (i) => (i % 2 === 0 ? 'openrouter' : 'vk_bot_mcp');\n", 'HARDCODED-LANE-TERNARY'],
    ['src/bad-default.mjs', "const pick = (lane) => lane || 'gemini';\n", 'HARDCODED-LANE-DEFAULT'],
  ];
  for (const [file, code, expectedRule] of badSamples) {
    const found = scanSingleLaneConfigText(file, code, vocab);
    assert.ok(found.some((f) => f.rule === expectedRule), `guard must flag ${file} with ${expectedRule}, got ${JSON.stringify(found)}`);
  }

  const goodSample = [
    "import { customerLaneOrder, customerPrimaryLane } from './lane-order-config.mjs';",
    'function pick(lane) { return customerLaneOrder().includes(lane) ? lane : customerPrimaryLane(); }',
  ].join('\n');
  assert.deepEqual(scanSingleLaneConfigText('src/good.mjs', goodSample, vocab), []);

  const guardTmp = makeTemp('lane-guard-cli-');
  fs.mkdirSync(path.join(guardTmp, 'src'), { recursive: true });
  fs.writeFileSync(path.join(guardTmp, 'src', 'bad.mjs'), "const x = (v) => v === 'grok' || v === 'neon';\n");
  const cliFail = spawnSync(process.execPath, [GUARD_SCRIPT, '--root', guardTmp], { encoding: 'utf8' });
  assert.equal(cliFail.status, 1, 'guard CLI must fail on newly added hard-coded lane check');
  assert.match(cliFail.stderr, /HARDCODED-CHAINED-LANE-CHECK/);

  fs.writeFileSync(path.join(guardTmp, 'src', 'bad.mjs'), `${goodSample}\n`);
  const cliPass = spawnSync(process.execPath, [GUARD_SCRIPT, '--root', guardTmp], { encoding: 'utf8' });
  assert.equal(cliPass.status, 0, cliPass.stderr);

  console.log(`test_single_lane_config: ok (${repoScan.filesScanned} files scanned)`);
} finally {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
}
