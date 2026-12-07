import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_MIN_KILL_RATE,
  DEFAULT_TEST_REL,
  POTETO_MUTANTS,
  runMutationCheck,
} from './mutation-check-poteto.mjs';

const REPO_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function sha256File(absPath) {
  return createHash('sha256').update(readFileSync(absPath)).digest('hex');
}

test('real poteto regression suite passes the mutation gate without mutating the working tree', () => {
  const targetFiles = [...new Set(POTETO_MUTANTS.map((mutant) => mutant.file))];
  const beforeHashes = new Map(targetFiles.map((rel) => [rel, sha256File(path.join(REPO_ROOT, rel))]));

  const report = runMutationCheck({
    repoRoot: REPO_ROOT,
    testFile: path.join(REPO_ROOT, DEFAULT_TEST_REL),
    minKillRate: DEFAULT_MIN_KILL_RATE,
  });

  const afterHashes = new Map(targetFiles.map((rel) => [rel, sha256File(path.join(REPO_ROOT, rel))]));
  assert.deepEqual(afterHashes, beforeHashes, 'working tree source files must remain untouched');

  assert.equal(report.baselineFailed, false);
  assert.equal(report.ok, true, `expected mutation gate to pass, got: ${report.remediation}`);
  assert.equal(report.total, POTETO_MUTANTS.length);
  assert.ok(report.killRate >= DEFAULT_MIN_KILL_RATE, `expected kill rate >= ${DEFAULT_MIN_KILL_RATE}%, got ${report.killRate.toFixed(1)}%`);

  const kinds = new Set(report.results.filter((row) => row.killed).map((row) => row.kind));
  for (const requiredKind of ['boolean-flip', 'conditional-negation', 'comparison-boundary-flip', 'return-early-omit-guard']) {
    assert.ok(kinds.has(requiredKind), `expected at least one killed mutant of kind ${requiredKind}`);
  }

  const files = new Set(report.results.filter((row) => row.killed).map((row) => row.file));
  for (const requiredFile of [
    'src/vacation/reply-ship.mjs',
    'src/vacation/vk-conversation-manager.mjs',
    'src/vacation/thing-dossier-fields.mjs',
  ]) {
    assert.ok(files.has(requiredFile), `expected killed mutants in ${requiredFile}`);
  }
});

test('synthetic tautological test fails the mutation gate with a clear remediation message', (t) => {
  const scratch = mkdtempSync(path.join(tmpdir(), 'poteto-weak-test-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));

  const weakTestPath = path.join(scratch, 'weak_regressions.mjs');
  const uniqueNames = [...new Set(POTETO_MUTANTS.map((mutant) => mutant.testPattern))];
  const weakSource = [
    "import assert from 'node:assert/strict';",
    "import test from 'node:test';",
    ...uniqueNames.map((name) => `test(${JSON.stringify(name)}, () => { assert.equal(1, 1); });`),
    '',
  ].join('\n');
  writeFileSync(weakTestPath, weakSource, 'utf8');

  const report = runMutationCheck({
    repoRoot: REPO_ROOT,
    testFile: weakTestPath,
    minKillRate: DEFAULT_MIN_KILL_RATE,
  });

  assert.equal(report.baselineFailed, false);
  assert.equal(report.ok, false);
  assert.equal(report.killedCount, 0);
  assert.equal(report.survivedCount, POTETO_MUTANTS.length);
  assert.equal(report.killRate, 0);
  assert.match(report.remediation, /^Remediation:/);
  assert.match(report.remediation, /below the 80% gate/);
  assert.match(report.remediation, /Strengthen assertions/);

  const cli = spawnSync(
    process.execPath,
    [path.join(REPO_ROOT, 'scripts/mutation-check-poteto.mjs'), '--test-file', weakTestPath],
    { cwd: REPO_ROOT, encoding: 'utf8' },
  );
  assert.notEqual(cli.status, 0, 'CLI must exit non-zero when kill rate is below threshold');
  assert.match(cli.stderr, /poteto mutation check failed: 0\/\d+ killed \(0\.0%, min 80%/);
  assert.match(cli.stderr, /Remediation:/);
});
