import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describeDatabaseError, formatDatabaseError, neonHttpHost, normalizeDatabaseUrl, sanitizeDatabaseHost } from '../../src/vacation/db-fetch.mjs';
import { scrub } from './vk_ship_round_core.mjs';

export const HARNESS_ERROR_TAIL_LINES = 40;

const ERROR_LINE_RE = /(?:^(?:(?:Type|Reference|Range|Syntax|NeonDb)?Error|refused:|harness-error)\b|Error connecting to database|fetch failed|\b(?:code|host|cause)=|\b(?:ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ECONNRESET|UND_ERR_[A-Z_]+|CERT_[A-Z_]+|ERR_TLS_[A-Z_]+)\b)/i;
const STRUCTURED_DETAIL_RE = /\b(?:code|host|cause)=/i;

function cardErrorLines(card, secrets = []) {
  const out = [];
  for (const check of card?.checks || []) {
    if (check?.id === 'harness-error' && check?.detail) out.push(scrub(String(check.detail), secrets).trim());
  }
  if (card?.cleanup?.error) out.push(scrub(String(card.cleanup.error), secrets).trim());
  return out.filter(Boolean);
}

function cleanLines(text, secrets = []) {
  const scrubbed = scrub(String(text || ''), secrets);
  const raw = scrubbed.replace(/\r\n/g, '\n').split('\n');
  let start = 0;
  let end = raw.length;
  while (start < end && !raw[start].trim()) start += 1;
  while (end > start && !raw[end - 1].trim()) end -= 1;
  return raw.slice(start, end);
}

export function harnessErrorTail(output, { card = null, secrets = [], maxLines = HARNESS_ERROR_TAIL_LINES } = {}) {
  const limit = Math.max(1, Number(maxLines) || HARNESS_ERROR_TAIL_LINES);
  const lines = cleanLines(output, secrets);
  const joined = lines.join('\n');
  for (const extra of cardErrorLines(card, secrets)) {
    if (extra && !joined.includes(extra)) lines.push(extra);
  }
  return lines.slice(-limit).join('\n');
}

export function firstHarnessErrorLine(output, { card = null, secrets = [] } = {}) {
  const outputLines = cleanLines(output, secrets).map((line) => line.trim()).filter(Boolean);
  const cardLines = cardErrorLines(card, secrets);
  const all = [...outputLines, ...cardLines];
  const structured = all.find((line) => STRUCTURED_DETAIL_RE.test(line));
  if (structured) return structured.replace(/^Error:\s*/, '').slice(0, 320);
  const matched = all.find((line) => ERROR_LINE_RE.test(line));
  if (matched) return matched.replace(/^Error:\s*/, '').slice(0, 320);
  const fallback = cardLines[0] || outputLines[0] || 'harness-error';
  return fallback.replace(/^Error:\s*/, '').slice(0, 320);
}

export function recordHarnessErrorDetails(round, {
  card = null,
  output = '',
  runDir = '',
  secrets = [],
  maxLines = HARNESS_ERROR_TAIL_LINES,
} = {}) {
  if (!round?.dryRun || round.dryRun.verdict !== 'FAIL' || round.dryRun.reason !== 'harness-error') return null;
  const tail = harnessErrorTail(output, { card, secrets, maxLines });
  const reasonDetail = firstHarnessErrorLine(output, { card, secrets });
  round.dryRun.reason_detail = reasonDetail;
  round.dryRun.error_tail = tail;
  let findingsPath = '';
  if (runDir) {
    fs.mkdirSync(runDir, { recursive: true });
    findingsPath = path.join(runDir, 'findings.md');
    const runId = scrub(round.dryRun.id || path.basename(runDir), secrets);
    const section = [
      `## Harness error (${runId})`,
      `- verdict: FAIL`,
      `- reason: harness-error`,
      `- reason_detail: ${reasonDetail}`,
      '',
      `### Harness output tail (last ${maxLines} lines, scrubbed)`,
      '',
      '```text',
      tail || reasonDetail,
      '```',
      '',
    ].join('\n');
    const existing = fs.existsSync(findingsPath) ? fs.readFileSync(findingsPath, 'utf8') : '';
    const prefix = existing
      ? `${existing.endsWith('\n') ? '' : '\n'}\n`
      : `# Harness run findings (${runId})\n\n`;
    fs.writeFileSync(findingsPath, `${existing}${prefix}${section}`);
  }
  return { reason_detail: reasonDetail, error_tail: tail, findingsPath };
}

async function defaultDatabasePreflightQuery(databaseUrl, repo) {
  const candidate = repo ? path.join(repo, 'src', 'vacation', 'db.mjs') : '';
  const modUrl = candidate && fs.existsSync(candidate)
    ? pathToFileURL(candidate).href
    : new URL('../../src/vacation/db.mjs', import.meta.url).href;
  const mod = await import(modUrl);
  const db = mod.sql({ DATABASE_URL: databaseUrl, NEON_DATABASE_URL: databaseUrl });
  await db`select 1 as ok`;
}

export async function preflightStagingDatabase({
  databaseUrl = '',
  repo = '',
  secrets = [],
  queryImpl,
} = {}) {
  const cleanedUrl = normalizeDatabaseUrl(databaseUrl);
  const allSecrets = [...secrets, cleanedUrl].filter((value) => String(value || '').length > 6);
  const host = neonHttpHost(cleanedUrl) || sanitizeDatabaseHost(cleanedUrl);
  if (!cleanedUrl) {
    return { ok: false, host: '', code: '', cause: 'DATABASE_URL missing', reason: 'blocked: env (staging db unreachable: DATABASE_URL missing)', detail: 'DATABASE_URL missing' };
  }
  try {
    if (typeof queryImpl === 'function') await queryImpl(cleanedUrl);
    else await defaultDatabasePreflightQuery(cleanedUrl, repo);
    return { ok: true, host, code: '', cause: '', reason: '', detail: '' };
  } catch (error) {
    const info = describeDatabaseError(error, { databaseUrl: cleanedUrl, secrets: allSecrets });
    const detail = scrub(formatDatabaseError(error, { databaseUrl: cleanedUrl, secrets: allSecrets }), allSecrets).slice(0, 320);
    const summary = scrub(info.summary || detail || 'fetch failed', allSecrets).slice(0, 200);
    return {
      ok: false,
      host: info.host || host,
      code: info.code,
      cause: info.cause,
      reason: `blocked: env (staging db unreachable: ${summary})`,
      detail,
    };
  }
}
