import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readOfflineTestList } from './lib/offline-test-list.mjs';

const FILE_EXT_RE = /(?:^|\/)[A-Za-z0-9_-][A-Za-z0-9._-]*\.(?:mjs|js|cjs|ts|tsx|jsx|json|jsonl|yml|yaml|md|mdc|txt|py|sh|html|css|sql|patch)$/i;
const DIR_PATH_RE = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*\/$/;
const SLASH_PATH_RE = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+$/;
const SCRIPT_REF_RE = /(?:^|[\s"'=])(\.?\/?(?:scripts|src|apps|routes|api)\/[A-Za-z0-9_./-]+\.(?:mjs|js|cjs|ts|py|sh))\b/g;
const LOCAL_SCRIPT_RE = /(?:^|[\s"'=])(\.?\/?[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.(?:mjs|js|cjs|ts|py|sh))\b/g;
const KNOWN_ROOT_DIRS = new Set([
  'src',
  'apps',
  'scripts',
  'routes',
  'api',
  'features',
  'evidence',
  '.github',
  '.cursor',
  'public',
  'baselines',
]);

function normPosix(value) {
  return String(value || '').split(path.sep).join('/').replace(/^\.\//, '');
}

function splitTableRow(line) {
  const trimmed = line.trim();
  const inner = trimmed.replace(/^\|/, '').replace(/\|$/, '');
  const cells = [];
  let current = '';
  let inCode = false;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === '`') {
      inCode = !inCode;
      current += ch;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function isDividerRow(cells) {
  return cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/.test(cell));
}

function isEnforcementHeader(cells) {
  if (cells.length < 3) return false;
  const first = cells[0].toLowerCase();
  const second = cells[1].toLowerCase();
  const third = cells[2].toLowerCase();
  return first === 'rule' && second === 'mistake class' && third === 'enforced by';
}

export function parseAgentsMap(text) {
  const lines = String(text || '').split(/\r?\n/);
  const rows = [];
  let foundTable = false;
  let inTable = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim().startsWith('|')) {
      inTable = false;
      continue;
    }
    const cells = splitTableRow(line);
    if (isEnforcementHeader(cells)) {
      foundTable = true;
      inTable = true;
      continue;
    }
    if (!inTable) continue;
    if (isDividerRow(cells)) continue;
    rows.push({
      line: i + 1,
      rule: cells[0] || '',
      mistakeClass: cells[1] || '',
      enforcedBy: cells[2] || '',
    });
  }
  return { foundTable, rows };
}

function classifyPathToken(raw, strictColumn) {
  const cleaned = normPosix(raw.trim());
  if (!cleaned) return null;
  if (cleaned === '.' || cleaned === '..' || cleaned.startsWith('../')) return null;
  if (cleaned.startsWith('/') || cleaned.startsWith('-') || /^https?:\/\//i.test(cleaned)) return null;
  if (/[*?{}[\]()<>=;,]/.test(cleaned)) return null;
  if (DIR_PATH_RE.test(cleaned)) return cleaned;
  if (FILE_EXT_RE.test(cleaned) && /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(cleaned)) return cleaned;
  if (SLASH_PATH_RE.test(cleaned)) {
    const first = cleaned.split('/')[0];
    if (strictColumn || KNOWN_ROOT_DIRS.has(first)) return cleaned;
  }
  return null;
}

function extractRepoPaths(cell, strictColumn) {
  const found = [];
  const seen = new Set();
  const codeRe = /`([^`]+)`/g;
  let match = codeRe.exec(String(cell || ''));
  while (match) {
    const raw = match[1].trim();
    const pieces = /\s/.test(raw) ? raw.split(/\s+/) : [raw];
    const allowBareSlash = strictColumn && pieces.length === 1;
    for (const piece of pieces) {
      const candidate = classifyPathToken(piece, allowBareSlash);
      if (candidate && !seen.has(candidate)) {
        seen.add(candidate);
        found.push(candidate);
      }
    }
    match = codeRe.exec(String(cell || ''));
  }
  return found;
}

function isTestScriptPath(relPath) {
  const clean = relPath.replace(/\/+$/, '');
  if (!/\.(?:mjs|js|cjs|ts|tsx|py|sh)$/i.test(clean)) return false;
  const base = path.posix.basename(clean);
  if (/^(?:test[_-]|smoke_)/i.test(base)) return true;
  if (/\.(?:test|spec)\.[^.]+$/i.test(base)) return true;
  const parts = clean.split('/');
  return parts.includes('test') || parts.includes('tests');
}

function extractScriptRefsFromText(text, out) {
  SCRIPT_REF_RE.lastIndex = 0;
  let match = SCRIPT_REF_RE.exec(String(text || ''));
  while (match) {
    out.add(normPosix(match[1]));
    match = SCRIPT_REF_RE.exec(String(text || ''));
  }
}

function resolveSubdirPackageScript(repoRoot, subDir, scriptName, out) {
  const pkgPath = path.join(repoRoot, subDir, 'package.json');
  if (!fs.existsSync(pkgPath)) return;
  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  } catch (error) {
    throw new Error(`failed to parse ${normPosix(path.relative(repoRoot, pkgPath))}: ${error.message}`);
  }
  const cmd = pkg && pkg.scripts && pkg.scripts[scriptName];
  if (typeof cmd !== 'string') return;
  LOCAL_SCRIPT_RE.lastIndex = 0;
  let match = LOCAL_SCRIPT_RE.exec(cmd);
  while (match) {
    const rel = path.posix.normalize(path.posix.join(subDir, normPosix(match[1])));
    if (!rel.startsWith('..')) out.add(rel);
    match = LOCAL_SCRIPT_RE.exec(cmd);
  }
}

function collectWorkflowScripts(repoRoot, workflowPath, out) {
  if (!fs.existsSync(workflowPath)) return;
  const lines = fs.readFileSync(workflowPath, 'utf8').split(/\r?\n/);
  let currentDir = '.';
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (/^-\s+name:/.test(trimmed) || /^run:/.test(trimmed)) {
      currentDir = '.';
    }
    extractScriptRefsFromText(trimmed, out);
    const cdMatch = trimmed.match(/\bcd\s+([A-Za-z0-9_./-]+)/);
    if (cdMatch) {
      currentDir = path.posix.normalize(path.posix.join(currentDir, cdMatch[1]));
    }
    const npmRunMatch = trimmed.match(/\bnpm\s+run\s+([A-Za-z0-9_:-]+)/);
    if (npmRunMatch && currentDir !== '.' && !currentDir.startsWith('..')) {
      resolveSubdirPackageScript(repoRoot, currentDir, npmRunMatch[1], out);
    }
  }
}

export function collectRegisteredScripts(repoRoot) {
  const registered = new Set();
  const offlineDir = path.join(repoRoot, 'scripts/offline-tests.d');
  if (fs.existsSync(offlineDir)) {
    const txtFiles = fs.readdirSync(offlineDir).filter((name) => name.endsWith('.txt'));
    if (txtFiles.length > 0) {
      for (const entry of readOfflineTestList(offlineDir)) {
        registered.add(normPosix(entry));
      }
    }
  }
  const pkgPath = path.join(repoRoot, 'package.json');
  if (fs.existsSync(pkgPath)) {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    for (const cmd of Object.values((pkg && pkg.scripts) || {})) {
      if (typeof cmd === 'string') extractScriptRefsFromText(cmd, registered);
    }
  }
  collectWorkflowScripts(repoRoot, path.join(repoRoot, '.github/workflows/evidence-secrets.yml'), registered);
  return registered;
}

function pathExistsInRepo(repoRoot, refPath) {
  const clean = refPath.replace(/\/+$/, '');
  const resolvedRoot = path.resolve(repoRoot);
  const abs = path.resolve(resolvedRoot, clean);
  if (abs !== resolvedRoot && !abs.startsWith(`${resolvedRoot}${path.sep}`)) return false;
  if (!fs.existsSync(abs)) return false;
  if (refPath.endsWith('/')) return fs.statSync(abs).isDirectory();
  return true;
}

export function checkAgentsMap(repoRoot, options = {}) {
  const agentsPath = path.join(repoRoot, 'AGENTS.md');
  let text = options.text;
  if (text == null) {
    if (!fs.existsSync(agentsPath)) {
      return { rows: [], errors: [`AGENTS.md missing at ${agentsPath}`] };
    }
    text = fs.readFileSync(agentsPath, 'utf8');
  }
  const { foundTable, rows } = parseAgentsMap(text);
  if (!foundTable) {
    return { rows: [], errors: ['AGENTS.md has no enforcement map table (expected | Rule | Mistake class | Enforced by |)'] };
  }
  if (rows.length === 0) {
    return { rows: [], errors: ['AGENTS.md enforcement map table has no rows'] };
  }
  const registered = collectRegisteredScripts(repoRoot);
  const errors = [];
  for (const row of rows) {
    const label = row.rule.replace(/`/g, '').slice(0, 60);
    const prefix = `AGENTS.md:${row.line} row "${label}"`;
    if (!row.enforcedBy.trim()) {
      errors.push(`${prefix}: Enforced by column is empty`);
      continue;
    }
    const enforcedPaths = extractRepoPaths(row.enforcedBy, true);
    if (enforcedPaths.length === 0) {
      errors.push(`${prefix}: Enforced by has no backticked repo path (prose-only enforcement)`);
      continue;
    }
    const rowPaths = new Set([
      ...extractRepoPaths(row.rule, false),
      ...extractRepoPaths(row.mistakeClass, false),
      ...enforcedPaths,
    ]);
    for (const refPath of rowPaths) {
      if (!pathExistsInRepo(repoRoot, refPath)) {
        errors.push(`${prefix}: backticked path "${refPath}" does not exist on disk`);
      }
      const clean = refPath.replace(/\/+$/, '');
      if (isTestScriptPath(clean) && !registered.has(clean)) {
        errors.push(`${prefix}: cited test "${clean}" is not registered in scripts/offline-tests.d/, package.json scripts, or .github/workflows/evidence-secrets.yml`);
      }
    }
    const hasRegisteredEnforcement = enforcedPaths.some((refPath) => registered.has(refPath.replace(/\/+$/, '')));
    if (!hasRegisteredEnforcement) {
      errors.push(`${prefix}: Enforced by cites no registered test or CI check script`);
    }
  }
  return { rows, errors };
}

function main() {
  const rootFlagIndex = process.argv.indexOf('--root');
  const repoRoot = rootFlagIndex >= 0 && process.argv[rootFlagIndex + 1]
    ? path.resolve(process.argv[rootFlagIndex + 1])
    : path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  const { rows, errors } = checkAgentsMap(repoRoot);
  if (errors.length > 0) {
    for (const err of errors) {
      process.stderr.write(`${err}\n`);
    }
    process.stderr.write(`agents map check failed (${errors.length} error(s))\n`);
    process.exit(1);
  }
  process.stdout.write(`agents map check passed (${rows.length} rows verified)\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
