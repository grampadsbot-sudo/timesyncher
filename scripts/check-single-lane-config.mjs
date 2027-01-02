#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadLaneOrderConfig } from '../src/vacation/lane-order-config.mjs';
import { lineNumber, norm, stripComments, vendoredFiles } from './lib/comment-tools.mjs';

const CODE_EXTS = new Set(['.mjs', '.js', '.cjs', '.ts', '.tsx', '.jsx', '.py']);
const SCAN_ROOTS = ['src', 'routes', 'api', 'scripts', 'lib', 'apps/vacation-client/src'];
const SKIP_DIRS = new Set(['node_modules', 'dist', 'public', 'evidence', 'artifacts', 'fixtures', 'test', 'tests']);
const GUARD_FILES = new Set([
  'scripts/check-single-lane-config.mjs',
  'scripts/check-hardcoded-content.mjs',
  'scripts/check-code-ratchet.mjs',
]);
const AMBIGUOUS_SOLO_TOKENS = new Set(['cursor']);
const MODEL_SLUG_RE = /^[a-z0-9._-]+\/[a-z0-9._-]+$/i;
const DEFAULT_CONTEXT_RE = /\b(?:lane|family|backend|provider|arms?|tier_?model|search_?backend|reply_?backend|customer_?lane)\b/i;

export function buildLaneConfigVocab(cfg = loadLaneOrderConfig()) {
  const laneTokens = new Set();
  const replyTokens = new Set();
  const searchTokens = new Set();

  const addAll = (target, list) => {
    for (const item of Array.isArray(list) ? list : []) {
      if (typeof item === 'string' && item.trim()) target.add(item.trim().toLowerCase());
    }
  };

  addAll(laneTokens, cfg.families?.known);
  addAll(laneTokens, cfg.families?.e2e);
  for (const [k, v] of Object.entries(cfg.families?.aliases || {})) {
    if (k.trim()) laneTokens.add(k.trim().toLowerCase());
    if (typeof v === 'string' && v.trim()) laneTokens.add(v.trim().toLowerCase());
  }
  for (const [k, list] of Object.entries(cfg.families?.exclude_aliases || {})) {
    if (k.trim()) laneTokens.add(k.trim().toLowerCase());
    addAll(laneTokens, list);
  }
  addAll(laneTokens, cfg.restrictions?.out_of_rotation?.models);
  addAll(laneTokens, cfg.restrictions?.out_of_rotation?.slots);
  addAll(laneTokens, cfg.app_settings?.customer_lane_order);
  for (const key of Object.keys(cfg.app_settings?.idle_capacity_lanes || {})) {
    if (key.trim()) laneTokens.add(key.trim().toLowerCase());
  }
  for (const role of Object.values(cfg.roles || {})) {
    if (!role || typeof role !== 'object') continue;
    for (const list of Object.values(role.rankings || {})) addAll(laneTokens, list);
    addAll(laneTokens, role.eligible_slots);
    addAll(laneTokens, role.eligible_suite_slots);
    addAll(laneTokens, role.eligible_customer_slots);
    for (const proj of Object.values(role.projects || {})) addAll(laneTokens, proj?.admit);
  }

  addAll(replyTokens, cfg.app_settings?.reply_backends);
  addAll(replyTokens, cfg.app_settings?.ab_reply_backends);
  if (typeof cfg.app_settings?.default_reply_backend === 'string' && cfg.app_settings.default_reply_backend.trim()) {
    replyTokens.add(cfg.app_settings.default_reply_backend.trim().toLowerCase());
  }

  addAll(searchTokens, cfg.app_settings?.search_backends?.valid);
  if (typeof cfg.app_settings?.search_backends?.default === 'string' && cfg.app_settings.search_backends.default.trim()) {
    searchTokens.add(cfg.app_settings.search_backends.default.trim().toLowerCase());
  }

  return { laneTokens, replyTokens, searchTokens };
}

function groupHits(values, vocab) {
  const groups = [
    ['lane/family', vocab.laneTokens],
    ['reply-backend', vocab.replyTokens],
    ['search-backend', vocab.searchTokens],
  ];
  for (const [label, set] of groups) {
    const matched = new Set();
    for (const raw of values) {
      const token = String(raw || '').trim().toLowerCase();
      if (set.has(token)) matched.add(token);
    }
    const nonAmbiguous = [...matched].filter((token) => !AMBIGUOUS_SOLO_TOKENS.has(token));
    if (matched.size >= 2 && nonAmbiguous.length >= 1) {
      return { label, tokens: [...matched].sort() };
    }
  }
  return null;
}

function anySingleToken(raw, vocab) {
  const token = String(raw || '').trim().toLowerCase();
  if (!token || AMBIGUOUS_SOLO_TOKENS.has(token)) return '';
  if (vocab.laneTokens.has(token) || vocab.replyTokens.has(token) || vocab.searchTokens.has(token)) return token;
  return '';
}

function extractQuotedStrings(snippet) {
  const out = [];
  const re = /(['"])([^'"\\\n]{1,64})\1/g;
  let match = re.exec(snippet);
  while (match) {
    out.push(match[2]);
    match = re.exec(snippet);
  }
  return out;
}

function isStringOnlySequence(inner) {
  const parts = inner.split(',').map((item) => item.trim()).filter(Boolean);
  if (parts.length < 2) return false;
  return parts.every((part) => /^(['"])[^'"\\\n]{1,64}\1$/.test(part));
}

function addFinding(findings, seen, rule, file, text, index, detail) {
  const line = lineNumber(text, index);
  const key = `${rule}\0${file}\0${line}\0${detail}`;
  if (seen.has(key)) return;
  seen.add(key);
  findings.push({ rule, file: norm(file), line, detail });
}

function scanContainers(file, text, vocab, findings, seen) {
  const patterns = [
    /\[([^\[\]\n]{3,400})\]/g,
    /\(([^()\n]{3,400})\)/g,
    /\{([^{}\n:;]{3,400})\}/g,
  ];
  for (const seqRe of patterns) {
    let match = seqRe.exec(text);
    while (match) {
      const inner = match[1] || '';
      if (isStringOnlySequence(inner)) {
        const hit = groupHits(extractQuotedStrings(inner), vocab);
        if (hit) {
          addFinding(findings, seen, 'HARDCODED-LANE-LIST', file, text, match.index, `${hit.label}: [${hit.tokens.join(', ')}]`);
        }
      }
      match = seqRe.exec(text);
    }
  }
}

function scanMaps(file, text, vocab, findings, seen) {
  const objRe = /\{([^{}]{3,1200})\}/g;
  let match = objRe.exec(text);
  while (match) {
    const body = match[1];
    if (body.includes(';')) {
      match = objRe.exec(text);
      continue;
    }
    const entries = [];
    const entryRe = /(?:(['"])([^'"\\\n]{1,64})\1|\b([A-Za-z0-9_]+)\b)\s*:\s*(?:(['"])([^'"\\\n]{1,120})\4|(\d+(?:\.\d+)?))/g;
    let entry = entryRe.exec(body);
    while (entry) {
      entries.push({
        key: (entry[2] ?? entry[3] ?? '').trim(),
        strVal: entry[5] ?? null,
        numVal: entry[6] ?? null,
      });
      entry = entryRe.exec(body);
    }
    if (entries.length >= 2) {
      const keyHit = groupHits(entries.map((item) => item.key), vocab);
      const valHit = groupHits(entries.map((item) => item.strVal).filter(Boolean), vocab);
      if (keyHit) {
        addFinding(findings, seen, 'HARDCODED-ALIAS-OR-LANE-MAP', file, text, match.index, `${keyHit.label} map keys: {${keyHit.tokens.join(', ')}}`);
      } else if (valHit) {
        addFinding(findings, seen, 'HARDCODED-ALIAS-OR-LANE-MAP', file, text, match.index, `${valHit.label} map values: {${valHit.tokens.join(', ')}}`);
      }
      const tierModels = entries.filter((item) => /^[1-5]$/.test(item.key) && item.strVal && MODEL_SLUG_RE.test(item.strVal));
      if (tierModels.length >= 2) {
        addFinding(findings, seen, 'HARDCODED-ALIAS-OR-LANE-MAP', file, text, match.index, `tier model map (${tierModels.length} tiers)`);
      }
    }
    match = objRe.exec(text);
  }
}

function scanChainedChecks(file, text, vocab, findings, seen) {
  const statements = text.split(/(?<=[;\n])/);
  let offset = 0;
  for (const stmt of statements) {
    if (/(?:\|\||&&|\bor\b|\band\b)/.test(stmt)) {
      const eqRe = /(?:===?|!==?)\s*(['"])([^'"\\\n]{1,64})\1/g;
      const compared = [];
      let match = eqRe.exec(stmt);
      while (match) {
        compared.push(match[2]);
        match = eqRe.exec(stmt);
      }
      const hit = groupHits(compared, vocab);
      if (hit) {
        addFinding(findings, seen, 'HARDCODED-CHAINED-LANE-CHECK', file, text, offset, `${hit.label} chained check: ${hit.tokens.join(', ')}`);
      }
    }
    offset += stmt.length;
  }

  const switchRe = /\bswitch\s*\([^)]*\)\s*\{([^{}]{1,2000})\}/g;
  let sw = switchRe.exec(text);
  while (sw) {
    const cases = [];
    const caseRe = /\bcase\s+(['"])([^'"\\\n]{1,64})\1\s*:/g;
    let cm = caseRe.exec(sw[1]);
    while (cm) {
      cases.push(cm[2]);
      cm = caseRe.exec(sw[1]);
    }
    const hit = groupHits(cases, vocab);
    if (hit) {
      addFinding(findings, seen, 'HARDCODED-CHAINED-LANE-CHECK', file, text, sw.index, `${hit.label} switch cases: ${hit.tokens.join(', ')}`);
    }
    sw = switchRe.exec(text);
  }
}

function scanTernaries(file, text, vocab, findings, seen) {
  const jsTernary = /\?\s*(['"])([^'"\\\n]{1,64})\1\s*:\s*(['"])([^'"\\\n]{1,64})\3/g;
  let match = jsTernary.exec(text);
  while (match) {
    const hit = groupHits([match[2], match[4]], vocab);
    if (hit) {
      addFinding(findings, seen, 'HARDCODED-LANE-TERNARY', file, text, match.index, `${hit.label} ternary: ${hit.tokens.join(' / ')}`);
    }
    match = jsTernary.exec(text);
  }
  const pyTernary = /(['"])([^'"\\\n]{1,64})\1\s+if\s+[^:\n]{1,120}\s+else\s+(['"])([^'"\\\n]{1,64})\3/g;
  match = pyTernary.exec(text);
  while (match) {
    const hit = groupHits([match[2], match[4]], vocab);
    if (hit) {
      addFinding(findings, seen, 'HARDCODED-LANE-TERNARY', file, text, match.index, `${hit.label} ternary: ${hit.tokens.join(' / ')}`);
    }
    match = pyTernary.exec(text);
  }
}

function scanDefaults(file, text, vocab, findings, seen) {
  const fallbackRe = /([A-Za-z0-9_$.[\]()?]{2,80})\s*(?:\|\||\?\?)\s*(['"])([^'"\\\n]{1,64})\2/g;
  let match = fallbackRe.exec(text);
  while (match) {
    if (DEFAULT_CONTEXT_RE.test(match[1])) {
      const token = anySingleToken(match[3], vocab);
      if (token) {
        addFinding(findings, seen, 'HARDCODED-LANE-DEFAULT', file, text, match.index, `fallback default '${token}' for ${match[1].trim()}`);
      }
    }
    match = fallbackRe.exec(text);
  }

  const constDefaultRe = /\b(?:const|let|var)\s+([A-Za-z0-9_]*DEFAULT[A-Za-z0-9_]*)\s*=\s*(['"])([^'"\\\n]{1,64})\2/gi;
  match = constDefaultRe.exec(text);
  while (match) {
    if (DEFAULT_CONTEXT_RE.test(match[1])) {
      const token = anySingleToken(match[3], vocab);
      if (token) {
        addFinding(findings, seen, 'HARDCODED-LANE-DEFAULT', file, text, match.index, `default constant ${match[1]} = '${token}'`);
      }
    }
    match = constDefaultRe.exec(text);
  }
}

export function scanSingleLaneConfigText(file, rawText, vocab = buildLaneConfigVocab()) {
  const ext = path.extname(file);
  const cleaned = stripComments(String(rawText || ''), { ext, file });
  const findings = [];
  const seen = new Set();
  scanContainers(file, cleaned, vocab, findings, seen);
  scanMaps(file, cleaned, vocab, findings, seen);
  scanChainedChecks(file, cleaned, vocab, findings, seen);
  scanTernaries(file, cleaned, vocab, findings, seen);
  scanDefaults(file, cleaned, vocab, findings, seen);
  return findings;
}

function isTestFile(rel) {
  const base = path.posix.basename(rel);
  if (/^(?:test[_-]|smoke_)/i.test(base)) return true;
  if (/\.(?:test|spec)\.[^.]+$/i.test(base)) return true;
  return rel.split('/').some((part) => SKIP_DIRS.has(part));
}

function walkNonTestSourceFiles(rootDir) {
  const vendored = vendoredFiles(rootDir);
  const files = [];
  const visit = (abs, relPrefix) => {
    for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
      if (SKIP_DIRS.has(ent.name)) continue;
      const rel = norm(relPrefix ? `${relPrefix}/${ent.name}` : ent.name);
      const nextAbs = path.join(abs, ent.name);
      if (ent.isDirectory()) {
        visit(nextAbs, rel);
      } else if (ent.isFile() && CODE_EXTS.has(path.extname(ent.name))) {
        if (GUARD_FILES.has(rel) || isTestFile(rel) || vendored.has(rel)) continue;
        files.push(rel);
      }
    }
  };
  for (const root of SCAN_ROOTS) {
    const abs = path.join(rootDir, root);
    if (fs.existsSync(abs)) visit(abs, root);
  }
  return files.sort();
}

export function scanRepoSingleLaneConfig(rootDir, options = {}) {
  const cfg = loadLaneOrderConfig(options);
  const vocab = buildLaneConfigVocab(cfg);
  const files = walkNonTestSourceFiles(rootDir);
  const findings = [];
  for (const rel of files) {
    const text = fs.readFileSync(path.join(rootDir, rel), 'utf8');
    findings.push(...scanSingleLaneConfigText(rel, text, vocab));
  }
  return { filesScanned: files.length, findings };
}

function main() {
  const rootFlag = process.argv.indexOf('--root');
  const rootDir = rootFlag >= 0 && process.argv[rootFlag + 1]
    ? path.resolve(process.argv[rootFlag + 1])
    : path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  const { filesScanned, findings } = scanRepoSingleLaneConfig(rootDir);
  if (findings.length > 0) {
    for (const f of findings) {
      process.stderr.write(`FAIL\t${f.rule}\t${f.file}:${f.line}\t${f.detail}\n`);
    }
    process.stderr.write(`single-lane-config check failed (${findings.length} violation(s) across ${filesScanned} files)\n`);
    process.exit(1);
  }
  process.stdout.write(`single-lane-config check passed (${filesScanned} files scanned, 0 violations)\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
