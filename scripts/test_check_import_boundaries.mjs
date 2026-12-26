import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BASELINE_NOTE,
  BASELINE_REL,
  RULE_IDS,
  classify,
  evaluate,
  parseImports,
  scanRoots,
  scanText,
} from './check-import-boundaries.mjs';

const script = fileURLToPath(new URL('./check-import-boundaries.mjs', import.meta.url));
const repo = fileURLToPath(new URL('..', import.meta.url));
const IMP = ['im', 'port'].join('');
const EXP = ['ex', 'port'].join('');
const tempDirs = [];

function makeTemp(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runGuard(cwd, env = {}, args = []) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, BASE: '', GITHUB_BASE_REF: '', ...env },
  });
}

function writeTree(dir, files, baseline = []) {
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
  const baselinePath = path.join(dir, BASELINE_REL);
  fs.mkdirSync(path.dirname(baselinePath), { recursive: true });
  fs.writeFileSync(baselinePath, `${JSON.stringify(baseline, null, 2)}\n`);
}

function git(cwd, args) {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  });
  assert.equal(result.status, 0, `${args.join(' ')}\n${result.stderr}`);
}

function repoWithBase(baseEntries) {
  const origin = makeTemp('import-boundaries-origin-');
  const work = makeTemp('import-boundaries-work-');
  git(origin, ['init', '--bare']);
  git(work, ['init', '-b', 'base']);
  git(work, ['remote', 'add', 'origin', origin]);
  writeTree(work, { 'src/ok.mjs': `${EXP} const ok = 1;\n` }, baseEntries);
  git(work, ['add', '.']);
  git(work, ['commit', '-m', 'base']);
  git(work, ['push', '-u', 'origin', 'base']);
  return work;
}

function entry(rule, file, symbol) {
  return { rule, file, symbol, note: BASELINE_NOTE };
}

try {
  assert.equal(BASELINE_REL, 'scripts/import-boundaries-allowlist.json');
  assert.deepEqual(RULE_IDS, [
    'BROWSER-NO-SERVER-IMPORT',
    'NO-QUARANTINED-KEEPSAKE-STYLE2',
    'SERVER-NO-CLIENT-IMPORT',
  ]);

  const parsed = parseImports([
    `${IMP} fs from "node:fs";`,
    `${IMP} type { Foo } from "../types/foo";`,
    `${IMP} "side-effect";`,
    `${EXP} * as ns from "./ns.mjs";`,
    `${EXP} { a, b } from "./reexport.mjs";`,
    `${EXP} { localOnly };`,
    `const dyn = () => ${IMP}("node:crypto");`,
    `const tpl = () => ${IMP}(\`node:path\`);`,
    `const text = "${IMP} fake from 'node:os'";`,
    `const re = /${IMP} "node:zlib"/;`,
    'const jsx = <div>label</div>;',
    `obj.${IMP}("node:net");`,
  ].join('\n'));
  assert.deepEqual(parsed.specifiers.map((item) => item.spec), [
    'node:fs',
    '../types/foo',
    'side-effect',
    './ns.mjs',
    './reexport.mjs',
    'node:crypto',
    'node:path',
  ]);

  const browserBadClient = scanText('apps/vacation-client/src/components/Bad.tsx', [
    `${IMP} fs from "node:fs";`,
    `${IMP} path from "path";`,
    `${IMP} route from "../../../../api/[...route].mjs";`,
    `${IMP} mgr from "../../../../lib/shared/conversation-manager/index.js";`,
    `${IMP} sql from "../../../../db/migrations/001_vacation_mvp.sql";`,
    `${EXP} { reply } from "../../../../scripts/vacation-app-reply-rules.mjs";`,
    `const load = () => ${IMP}("../../../../routes/vacation-itinerary.mjs");`,
  ].join('\n'));
  assert.deepEqual(browserBadClient.map((f) => [f.rule, f.symbol]), [
    ['BROWSER-NO-SERVER-IMPORT', 'node:fs'],
    ['BROWSER-NO-SERVER-IMPORT', 'node:path'],
    ['BROWSER-NO-SERVER-IMPORT', 'api/[...route].mjs'],
    ['BROWSER-NO-SERVER-IMPORT', 'lib/shared/conversation-manager/index.js'],
    ['BROWSER-NO-SERVER-IMPORT', 'db/migrations/001_vacation_mvp.sql'],
    ['BROWSER-NO-SERVER-IMPORT', 'scripts/vacation-app-reply-rules.mjs'],
    ['BROWSER-NO-SERVER-IMPORT', 'routes/vacation-itinerary.mjs'],
  ]);
  for (const finding of browserBadClient) {
    assert.match(finding.remediation, /Browser file/);
  }

  const browserBadPublic = scanText('public/bad.mjs', [
    `${IMP} { readFileSync } from "node:fs";`,
    `${IMP} handler from "../api/[...route].mjs";`,
    `${IMP} libMod from "../lib/shared/conversation-manager/index.js";`,
    `${IMP} dbMod from "../db/schema.mjs";`,
    `const s = () => ${IMP}("../scripts/vacation-app-reply-rules.mjs");`,
  ].join('\n'));
  assert.equal(browserBadPublic.length, 5);
  assert.ok(browserBadPublic.every((f) => f.rule === 'BROWSER-NO-SERVER-IMPORT'));

  const browserGood = scanText('apps/vacation-client/src/components/Good.tsx', [
    `${IMP} React from "react";`,
    `${IMP} { loadSharedTrip } from "../api/loadSharedTrip";`,
    `${IMP} { formatUsd } from "../lib/listTabModel.mjs";`,
    `${IMP} { thingBudgetAmount } from "../../../../src/vacation/thing-price.mjs";`,
    `${EXP} function Good() { return <div>{formatUsd(thingBudgetAmount({}))}</div>; }`,
  ].join('\n'));
  assert.deepEqual(browserGood, []);

  const publicGood = scanText('public/good.mjs', `${IMP} { renderEulaMarkdown } from "../src/onboarding/eula-markdown.mjs";\n`);
  assert.deepEqual(publicGood, []);

  const quarantineImport = scanText('routes/bad-keepsake.mjs', [
    `${IMP} { buildStyle2Model } from "../src/vacation/keepsake-style2.mjs";`,
    `${EXP} const run = () => buildStyle2Model({});`,
  ].join('\n'));
  assert.deepEqual(quarantineImport.map((f) => [f.rule, f.symbol]), [
    ['NO-QUARANTINED-KEEPSAKE-STYLE2', 'src/vacation/keepsake-style2.mjs'],
  ]);
  assert.match(quarantineImport[0].remediation, /src\/vacation\/trek-style2-bundle\.mjs/);

  const quarantineSymbol = scanText('src/vacation/bad-keepsake.mjs', `${EXP} function out(x) { return renderStyle2Html(x); }\n`);
  assert.deepEqual(quarantineSymbol.map((f) => [f.rule, f.symbol]), [
    ['NO-QUARANTINED-KEEPSAKE-STYLE2', 'renderStyle2Html'],
  ]);
  assert.match(quarantineSymbol[0].remediation, /AGENTS\.md/);

  const quarantineHandlerOk = scanText('routes/keepsake-order.mjs', `${IMP} { productStyleTwoViewUrl } from "../src/vacation/keepsake-style2-handler.mjs";\n`);
  assert.deepEqual(quarantineHandlerOk, []);

  const quarantineSelfOk = scanText('src/vacation/keepsake-style2.mjs', `${EXP} function renderStyle2Html() { return ""; }\n`);
  assert.deepEqual(quarantineSelfOk, []);

  const quarantineTestOk = scanText('scripts/test_keepsake_style2.mjs', [
    `${IMP} { renderStyle2Html } from "../src/vacation/keepsake-style2.mjs";`,
    'renderStyle2Html({});',
  ].join('\n'));
  assert.deepEqual(quarantineTestOk, []);

  const serverBadRoute = scanText('routes/bad-client.mjs', `${IMP} { formatUsd } from "../apps/vacation-client/src/lib/budgetModel.mjs";\n`);
  assert.deepEqual(serverBadRoute.map((f) => [f.rule, f.symbol]), [
    ['SERVER-NO-CLIENT-IMPORT', 'apps/vacation-client/src/lib/budgetModel.mjs'],
  ]);
  assert.match(serverBadRoute[0].remediation, /src\/vacation\//);

  const serverBadApi = scanText('api/bad.mjs', `${EXP} * from "../apps/vacation-client/src/lib/dayTimelineModel.mjs";\n`);
  assert.deepEqual(serverBadApi.map((f) => [f.rule, f.symbol]), [
    ['SERVER-NO-CLIENT-IMPORT', 'apps/vacation-client/src/lib/dayTimelineModel.mjs'],
  ]);

  const serverBadSrc = scanText('src/vacation/bad.mjs', `const load = () => ${IMP}("../../apps/vacation-client/src/lib/budgetModel.mjs");\n`);
  assert.deepEqual(serverBadSrc.map((f) => [f.rule, f.symbol]), [
    ['SERVER-NO-CLIENT-IMPORT', 'apps/vacation-client/src/lib/budgetModel.mjs'],
  ]);

  const classified = classify(serverBadSrc, [
    entry('SERVER-NO-CLIENT-IMPORT', 'src/vacation/bad.mjs', 'apps/vacation-client/src/lib/budgetModel.mjs'),
  ]);
  assert.equal(classified.fail.length, 0);
  assert.equal(classified.report.length, 1);

  const syntheticDir = makeTemp('import-boundaries-synth-');
  writeTree(syntheticDir, {
    'apps/vacation-client/src/bad.ts': `${IMP} fs from "node:fs";\n${EXP} const x = fs;\n`,
    'routes/bad-quarantine.mjs': `${IMP} { renderStyle2Html } from "../src/vacation/keepsake-style2.mjs";\n${EXP} const y = renderStyle2Html;\n`,
    'src/vacation/bad-client.mjs': `${IMP} { x } from "../../apps/vacation-client/src/bad.ts";\n${EXP} const z = x;\n`,
  }, []);
  const synthFindings = scanRoots(syntheticDir);
  assert.equal(synthFindings.length, 4);
  const synthEval = evaluate(syntheticDir, { baseRef: '' });
  assert.equal(synthEval.fail.length, 4);
  const synthEvalWithBase = evaluate(syntheticDir, { baseRef: 'vk' });
  assert.equal(synthEvalWithBase.fail.length, 5);
  assert.ok(synthEvalWithBase.fail.some((f) => f.rule === 'BASELINE-GROWTH'));
  const synthRun = runGuard(syntheticDir);
  assert.equal(synthRun.status, 1, synthRun.stdout);
  assert.match(synthRun.stderr, /FAIL\tBROWSER-NO-SERVER-IMPORT\tapps\/vacation-client\/src\/bad\.ts:1\tnode:fs/);
  assert.match(synthRun.stderr, /FAIL\tNO-QUARANTINED-KEEPSAKE-STYLE2\troutes\/bad-quarantine\.mjs:1\tsrc\/vacation\/keepsake-style2\.mjs/);
  assert.match(synthRun.stderr, /FAIL\tNO-QUARANTINED-KEEPSAKE-STYLE2\troutes\/bad-quarantine\.mjs:1\trenderStyle2Html/);
  assert.match(synthRun.stderr, /FAIL\tSERVER-NO-CLIENT-IMPORT\tsrc\/vacation\/bad-client\.mjs:1\tapps\/vacation-client\/src\/bad\.ts/);
  assert.match(synthRun.stderr, /REMEDIATION:/);

  const sha = (text) => createHash('sha256').update(text).digest('hex');
  const vendorDir = makeTemp('import-boundaries-vendored-');
  const libText = `${EXP} const helper = 1;\n`;
  const sharedText = [
    `${IMP} { helper } from "../../lib/pinned.js";`,
    `${IMP} { other } from "../../lib/unpinned.js";`,
    `${IMP} { edited } from "../../lib/tampered.js";`,
    `${IMP} fs from "node:fs";`,
    `${EXP} const view = [helper, other, edited, fs];`,
  ].join('\n');
  const tamperedSharedText = `${IMP} { helper } from "../../lib/pinned.js";\n${EXP} const t = helper;\n`;
  writeTree(vendorDir, {
    'lib/pinned.js': libText,
    'lib/unpinned.js': libText,
    'lib/tampered.js': `${libText}${EXP} const localEdit = 2;\n`,
    'public/shared-admin/view.js': sharedText,
    'public/shared-admin/tampered.js': `${tamperedSharedText}${EXP} const localEdit = 3;\n`,
    'public/local.js': `${IMP} { helper } from "../lib/pinned.js";\n${EXP} const l = helper;\n`,
    'public/shared-admin/SHA256SUMS': [
      `${sha(libText)}  lib/pinned.js`,
      `${sha(libText)}  lib/tampered.js`,
      `${sha(sharedText)}  public/shared-admin/view.js`,
      `${sha(tamperedSharedText)}  public/shared-admin/tampered.js`,
      '',
    ].join('\n'),
  }, []);
  const vendorFindings = scanRoots(vendorDir).map((f) => [f.rule, f.file, f.symbol]);
  assert.deepEqual(vendorFindings, [
    ['BROWSER-NO-SERVER-IMPORT', 'public/local.js', 'lib/pinned.js'],
    ['BROWSER-NO-SERVER-IMPORT', 'public/shared-admin/tampered.js', 'lib/pinned.js'],
    ['BROWSER-NO-SERVER-IMPORT', 'public/shared-admin/view.js', 'lib/tampered.js'],
    ['BROWSER-NO-SERVER-IMPORT', 'public/shared-admin/view.js', 'lib/unpinned.js'],
    ['BROWSER-NO-SERVER-IMPORT', 'public/shared-admin/view.js', 'node:fs'],
  ]);
  const vendorRun = runGuard(vendorDir);
  assert.equal(vendorRun.status, 1, vendorRun.stdout);
  assert.doesNotMatch(vendorRun.stderr, /view\.js:\d+\tlib\/pinned\.js/);
  assert.match(vendorRun.stderr, /import boundaries check failed \(0 report, 5 fail\)/);
  assert.deepEqual(
    scanText('public/shared-admin/view.js', sharedText).map((f) => f.symbol),
    ['lib/pinned.js', 'lib/unpinned.js', 'lib/tampered.js', 'node:fs'],
  );

  const grownDir = repoWithBase([]);
  fs.writeFileSync(
    path.join(grownDir, BASELINE_REL),
    `${JSON.stringify([entry('SERVER-NO-CLIENT-IMPORT', 'src/vacation/new.mjs', 'apps/vacation-client/src/lib/budgetModel.mjs')], null, 2)}\n`,
  );
  const grownRun = runGuard(grownDir, { BASE: 'base' });
  assert.equal(grownRun.status, 1, grownRun.stdout);
  assert.match(grownRun.stderr, /FAIL\tBASELINE-GROWTH/);
  assert.match(grownRun.stderr, /ratchet only shrinks/);

  const shrunkDir = repoWithBase([
    entry('SERVER-NO-CLIENT-IMPORT', 'src/vacation/a.mjs', 'apps/vacation-client/src/lib/budgetModel.mjs'),
    entry('SERVER-NO-CLIENT-IMPORT', 'src/vacation/b.mjs', 'apps/vacation-client/src/lib/dayTimelineModel.mjs'),
  ]);
  fs.writeFileSync(
    path.join(shrunkDir, BASELINE_REL),
    `${JSON.stringify([entry('SERVER-NO-CLIENT-IMPORT', 'src/vacation/a.mjs', 'apps/vacation-client/src/lib/budgetModel.mjs')], null, 2)}\n`,
  );
  const shrunkRun = runGuard(shrunkDir, { BASE: 'base' });
  assert.equal(shrunkRun.status, 0, shrunkRun.stderr);

  const pruneDir = makeTemp('import-boundaries-prune-');
  writeTree(pruneDir, {
    'src/vacation/live.mjs': `${IMP} { x } from "../../apps/vacation-client/src/lib/budgetModel.mjs";\n${EXP} const y = x;\n`,
  }, [
    entry('SERVER-NO-CLIENT-IMPORT', 'src/vacation/live.mjs', 'apps/vacation-client/src/lib/budgetModel.mjs'),
    entry('SERVER-NO-CLIENT-IMPORT', 'src/vacation/gone.mjs', 'apps/vacation-client/src/lib/dayTimelineModel.mjs'),
  ]);
  const pruneRun = runGuard(pruneDir, {}, ['--prune']);
  assert.equal(pruneRun.status, 0, pruneRun.stderr);
  assert.match(pruneRun.stdout, /STALE\tSERVER-NO-CLIENT-IMPORT\tsrc\/vacation\/gone\.mjs/);
  const pruned = JSON.parse(fs.readFileSync(path.join(pruneDir, BASELINE_REL), 'utf8'));
  assert.deepEqual(pruned.map((row) => row.file), ['src/vacation/live.mjs']);

  const repoBaseline = JSON.parse(fs.readFileSync(path.join(repo, BASELINE_REL), 'utf8'));
  assert.ok(Array.isArray(repoBaseline));
  for (const row of repoBaseline) assert.equal(row.note, BASELINE_NOTE);

  const repoRun = runGuard(repo);
  assert.equal(repoRun.status, 0, repoRun.stderr);
  assert.equal(repoRun.stderr, '');
  assert.match(repoRun.stdout, /import boundaries check passed \(\d+ report, 0 fail\)/);
  const steering = 'public/shared-admin/admin-steering.js';
  const steeringText = fs.readFileSync(path.join(repo, steering), 'utf8');
  assert.ok(scanText(steering, steeringText).some((f) => f.symbol === 'lib/turn-timing.js'));
  assert.ok(!scanRoots(repo).some((f) => f.file === steering && f.symbol === 'lib/turn-timing.js'));

  process.stdout.write('import boundaries check test passed\n');
} finally {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
}
