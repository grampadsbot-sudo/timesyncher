import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkAgentsMap,
  collectRegisteredScripts,
  parseAgentsMap,
} from './check-agents-map.mjs';

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const checkerPath = path.join(repoRoot, 'scripts/check-agents-map.mjs');

const TABLE_HEAD = [
  '# Agent map',
  '',
  '| Rule | Mistake class | Enforced by |',
  '|------|----------------|-------------|',
].join('\n');

function withTempRepo(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vk-agents-map-'));
  try {
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'scripts/offline-tests.d'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.github/workflows'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'apps/client/test'), { recursive: true });

    fs.writeFileSync(path.join(dir, 'src/guard.mjs'), 'const ok = true;\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'scripts/test_offline_reg.mjs'), 'process.exit(0);\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'scripts/test_pkg_reg.mjs'), 'process.exit(0);\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'scripts/check_ci_reg.mjs'), 'process.exit(0);\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'scripts/test_unregistered.mjs'), 'process.exit(0);\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'apps/client/test/run-all.mjs'), 'process.exit(0);\n', 'utf8');

    fs.writeFileSync(
      path.join(dir, 'scripts/offline-tests.d/0001-sample.txt'),
      'scripts/test_offline_reg.mjs\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ scripts: { 'test:pkg': 'node scripts/test_pkg_reg.mjs' } }, null, 2),
      'utf8',
    );
    fs.writeFileSync(
      path.join(dir, 'apps/client/package.json'),
      JSON.stringify({ scripts: { test: 'node test/run-all.mjs' } }, null, 2),
      'utf8',
    );
    fs.writeFileSync(
      path.join(dir, '.github/workflows/evidence-secrets.yml'),
      [
        'jobs:',
        '  checks:',
        '    steps:',
        '      - name: Check script',
        '        run: node scripts/check_ci_reg.mjs',
        '      - name: Client checks',
        '        run: |',
        '          cd apps/client',
        '          npm run test',
      ].join('\n'),
      'utf8',
    );
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const liveResult = checkAgentsMap(repoRoot);
assert.deepEqual(liveResult.errors, [], `live AGENTS.md failed: ${liveResult.errors.join('\n')}`);
assert.ok(liveResult.rows.length >= 10, `expected at least 10 enforcement rows, got ${liveResult.rows.length}`);

const liveCli = spawnSync(process.execPath, [checkerPath], { cwd: repoRoot, encoding: 'utf8' });
assert.equal(liveCli.status, 0, `${liveCli.stderr}\n${liveCli.stdout}`);
assert.match(liveCli.stdout, /agents map check passed/);

const liveRegistered = collectRegisteredScripts(repoRoot);
assert.equal(liveRegistered.has('scripts/test_check_agents_map.mjs'), true);
assert.equal(liveRegistered.has('scripts/check-no-comments.mjs'), true);
assert.equal(liveRegistered.has('scripts/check-code-ratchet.mjs'), true);
assert.equal(liveRegistered.has('apps/vacation-client/test/run-all.mjs'), true);

withTempRepo((dir) => {
  const validDoc = [
    TABLE_HEAD,
    '| Guard offline test | Drift | `src/guard.mjs`, `scripts/test_offline_reg.mjs` |',
    '| Guard package script | Drift | `src/guard.mjs`, `scripts/test_pkg_reg.mjs` |',
    '| Guard CI workflow script | Drift | `src/guard.mjs`, `scripts/check_ci_reg.mjs` |',
    '| Guard client runner | Drift | `apps/client/package.json`, `apps/client/test/run-all.mjs` |',
  ].join('\n');
  const parsed = parseAgentsMap(validDoc);
  assert.equal(parsed.foundTable, true);
  assert.equal(parsed.rows.length, 4);
  const okRes = checkAgentsMap(dir, { text: validDoc });
  assert.deepEqual(okRes.errors, []);

  const missingFileDoc = [
    TABLE_HEAD,
    '| Missing file row | Drift | `src/missing.mjs`, `scripts/test_offline_reg.mjs` |',
    '| Missing rule ref `src/nope.mjs` | Drift | `src/guard.mjs`, `scripts/test_offline_reg.mjs` |',
    '| Missing dir ref | Drift | `scripts/no-such-dir/`, `scripts/test_offline_reg.mjs` |',
  ].join('\n');
  const missingRes = checkAgentsMap(dir, { text: missingFileDoc });
  assert.equal(missingRes.errors.length, 3, missingRes.errors.join('\n'));
  assert.match(missingRes.errors[0], /src\/missing\.mjs.*does not exist on disk/);
  assert.match(missingRes.errors[1], /src\/nope\.mjs.*does not exist on disk/);
  assert.match(missingRes.errors[2], /scripts\/no-such-dir\/.*does not exist on disk/);

  const unregisteredDoc = [
    TABLE_HEAD,
    '| Unregistered test row | Drift | `src/guard.mjs`, `scripts/test_unregistered.mjs` |',
  ].join('\n');
  const unregisteredRes = checkAgentsMap(dir, { text: unregisteredDoc });
  assert.ok(
    unregisteredRes.errors.some((e) => /scripts\/test_unregistered\.mjs.*not registered/.test(e)),
    unregisteredRes.errors.join('\n'),
  );

  const proseOnlyDoc = [
    TABLE_HEAD,
    '| Empty enforcement | Drift |  |',
    '| Prose enforcement | Drift | developers remember to check |',
    '| Non-path code token | Drift | `remember carefully` |',
  ].join('\n');
  const proseRes = checkAgentsMap(dir, { text: proseOnlyDoc });
  assert.equal(proseRes.errors.length, 3, proseRes.errors.join('\n'));
  assert.match(proseRes.errors[0], /Enforced by column is empty/);
  assert.match(proseRes.errors[1], /prose-only enforcement/);
  assert.match(proseRes.errors[2], /prose-only enforcement/);

  const codeOnlyNoTestDoc = [
    TABLE_HEAD,
    '| Unchecked code row | Drift | `src/guard.mjs` |',
  ].join('\n');
  const codeOnlyRes = checkAgentsMap(dir, { text: codeOnlyNoTestDoc });
  assert.equal(codeOnlyRes.errors.length, 1, codeOnlyRes.errors.join('\n'));
  assert.match(codeOnlyRes.errors[0], /cites no registered test or CI check script/);

  const noTableRes = checkAgentsMap(dir, { text: '# Just prose\n\nNo table here.\n' });
  assert.equal(noTableRes.errors.length, 1);
  assert.match(noTableRes.errors[0], /no enforcement map table/);

  const emptyTableRes = checkAgentsMap(dir, { text: `${TABLE_HEAD}\n` });
  assert.equal(emptyTableRes.errors.length, 1);
  assert.match(emptyTableRes.errors[0], /has no rows/);

  fs.writeFileSync(path.join(dir, 'AGENTS.md'), missingFileDoc, 'utf8');
  const failCli = spawnSync(process.execPath, [checkerPath, '--root', dir], { cwd: repoRoot, encoding: 'utf8' });
  assert.notEqual(failCli.status, 0, 'CLI must fail on broken AGENTS.md');
  assert.match(failCli.stderr, /agents map check failed/);
});

process.stdout.write('agents map check tests passed\n');
