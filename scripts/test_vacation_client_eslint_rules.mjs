import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const clientRoot = path.join(repo, 'apps', 'vacation-client');
const configUrl = pathToFileURL(path.join(clientRoot, 'eslint.config.js')).href;
const config = await import(configUrl);
const clientRequire = createRequire(path.join(clientRoot, 'package.json'));
const { ESLint } = await import(pathToFileURL(clientRequire.resolve('eslint')).href);
const eslint = new ESLint({ cwd: clientRoot });

const BANNED_API = /\b(useEffect|useLayoutEffect|setTimeout|setInterval|requestAnimationFrame|requestIdleCallback)\b/;

const effectSnippet = [
  "import { useEffect, useState } from 'react';",
  'function SyntheticEffect({ value }: { value: number }) {',
  '  const [doubled, setDoubled] = useState(0);',
  '  useEffect(() => { setDoubled(value * 2); }, [value]);',
  '  return <span>{doubled}</span>;',
  '}',
  '',
].join('\n');

const timerSnippet = [
  "import { useState } from 'react';",
  'function SyntheticTimer() {',
  "  const [label, setLabel] = useState('');",
  "  const show = () => { setLabel('saved'); setTimeout(() => setLabel(''), 1000); };",
  '  return <button onClick={show}>{label}</button>;',
  '}',
  '',
].join('\n');

const variantSnippets = {
  layoutEffect: "import { useLayoutEffect } from 'react';\nfunction V() { useLayoutEffect(() => undefined, []); return null; }\n",
  namespaceEffect: "import * as React from 'react';\nfunction V() { React.useEffect(() => undefined, []); return null; }\n",
  windowTimeout: "function V() { const go = () => window.setTimeout(() => undefined, 5); return <button onClick={go} />; }\n",
  interval: "function V() { const go = () => setInterval(() => undefined, 5); return <button onClick={go} />; }\n",
  frame: "function V() { const go = () => requestAnimationFrame(() => undefined); return <button onClick={go} />; }\n",
  idle: "function V() { const go = () => requestIdleCallback(() => undefined); return <button onClick={go} />; }\n",
};

async function lint(code, relPath) {
  const [result] = await eslint.lintText(code, { filePath: path.join(clientRoot, relPath) });
  return result.messages.filter((m) => m.ruleId === 'no-restricted-syntax' || m.ruleId === 'no-restricted-imports');
}

test('npm run lint passes on HEAD', () => {
  const result = spawnSync('npm', ['run', 'lint'], { cwd: clientRoot, encoding: 'utf8' });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
});

test('a component using useEffect fails with the remediation message', async () => {
  const messages = await lint(effectSnippet, 'src/components/SyntheticEffect.tsx');
  assert.ok(messages.length >= 2, JSON.stringify(messages));
  for (const m of messages) {
    assert.equal(m.severity, 2);
    assert.ok(m.message.endsWith(config.effectBanMessage), m.message);
  }
  assert.match(config.effectBanMessage, /src\/hooks\//);
});

test('a screen using setTimeout fails with the remediation message', async () => {
  const messages = await lint(timerSnippet, 'src/screens/SyntheticTimerScreen.tsx');
  assert.equal(messages.length, 1, JSON.stringify(messages));
  assert.equal(messages[0].severity, 2);
  assert.equal(messages[0].message, config.timerBanMessage);
  assert.match(config.timerBanMessage, /src\/hooks\//);
});

test('every banned effect and timer form is caught in components', async () => {
  for (const [name, code] of Object.entries(variantSnippets)) {
    const messages = await lint(code, `src/components/Synthetic${name}.tsx`);
    assert.ok(messages.length >= 1, `${name} was not flagged`);
    assert.ok(messages.every((m) => m.severity === 2), name);
  }
});

test('hooks under src/hooks may own effects and timers', async () => {
  const hookCode = [
    "import { useEffect, useState } from 'react';",
    'function useSyntheticTick(ms: number) {',
    '  const [tick, setTick] = useState(0);',
    '  useEffect(() => { const id = setInterval(() => setTick((t) => t + 1), ms); return () => clearInterval(id); }, [ms]);',
    '  return tick;',
    '}',
    '',
  ].join('\n');
  assert.deepEqual(await lint(hookCode, 'src/hooks/useSyntheticTick.ts'), []);
});

test('legacy ratchet only lists component and screen files that still need it', () => {
  assert.ok(Array.isArray(config.legacyEffectFiles));
  assert.equal(new Set(config.legacyEffectFiles).size, config.legacyEffectFiles.length);
  for (const rel of config.legacyEffectFiles) {
    assert.match(rel, /^src\/(components|screens)\/[^*]+\.tsx?$/, rel);
    const abs = path.join(clientRoot, rel);
    assert.ok(existsSync(abs), `${rel} no longer exists; remove it from legacyEffectFiles`);
    assert.match(readFileSync(abs, 'utf8'), BANNED_API, `${rel} no longer uses a banned API; remove it from legacyEffectFiles`);
  }
});

test('legacy files are the only components or screens exempt from the ban', async () => {
  for (const rel of config.legacyEffectFiles) {
    assert.deepEqual(await lint(effectSnippet, rel), [], rel);
  }
  const fresh = await eslint.calculateConfigForFile(path.join(clientRoot, 'src/components/ListRow.tsx'));
  assert.equal(fresh.rules['no-restricted-syntax'][0], 2);
  assert.equal(fresh.rules['no-restricted-imports'][0], 2);
});
