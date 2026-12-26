import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { vendoredFiles } from './lib/comment-tools.mjs';

export const BASELINE_REL = 'scripts/import-boundaries-allowlist.json';
export const BASELINE_NOTE = 'existing; ratchet only shrinks';
export const RULE_IDS = [
  'BROWSER-NO-SERVER-IMPORT',
  'NO-QUARANTINED-KEEPSAKE-STYLE2',
  'SERVER-NO-CLIENT-IMPORT',
];

const CODE_EXT = new Set(['.mjs', '.js', '.cjs', '.ts', '.tsx', '.jsx', '.mts', '.cts']);
const SCAN_ROOTS = ['apps', 'public', 'api', 'routes', 'src', 'lib', 'db', 'scripts'];
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'evidence', 'artifacts', '.artifacts', 'sct-runs', 'fixtures', 'coverage']);
const GUARD_FILES = new Set(['scripts/check-import-boundaries.mjs', 'scripts/test_check_import_boundaries.mjs']);
const BROWSER_ROOTS = ['apps/vacation-client/src/', 'public/'];
const SERVER_ROOTS = ['api/', 'routes/', 'src/'];
const FORBIDDEN_BROWSER_ROOTS = ['api/', 'routes/', 'lib/', 'db/', 'scripts/'];
const QUARANTINED_FILE = 'src/vacation/keepsake-style2.mjs';
const QUARANTINED_STEM = 'src/vacation/keepsake-style2';
const QUARANTINED_SYMBOL = 'renderStyle2Html';
const CLIENT_ROOT = 'apps/vacation-client/src/';
const NODE_BUILTINS = new Set(builtinModules.flatMap((name) => (name.startsWith('node:') ? [name, name.slice(5)] : [name, `node:${name}`])));
const REGEX_PREV_PUNCT = new Set(['(', '[', '{', ',', ';', ':', '?', '!', '=', '&', '|', '^', '~', '+', '-', '*', '%', '=>']);
const REGEX_PREV_KEYWORDS = new Set(['return', 'throw', 'case', 'in', 'of', 'typeof', 'void', 'delete', 'await', 'yield', 'new', 'else', 'do']);

function norm(file) {
  return String(file || '').split(path.sep).join('/');
}

function lineNumber(text, index) {
  let line = 1;
  const stop = Math.min(index, text.length);
  for (let i = 0; i < stop; i += 1) if (text[i] === '\n') line += 1;
  return line;
}

function canPrecedeRegex(prev) {
  if (!prev) return true;
  if (prev.type === 'punct') return REGEX_PREV_PUNCT.has(prev.value);
  return prev.type === 'ident' && REGEX_PREV_KEYWORDS.has(prev.value);
}

function readString(text, start, quote) {
  let value = '';
  let i = start + 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\') {
      if (i + 1 < text.length) value += text[i + 1];
      i += 2;
      continue;
    }
    if (ch === quote || ch === '\n') return { value, next: i + 1 };
    value += ch;
    i += 1;
  }
  return { value, next: text.length };
}

function tryReadRegex(text, start) {
  let i = start + 1;
  let inClass = false;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\n' || ch === '\r') return -1;
    if (ch === '\\') { i += 2; continue; }
    if (ch === '[') { inClass = true; i += 1; continue; }
    if (ch === ']') { inClass = false; i += 1; continue; }
    if (ch === '/' && !inClass) {
      i += 1;
      while (i < text.length && /[A-Za-z]/.test(text[i])) i += 1;
      return i;
    }
    i += 1;
  }
  return -1;
}

function tokenize(text) {
  const tokens = [];
  const tplBraces = [];
  let i = 0;
  const readTemplateChunk = (start, isHead) => {
    let value = '';
    let pos = start;
    while (pos < text.length) {
      const ch = text[pos];
      if (ch === '\\') {
        if (pos + 1 < text.length) value += text[pos + 1];
        pos += 2;
        continue;
      }
      if (ch === '`') {
        if (isHead) tokens.push({ type: 'string', value, index: start - 1 });
        return pos + 1;
      }
      if (ch === '$' && text[pos + 1] === '{') {
        if (isHead) tokens.push({ type: 'template_head', value, index: start - 1 });
        tplBraces.push(1);
        return pos + 2;
      }
      value += ch;
      pos += 1;
    }
    return text.length;
  };
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (/\s/.test(ch)) { i += 1; continue; }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < text.length && text[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const { value, next: end } = readString(text, i, ch);
      tokens.push({ type: 'string', value, index: i });
      i = end;
      continue;
    }
    if (ch === '`') { i = readTemplateChunk(i + 1, true); continue; }
    if (ch === '{' && tplBraces.length > 0) {
      tplBraces[tplBraces.length - 1] += 1;
      tokens.push({ type: 'punct', value: '{', index: i });
      i += 1;
      continue;
    }
    if (ch === '}' && tplBraces.length > 0) {
      tplBraces[tplBraces.length - 1] -= 1;
      if (tplBraces[tplBraces.length - 1] === 0) {
        tplBraces.pop();
        i = readTemplateChunk(i + 1, false);
        continue;
      }
      tokens.push({ type: 'punct', value: '}', index: i });
      i += 1;
      continue;
    }
    if (ch === '/' && canPrecedeRegex(tokens[tokens.length - 1])) {
      const end = tryReadRegex(text, i);
      if (end > 0) {
        tokens.push({ type: 'regex', value: text.slice(i, end), index: i });
        i = end;
        continue;
      }
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let end = i + 1;
      while (end < text.length && /[\w$]/.test(text[end])) end += 1;
      tokens.push({ type: 'ident', value: text.slice(i, end), index: i });
      i = end;
      continue;
    }
    if (ch === '=' && next === '>') {
      tokens.push({ type: 'punct', value: '=>', index: i });
      i += 2;
      continue;
    }
    tokens.push({ type: 'punct', value: ch, index: i });
    i += 1;
  }
  return tokens;
}

export function parseImports(text) {
  const tokens = tokenize(String(text || ''));
  const specifiers = [];
  const symbolRefs = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if ((tok.type === 'ident' || tok.type === 'string') && tok.value === QUARANTINED_SYMBOL) {
      symbolRefs.push({ symbol: QUARANTINED_SYMBOL, index: tok.index });
    }
    const prev = i > 0 ? tokens[i - 1] : null;
    if (prev && prev.type === 'punct' && prev.value === '.') continue;
    if (tok.type === 'ident' && tok.value === 'import') {
      const next = tokens[i + 1];
      if (!next) continue;
      if (next.type === 'string') {
        specifiers.push({ spec: next.value, index: tok.index, kind: 'import' });
        continue;
      }
      if (next.type === 'punct' && next.value === '(') {
        const arg = tokens[i + 2];
        if (arg && (arg.type === 'string' || arg.type === 'template_head')) {
          specifiers.push({ spec: arg.value, index: tok.index, kind: 'dynamic-import' });
        }
        continue;
      }
      if (next.type === 'punct' && next.value === '.') continue;
      let depth = 0;
      for (let j = i + 1; j < tokens.length; j += 1) {
        const cur = tokens[j];
        if (cur.type === 'punct' && cur.value === '{') { depth += 1; continue; }
        if (cur.type === 'punct' && cur.value === '}') { depth -= 1; if (depth < 0) break; continue; }
        if (depth > 0) continue;
        if (cur.type === 'ident' && cur.value === 'from' && tokens[j + 1]?.type === 'string') {
          specifiers.push({ spec: tokens[j + 1].value, index: tok.index, kind: 'import' });
          break;
        }
        if ((cur.type === 'punct' && (cur.value === '*' || cur.value === ',')) || cur.type === 'ident') continue;
        break;
      }
      continue;
    }
    if (tok.type === 'ident' && tok.value === 'export') {
      let j = i + 1;
      if (tokens[j]?.type === 'ident' && tokens[j].value === 'type') j += 1;
      const head = tokens[j];
      if (!head || head.type !== 'punct') continue;
      if (head.value === '*') {
        j += 1;
        if (tokens[j]?.type === 'ident' && tokens[j].value === 'as') j += 2;
        if (tokens[j]?.type === 'ident' && tokens[j].value === 'from' && tokens[j + 1]?.type === 'string') {
          specifiers.push({ spec: tokens[j + 1].value, index: tok.index, kind: 'export-from' });
        }
        continue;
      }
      if (head.value === '{') {
        let depth = 1;
        j += 1;
        while (j < tokens.length && depth > 0) {
          if (tokens[j].type === 'punct' && tokens[j].value === '{') depth += 1;
          else if (tokens[j].type === 'punct' && tokens[j].value === '}') depth -= 1;
          j += 1;
        }
        if (tokens[j]?.type === 'ident' && tokens[j].value === 'from' && tokens[j + 1]?.type === 'string') {
          specifiers.push({ spec: tokens[j + 1].value, index: tok.index, kind: 'export-from' });
        }
      }
    }
  }
  return { specifiers, symbolRefs };
}

function isTestFile(rel) {
  const parts = rel.split('/');
  if (parts.some((part) => part === 'test' || part === 'tests' || part === '__tests__')) return true;
  const base = parts[parts.length - 1] || '';
  return /^test[_-]/.test(base) || /\.(?:test|spec|unit)\.[^.]+$/.test(base);
}

function resolveTarget(fromFile, spec) {
  const clean = String(spec || '').split(/[?#]/)[0];
  if (!clean) return { kind: 'empty', resolved: '' };
  if (clean.startsWith('node:') || NODE_BUILTINS.has(clean)) {
    return { kind: 'node', resolved: clean.startsWith('node:') ? clean : `node:${clean}` };
  }
  if (clean.startsWith('.')) {
    return { kind: 'repo', resolved: path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), clean)) };
  }
  if (clean.startsWith('/')) return { kind: 'repo', resolved: path.posix.normalize(clean.slice(1)) };
  return { kind: 'bare', resolved: clean };
}

function matchesPrefix(resolved, prefix) {
  const stem = prefix.endsWith('/') ? prefix.slice(0, -1) : prefix;
  return resolved === stem || resolved.startsWith(prefix);
}

function addFinding(findings, seen, finding) {
  const key = `${finding.rule}\0${finding.file}\0${finding.symbol}`;
  if (seen.has(key)) return;
  seen.add(key);
  findings.push(finding);
}

export function scanText(file, text, { vendored = new Set() } = {}) {
  const rel = norm(file);
  if (GUARD_FILES.has(rel)) return [];
  const value = String(text || '');
  const { specifiers, symbolRefs } = parseImports(value);
  const findings = [];
  const seen = new Set();
  const browser = BROWSER_ROOTS.some((prefix) => rel.startsWith(prefix));
  const server = SERVER_ROOTS.some((prefix) => rel.startsWith(prefix));
  const checkQuarantine = !isTestFile(rel) && rel !== QUARANTINED_FILE;

  for (const item of specifiers) {
    const target = resolveTarget(rel, item.spec);
    const pinnedPair = vendored.has(rel) && vendored.has(target.resolved);
    if (browser && !pinnedPair) {
      if (target.kind === 'node') {
        addFinding(findings, seen, {
          rule: 'BROWSER-NO-SERVER-IMPORT',
          file: rel,
          line: lineNumber(value, item.index),
          symbol: target.resolved,
          remediation: `Browser file "${rel}" imports Node built-in "${item.spec}". Remove the Node built-in import from browser code, use browser Web APIs, or expose the server operation behind a routes/ HTTP endpoint and fetch it from apps/vacation-client/src/api/.`,
        });
      } else if (FORBIDDEN_BROWSER_ROOTS.some((root) => matchesPrefix(target.resolved, root))) {
        addFinding(findings, seen, {
          rule: 'BROWSER-NO-SERVER-IMPORT',
          file: rel,
          line: lineNumber(value, item.index),
          symbol: target.resolved,
          remediation: `Browser file "${rel}" imports forbidden server/tooling module "${item.spec}" (${target.resolved}). Move browser-safe pure logic into a pure shared module under src/vacation/ or apps/vacation-client/src/lib/ with zero server/DB/Node imports, or call a server route over HTTP.`,
        });
      }
    }
    if (checkQuarantine && (target.resolved === QUARANTINED_FILE || target.resolved === QUARANTINED_STEM)) {
      addFinding(findings, seen, {
        rule: 'NO-QUARANTINED-KEEPSAKE-STYLE2',
        file: rel,
        line: lineNumber(value, item.index),
        symbol: QUARANTINED_FILE,
        remediation: `Non-test file "${rel}" imports quarantined "${QUARANTINED_FILE}" (AGENTS.md forbids using the quarantined non-export renderer). Patch the live product renderer in src/vacation/trek-style2-bundle.mjs or route via src/vacation/keepsake-style2-handler.mjs instead.`,
      });
    }
    if (server && matchesPrefix(target.resolved, CLIENT_ROOT)) {
      addFinding(findings, seen, {
        rule: 'SERVER-NO-CLIENT-IMPORT',
        file: rel,
        line: lineNumber(value, item.index),
        symbol: target.resolved,
        remediation: `Server module "${rel}" imports browser client module "${item.spec}" (${target.resolved}). Extract the shared pure logic from apps/vacation-client/src/ into a shared module under src/vacation/ and import it from src/vacation/ in both server and client code.`,
      });
    }
  }

  if (checkQuarantine) {
    for (const ref of symbolRefs) {
      addFinding(findings, seen, {
        rule: 'NO-QUARANTINED-KEEPSAKE-STYLE2',
        file: rel,
        line: lineNumber(value, ref.index),
        symbol: QUARANTINED_SYMBOL,
        remediation: `Non-test file "${rel}" references quarantined "${QUARANTINED_SYMBOL}" from ${QUARANTINED_FILE} (AGENTS.md forbids using the quarantined non-export renderer). Patch the live product renderer in src/vacation/trek-style2-bundle.mjs or route via src/vacation/keepsake-style2-handler.mjs instead.`,
      });
    }
  }
  return findings;
}

function walkFiles(cwd) {
  const files = [];
  const visit = (abs, rel) => {
    if (!fs.existsSync(abs)) return;
    if (fs.statSync(abs).isFile()) {
      if (!rel.startsWith('public/assets/') && CODE_EXT.has(path.extname(rel))) files.push(norm(rel));
      return;
    }
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (nextRel.startsWith('public/assets/')) continue;
      visit(path.join(abs, entry.name), nextRel);
    }
  };
  for (const root of SCAN_ROOTS) visit(path.join(cwd, root), root);
  for (const entry of fs.readdirSync(cwd, { withFileTypes: true })) {
    if (entry.isFile() && CODE_EXT.has(path.extname(entry.name))) files.push(norm(entry.name));
  }
  return files.sort();
}

export function scanRoots(cwd = process.cwd()) {
  const findings = [];
  const vendored = vendoredFiles(cwd);
  for (const file of walkFiles(cwd)) {
    findings.push(...scanText(file, fs.readFileSync(path.join(cwd, file), 'utf8'), { vendored }));
  }
  findings.sort((a, b) => a.rule.localeCompare(b.rule) || a.file.localeCompare(b.file) || a.symbol.localeCompare(b.symbol) || a.line - b.line);
  return findings;
}

function loadBaselineFile(file) {
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(parsed)) throw new Error('import boundaries baseline must be an array');
  for (const entry of parsed) {
    for (const key of ['rule', 'file', 'symbol', 'note']) {
      if (!entry || typeof entry[key] !== 'string' || !entry[key]) throw new Error(`import boundaries baseline entry missing ${key}`);
    }
    if (!RULE_IDS.includes(entry.rule)) throw new Error(`unknown import boundaries baseline rule ${entry.rule}`);
  }
  return parsed;
}

function readBaseBaseline(cwd = process.cwd(), baseRef = process.env.BASE || process.env.GITHUB_BASE_REF || '') {
  const ref = String(baseRef || '');
  if (!ref) return { status: 'skip' };
  const shown = spawnSync('git', ['show', `origin/${ref}:${BASELINE_REL}`], { cwd, encoding: 'utf8' });
  if (shown.status !== 0) {
    const err = shown.stderr || '';
    if (/does not exist|exists on disk, but not in/i.test(err)) return { status: 'missing' };
    return { status: 'error', error: err.trim() || 'base import boundaries baseline unavailable' };
  }
  const parsed = JSON.parse(shown.stdout);
  if (!Array.isArray(parsed)) return { status: 'error', error: 'base import boundaries baseline is not an array' };
  return { status: 'ok', entries: parsed };
}

export function classify(findings, baseline) {
  const keys = new Set((baseline || []).map((entry) => `${entry.rule}\0${entry.file}\0${entry.symbol}`));
  const report = [];
  const fail = [];
  for (const finding of findings) {
    if (keys.has(`${finding.rule}\0${finding.file}\0${finding.symbol}`)) report.push(finding);
    else fail.push(finding);
  }
  return { report, fail };
}

export function evaluate(cwd = process.cwd(), { baseRef = process.env.BASE || process.env.GITHUB_BASE_REF || '' } = {}) {
  const baselinePath = path.join(cwd, BASELINE_REL);
  const baseline = fs.existsSync(baselinePath) ? loadBaselineFile(baselinePath) : [];
  const { report, fail } = classify(scanRoots(cwd), baseline);
  const base = readBaseBaseline(cwd, baseRef);
  if (base.status === 'error') {
    fail.push({
      rule: 'BASELINE-GROWTH',
      file: BASELINE_REL,
      line: 1,
      symbol: base.error,
      remediation: `Could not verify ${BASELINE_REL} against origin base ref (${base.error}). Fetch origin base ref before running import boundary check.`,
    });
  } else if (base.status === 'ok') {
    const known = new Set(base.entries.map((entry) => `${entry.rule}\0${entry.file}\0${entry.symbol}`));
    for (const entry of baseline) {
      if (!known.has(`${entry.rule}\0${entry.file}\0${entry.symbol}`)) {
        fail.push({
          rule: 'BASELINE-GROWTH',
          file: BASELINE_REL,
          line: 1,
          symbol: `${entry.file}|${entry.rule}|${entry.symbol}`,
          remediation: `Do not add new entries to ${BASELINE_REL} (ratchet only shrinks). Remove "${entry.file}" (${entry.rule}: ${entry.symbol}) from ${BASELINE_REL} and fix the import boundary violation instead.`,
        });
      }
    }
  }
  return { report, fail, baselineCount: baseline.length, base };
}

function prune(cwd) {
  const baselinePath = path.join(cwd, BASELINE_REL);
  if (!fs.existsSync(baselinePath)) return;
  const baseline = loadBaselineFile(baselinePath);
  const live = new Set(scanRoots(cwd).map((finding) => `${finding.rule}\0${finding.file}\0${finding.symbol}`));
  const kept = [];
  for (const entry of baseline) {
    if (live.has(`${entry.rule}\0${entry.file}\0${entry.symbol}`)) kept.push(entry);
    else process.stdout.write(`STALE\t${entry.rule}\t${entry.file}\t${entry.symbol}\n`);
  }
  kept.sort((a, b) => a.file.localeCompare(b.file) || a.rule.localeCompare(b.rule) || a.symbol.localeCompare(b.symbol));
  fs.writeFileSync(baselinePath, `${JSON.stringify(kept, null, 2)}\n`);
}

function main() {
  if (process.argv.includes('--prune')) {
    prune(process.cwd());
    return;
  }
  const { report, fail } = evaluate(process.cwd());
  for (const finding of report) {
    process.stdout.write(`REPORT\t${finding.rule}\t${finding.file}:${finding.line}\t${finding.symbol}\n`);
  }
  for (const finding of fail) {
    process.stderr.write(`FAIL\t${finding.rule}\t${finding.file}:${finding.line}\t${finding.symbol}\n  REMEDIATION: ${finding.remediation}\n`);
  }
  const summary = `import boundaries check ${fail.length ? 'failed' : 'passed'} (${report.length} report, ${fail.length} fail)\n`;
  (fail.length ? process.stderr : process.stdout).write(summary);
  if (fail.length) process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
