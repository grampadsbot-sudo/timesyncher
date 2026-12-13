#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  inCommentScope,
  scanComments,
  stripComments,
  walkCommentFiles,
} from './lib/comment-tools.mjs';

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const checker = path.join(repo, 'scripts/check-no-comments.mjs');

assert.equal(inCommentScope('scripts/fixtures/code-ratchet/workaround.mjs'), false);
assert.equal(inCommentScope('src/vacation/place-search.mjs'), true);
assert.equal(inCommentScope('lib/shared/conversation-manager/index.js'), true);

const parityDir = fs.mkdtempSync(path.join(os.tmpdir(), 'no-comments-lib-parity-'));
try {
  const sentinelText = [
    '// sentinel comment',
    '// eslint-disable-next-line no-empty',
    'export const protocol = /https?:\\/\\//;',
    '',
  ].join('\n');
  for (const root of ['src', 'lib']) {
    fs.mkdirSync(path.join(parityDir, root), { recursive: true });
    fs.writeFileSync(path.join(parityDir, root, 'sentinel.mjs'), sentinelText, 'utf8');
  }
  assert.deepEqual(walkCommentFiles(parityDir), ['lib/sentinel.mjs', 'src/sentinel.mjs']);
  for (const rel of ['lib/sentinel.mjs', 'src/sentinel.mjs']) {
    const hits = scanComments(rel, fs.readFileSync(path.join(parityDir, rel), 'utf8'));
    assert.deepEqual(hits.map((row) => [row.file, row.line]), [[rel, 1]]);
  }
} finally {
  fs.rmSync(parityDir, { recursive: true, force: true });
}

const stripped = stripComments(
  'const sampleValue = 1;\n// explain hack\n',
  { ext: '.mjs', file: 'src/sample.mjs' },
);
assert.doesNotMatch(stripped, /explain hack/);
assert.match(stripped, /sampleValue = 1/);

const kept = stripComments(
  'void fn();\n// eslint-disable-next-line no-empty\nfn();\n',
  { ext: '.mjs', file: 'src/sample.mjs' },
);
assert.match(kept, /eslint-disable-next-line/);

assert.deepEqual(
  scanComments('src/sample.mjs', 'const sampleValue = 1;\n// leftover\n').map((row) => row.line),
  [2],
);

assert.equal(scanComments('src/sample.mjs', 'try {} catch { /* hidden */ }\n').length, 1);
assert.equal(scanComments('src/sample.mjs', 'const value = /** @type {string} */ (input);\n').length, 1);
assert.equal(scanComments('src/sample.mjs', 'const protocol = /https?:\\/\\//;\n').length, 0);

for (const negativeRel of [
  `src/no-comment-negative-${process.pid}.mjs`,
  `lib/no-comment-negative-${process.pid}.mjs`,
]) {
  const negativeFile = path.join(repo, negativeRel);
  try {
    fs.writeFileSync(negativeFile, 'export const value = true;\n// executable checker must reject this\n', 'utf8');
    const negativeRun = spawnSync(process.execPath, [checker], { cwd: repo, encoding: 'utf8' });
    assert.notEqual(negativeRun.status, 0, `checker accepted a real scoped source comment in ${negativeRel}`);
    assert.match(negativeRun.stderr, new RegExp(`${negativeRel}:2`));
  } finally {
    fs.rmSync(negativeFile, { force: true });
  }
}

const repoRun = spawnSync(process.execPath, [checker], { cwd: repo, encoding: 'utf8' });
assert.equal(
  repoRun.status,
  0,
  `${repoRun.stderr}\n${repoRun.stdout}`,
);

assert.equal(scanComments('src/sample.mjs', '/** doc */\nexport const a = 1;\n').length, 1);

process.stdout.write('no-comment check tests passed\n');
