import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  GROUNDING_REDIRECT_MODULES,
  RULE_IDS,
  classify,
  scanRoots,
  scanText,
} from './check-code-ratchet.mjs';
import {
  GROUNDING_HOST_LITERAL,
  GROUNDING_PATH_LITERAL,
  GROUNDING_REGEX_SOURCE,
  GROUNDING_SAMPLE_URL,
} from './fixtures/code-ratchet/grounding-redirect.mjs';

const script = fileURLToPath(new URL('./check-code-ratchet.mjs', import.meta.url));
const repo = fileURLToPath(new URL('..', import.meta.url));
const pathSymbol = GROUNDING_PATH_LITERAL.replace(/^\/|\/$/g, '');

function runGuard(cwd) {
  return spawnSync(process.execPath, [script], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, BASE: '', GITHUB_BASE_REF: '' },
  });
}

function writeTree(dir, files, baseline = []) {
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
  const baselinePath = path.join(dir, 'scripts/code-ratchet-baseline.json');
  fs.mkdirSync(path.dirname(baselinePath), { recursive: true });
  fs.writeFileSync(baselinePath, `${JSON.stringify(baseline, null, 2)}\n`);
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

assert.equal(RULE_IDS.includes('GROUNDING-REDIRECT-ONLY'), true);
assert.deepEqual(GROUNDING_REDIRECT_MODULES, ['src/vacation/grounding-url.mjs', 'lib/grounding-url.js']);

const rogueBoth = `const u = ${JSON.stringify(GROUNDING_SAMPLE_URL)};\nvoid u;\n`;
const rogueHostOnly = `const h = ${JSON.stringify(GROUNDING_HOST_LITERAL)};\nvoid h;\n`;
const rogueHostRegex = `const r = ${GROUNDING_REGEX_SOURCE};\nvoid r;\n`;
const roguePathOnly = `const p = ${JSON.stringify(GROUNDING_PATH_LITERAL)};\nvoid p;\n`;

assert.deepEqual(
  scanText('src/vacation/rogue-grounding.mjs', rogueBoth)
    .filter((f) => f.rule === 'GROUNDING-REDIRECT-ONLY')
    .map((f) => f.symbol),
  [GROUNDING_HOST_LITERAL, pathSymbol],
);
assert.equal(classify(scanText('src/vacation/rogue-grounding.mjs', rogueBoth), []).fail.length, 2);

assert.deepEqual(
  scanText('lib/rogue-host.js', rogueHostOnly)
    .filter((f) => f.rule === 'GROUNDING-REDIRECT-ONLY')
    .map((f) => f.symbol),
  [GROUNDING_HOST_LITERAL],
);
assert.deepEqual(
  scanText('lib/rogue-host-regex.js', rogueHostRegex)
    .filter((f) => f.rule === 'GROUNDING-REDIRECT-ONLY')
    .map((f) => f.symbol),
  [GROUNDING_HOST_LITERAL],
);
assert.deepEqual(
  scanText('src/vacation/rogue-path.mjs', roguePathOnly)
    .filter((f) => f.rule === 'GROUNDING-REDIRECT-ONLY')
    .map((f) => f.symbol),
  [pathSymbol],
);

for (const allowedFile of [...GROUNDING_REDIRECT_MODULES, 'scripts/test_grounding_redirect_url_guard.mjs']) {
  assert.deepEqual(
    scanText(allowedFile, rogueBoth).filter((f) => f.rule === 'GROUNDING-REDIRECT-ONLY'),
    [],
    `existing file must remain allowed: ${allowedFile}`,
  );
}

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'code-ratchet-grounding-'));
try {
  const libVendoredBody = `function copyCheck(u) { return String(u).includes(${JSON.stringify(GROUNDING_HOST_LITERAL)}); }\nvoid copyCheck;\n`;
  const sharedAdminVendoredBody = `function adminCheck(u) { return String(u).includes(${JSON.stringify(GROUNDING_PATH_LITERAL)}); }\nvoid adminCheck;\n`;
  const existingLibBody = `const existingHost = ${JSON.stringify(GROUNDING_HOST_LITERAL)};\nconst existingPath = ${JSON.stringify(GROUNDING_PATH_LITERAL)};\nvoid [existingHost, existingPath];\n`;
  const existingSrcBody = `const srcHost = ${JSON.stringify(GROUNDING_HOST_LITERAL)};\nconst srcPath = ${JSON.stringify(GROUNDING_PATH_LITERAL)};\nvoid [srcHost, srcPath];\n`;
  const manifest = [
    `${sha256(existingLibBody)}  lib/grounding-url.js`,
    `${sha256(libVendoredBody)}  lib/new-vendored-grounding.js`,
    `${sha256(sharedAdminVendoredBody)}  public/shared-admin/new-vendored-grounding.js`,
    '',
  ].join('\n');

  writeTree(tempDir, {
    'src/vacation/grounding-url.mjs': existingSrcBody,
    'lib/grounding-url.js': existingLibBody,
    'lib/new-vendored-grounding.js': libVendoredBody,
    'public/shared-admin/new-vendored-grounding.js': sharedAdminVendoredBody,
    'public/shared-admin/SHA256SUMS': manifest,
    'scripts/entry.mjs': 'import "../src/vacation/grounding-url.mjs";\n',
  });

  const findings = scanRoots(tempDir).filter((f) => f.rule === 'GROUNDING-REDIRECT-ONLY');
  assert.deepEqual(
    findings.map((f) => [f.file, f.symbol]),
    [
      ['lib/new-vendored-grounding.js', GROUNDING_HOST_LITERAL],
      ['public/shared-admin/new-vendored-grounding.js', pathSymbol],
    ],
  );

  const run = runGuard(tempDir);
  assert.equal(run.status, 1, run.stdout);
  assert.match(run.stderr, /FAIL\tGROUNDING-REDIRECT-ONLY\tlib\/new-vendored-grounding\.js:\d+/);
  assert.match(run.stderr, /FAIL\tGROUNDING-REDIRECT-ONLY\tpublic\/shared-admin\/new-vendored-grounding\.js:\d+/);
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}

const repoRun = runGuard(repo);
assert.equal(repoRun.status, 0, repoRun.stderr);
assert.match(repoRun.stdout, /RULE\tGROUNDING-REDIRECT-ONLY\treport=0\tfail=0\t/);

console.log('test_code_ratchet_grounding_redirect: PASS');
