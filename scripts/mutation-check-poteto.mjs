import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const DEFAULT_MIN_KILL_RATE = 80;
export const DEFAULT_TEST_REL = 'scripts/test_poteto_bug_regressions.mjs';

const REPO_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const TEST_REPLY_COPY = 'initial and deferred chat replies store vacation copy and preserve the source link';
const TEST_FIRST_INTAKE = 'first intake ships the model reply without a scripted collaborator pitch';
const TEST_WEEKEND_DATES = 'a weekend vacation answers the dates and length goal';
const TEST_REVIEW_SCALE = 'review cards omit stars when the quoted scale conflicts with the saved rating scale';

export const POTETO_MUTANTS = [
  {
    id: 'reply-ship-judged-boolean-flip',
    file: 'src/vacation/reply-ship.mjs',
    kind: 'boolean-flip',
    description: 'Flip judged quality boolean check on direct outbound reply',
    find: 'const judgedQuality = produced?.model?.quality?.judged === true',
    replace: 'const judgedQuality = produced?.model?.quality?.judged === false',
    testPattern: TEST_REPLY_COPY,
  },
  {
    id: 'reply-ship-judged-guard-negation',
    file: 'src/vacation/reply-ship.mjs',
    kind: 'conditional-negation',
    description: 'Negate unjudged quality early-return guard in persistVacationAppOutboundReply',
    find: '  if (!judgedQuality) {\n    return {\n      ...base,\n      ok: false,',
    replace: '  if (judgedQuality) {\n    return {\n      ...base,\n      ok: false,',
    testPattern: TEST_REPLY_COPY,
  },
  {
    id: 'reply-ship-direct-copy-negation',
    file: 'src/vacation/reply-ship.mjs',
    kind: 'conditional-negation',
    description: 'Negate vacation wording guard on direct outbound reply',
    find: 'if (!tripStateReady && produced?.reply) {',
    replace: 'if (tripStateReady && produced?.reply) {',
    testPattern: TEST_REPLY_COPY,
  },
  {
    id: 'reply-ship-rewrite-copy-negation',
    file: 'src/vacation/reply-ship.mjs',
    kind: 'conditional-negation',
    description: 'Negate vacation wording guard on deferred rewrite commit',
    find: '  if (!tripStateReady) {\n    finished = { ...finished, reply: sayVacationNotTrip(finished.reply) };',
    replace: '  if (tripStateReady) {\n    finished = { ...finished, reply: sayVacationNotTrip(finished.reply) };',
    testPattern: TEST_REPLY_COPY,
  },
  {
    id: 'reply-ship-intake-publish-guard-negation',
    file: 'src/vacation/reply-ship.mjs',
    kind: 'conditional-negation',
    description: 'Negate chat-only publishIntakeShare guard on first intake',
    find: 'if (itinerary.length) await publishIntakeShare(db, tripId);',
    replace: 'if (!itinerary.length) await publishIntakeShare(db, tripId);',
    testPattern: TEST_FIRST_INTAKE,
  },
  {
    id: 'copy-preserve-url-omit-guard',
    file: 'src/vacation/customer-visible-copy.mjs',
    kind: 'return-early-omit-guard',
    description: 'Omit URL early-return guard in sayVacationNotTrip',
    find: 'if (url) return url;',
    replace: 'if (false) return url;',
    testPattern: TEST_REPLY_COPY,
  },
  {
    id: 'copy-plural-boolean-flip',
    file: 'src/vacation/customer-visible-copy.mjs',
    kind: 'boolean-flip',
    description: 'Flip plural branch in sayVacationNotTrip',
    find: "const base = plural ? 'vacations' : 'vacation';",
    replace: "const base = !plural ? 'vacations' : 'vacation';",
    testPattern: TEST_REPLY_COPY,
  },
  {
    id: 'conversation-dates-goal-negation',
    file: 'src/vacation/vk-conversation-manager.mjs',
    kind: 'conditional-negation',
    description: 'Negate hasDates completion check for dates_and_length goal',
    find: "if (goalId === 'dates_and_length') return signals.hasDates ? 'done'",
    replace: "if (goalId === 'dates_and_length') return !signals.hasDates ? 'done'",
    testPattern: TEST_WEEKEND_DATES,
  },
  {
    id: 'conversation-dates-goal-comparison-flip',
    file: 'src/vacation/vk-conversation-manager.mjs',
    kind: 'comparison-boundary-flip',
    description: 'Flip dates_and_length goal equality check',
    find: "if (goalId === 'dates_and_length') return signals.hasDates",
    replace: "if (goalId !== 'dates_and_length') return signals.hasDates",
    testPattern: TEST_WEEKEND_DATES,
  },
  {
    id: 'conversation-date-mention-return-early',
    file: 'src/vacation/vk-conversation-manager-eval.mjs',
    kind: 'return-early-omit-guard',
    description: 'Return false instead of true when DATE_OR_LENGTH_RE matches',
    find: 'if (DATE_OR_LENGTH_RE.test(s)) return true;',
    replace: 'if (DATE_OR_LENGTH_RE.test(s)) return false;',
    testPattern: TEST_WEEKEND_DATES,
  },
  {
    id: 'conversation-weekend-vacation-omit-guard',
    file: 'src/vacation/vk-conversation-manager-eval.mjs',
    kind: 'return-early-omit-guard',
    description: 'Omit weekend vacation phrase from DATE_OR_LENGTH_RE',
    find: 'weekend\\s+(?:trip|vacation|getaway)',
    replace: 'weekend\\s+(?:trip|getaway)',
    testPattern: TEST_WEEKEND_DATES,
  },
  {
    id: 'conversation-has-dates-boolean-flip',
    file: 'src/vacation/vk-conversation-manager-eval.mjs',
    kind: 'boolean-flip',
    description: 'Flip dateMention boolean in hasDates',
    find: 'const hasDates = Boolean(startDate || endDate || dateMention);',
    replace: 'const hasDates = Boolean(startDate || endDate || !dateMention);',
    testPattern: TEST_WEEKEND_DATES,
  },
  {
    id: 'dossier-supports-reviews-guard-negation',
    file: 'src/vacation/thing-dossier-fields.mjs',
    kind: 'conditional-negation',
    description: 'Negate placeSupportsDossierReviews early-return guard',
    find: 'if (!placeSupportsDossierReviews({ category: record.category })) {',
    replace: 'if (placeSupportsDossierReviews({ category: record.category })) {',
    testPattern: TEST_REVIEW_SCALE,
  },
  {
    id: 'dossier-resolve-ratings-omit-guard',
    file: 'src/vacation/thing-dossier-fields.mjs',
    kind: 'return-early-omit-guard',
    description: 'Omit resolveDossierReviewRatings call in writeDossierReviews',
    find: 'dossier = resolveDossierReviewRatings(dossier);',
    replace: 'dossier = { ...dossier };',
    testPattern: TEST_REVIEW_SCALE,
  },
  {
    id: 'dossier-clear-review-persist-null-flip',
    file: 'src/vacation/thing-dossier-fields.mjs',
    kind: 'boolean-flip',
    description: 'Flip persistNull boolean when clearing unverified review fields',
    find: 'clearPublicReviewFields(record, { persistNull: true });',
    replace: 'clearPublicReviewFields(record, { persistNull: false });',
    testPattern: TEST_REVIEW_SCALE,
  },
  {
    id: 'dossier-missing-review-guard-negation',
    file: 'src/vacation/thing-dossier-fields.mjs',
    kind: 'conditional-negation',
    description: 'Negate missing review1 cleanup guard in writeDossierReviews',
    find: 'if (!record.review1 && placeSupportsDossierReviews({ category: record.category })) {',
    replace: 'if (record.review1 && placeSupportsDossierReviews({ category: record.category })) {',
    testPattern: TEST_REVIEW_SCALE,
  },
  {
    id: 'dossier-scale-conflict-comparison-flip',
    file: 'src/vacation/dossier-review-ratings.mjs',
    kind: 'comparison-boundary-flip',
    description: 'Flip quotedScaleMax inequality comparison in citedVenueRating',
    find: 'quotedScaleMax(evidence.quote) && quotedScaleMax(evidence.quote) !== scale',
    replace: 'quotedScaleMax(evidence.quote) && quotedScaleMax(evidence.quote) === scale',
    testPattern: TEST_REVIEW_SCALE,
  },
  {
    id: 'dossier-rating-count-boundary-flip',
    file: 'src/vacation/dossier-review-ratings.mjs',
    kind: 'comparison-boundary-flip',
    description: 'Flip review count <= 0 boundary check in citedVenueRating',
    find: 'if (!stars || !Number.isInteger(count) || count <= 0) return null;',
    replace: 'if (!stars || !Number.isInteger(count) || count >= 0) return null;',
    testPattern: TEST_REVIEW_SCALE,
  },
  {
    id: 'dossier-score-scale-boundary-flip',
    file: 'src/vacation/dossier-review-ratings.mjs',
    kind: 'comparison-boundary-flip',
    description: 'Flip score > scale upper bound in parseReviewStars',
    find: 'if (![5, 10].includes(scale) || score < 1 || score > scale) return null;',
    replace: 'if (![5, 10].includes(scale) || score < 1 || score <= scale) return null;',
    testPattern: TEST_REVIEW_SCALE,
  },
  {
    id: 'dossier-scale-conflict-omit-guard',
    file: 'src/vacation/dossier-review-ratings.mjs',
    kind: 'return-early-omit-guard',
    description: 'Omit quotedScaleMax conflict rejection guard in citedVenueRating',
    find: 'if (![5, 10].includes(scale) || quotedScaleMax(evidence.quote) && quotedScaleMax(evidence.quote) !== scale) return null;',
    replace: 'if (![5, 10].includes(scale)) return null;',
    testPattern: TEST_REVIEW_SCALE,
  },
];

function resolveNodeModules(repoRoot) {
  const direct = path.join(repoRoot, 'node_modules');
  if (existsSync(direct)) return realpathSync(direct);
  const gitCommon = spawnSync('git', ['rev-parse', '--git-common-dir'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  if (gitCommon.status === 0) {
    const commonDir = path.resolve(repoRoot, gitCommon.stdout.trim());
    const shared = path.join(path.dirname(commonDir), 'node_modules');
    if (existsSync(shared)) return realpathSync(shared);
  }
  return null;
}

function createIsolatedWorkspace(repoRoot, testFileAbs) {
  const workspace = mkdtempSync(path.join(tmpdir(), 'poteto-mutation-check-'));
  for (const dir of ['src', 'lib', 'config', 'dialog-runners', 'content', 'db']) {
    const srcDir = path.join(repoRoot, dir);
    if (existsSync(srcDir)) cpSync(srcDir, path.join(workspace, dir), { recursive: true });
  }
  const pkg = path.join(repoRoot, 'package.json');
  if (existsSync(pkg)) copyFileSync(pkg, path.join(workspace, 'package.json'));

  const scriptsDir = path.join(workspace, 'scripts');
  mkdirSync(scriptsDir, { recursive: true });
  for (const entry of readdirSync(path.join(repoRoot, 'scripts'), { withFileTypes: true })) {
    if (entry.isFile() && !entry.name.startsWith('test_')) {
      copyFileSync(path.join(repoRoot, 'scripts', entry.name), path.join(scriptsDir, entry.name));
    }
  }
  const scriptsLib = path.join(repoRoot, 'scripts', 'lib');
  if (existsSync(scriptsLib)) cpSync(scriptsLib, path.join(scriptsDir, 'lib'), { recursive: true });
  const fixturesDir = path.join(repoRoot, 'scripts', 'fixtures');
  if (existsSync(fixturesDir)) symlinkSync(realpathSync(fixturesDir), path.join(scriptsDir, 'fixtures'));

  const nodeModules = resolveNodeModules(repoRoot);
  if (nodeModules) symlinkSync(nodeModules, path.join(workspace, 'node_modules'));

  const tempTestPath = path.join(scriptsDir, 'test_poteto_bug_regressions.mjs');
  copyFileSync(testFileAbs, tempTestPath);
  return { workspace, tempTestPath };
}

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function applyDeterministicMutation(source, mutant) {
  const first = source.indexOf(mutant.find);
  if (first < 0) return { ok: false, reason: 'target snippet not found' };
  if (source.indexOf(mutant.find, first + 1) >= 0) return { ok: false, reason: 'target snippet matched multiple times' };
  const mutated = source.slice(0, first) + mutant.replace + source.slice(first + mutant.find.length);
  if (mutated === source) return { ok: false, reason: 'mutation produced unchanged source' };
  return { ok: true, mutated };
}

function runTargetedNodeTest(workspace, tempTestPath, pattern, timeoutMs) {
  const args = ['--test'];
  if (pattern) args.push(`--test-name-pattern=${pattern}`);
  args.push(tempTestPath);
  const res = spawnSync(process.execPath, args, {
    cwd: workspace,
    encoding: 'utf8',
    timeout: timeoutMs,
  });
  return {
    status: res.status,
    timedOut: Boolean(res.error && res.error.code === 'ETIMEDOUT'),
    error: res.error ? String(res.error.message || res.error) : '',
    output: `${res.stdout || ''}${res.stderr || ''}`.trim(),
  };
}

function buildRemediation({ killRate, minKillRate, survived, baselineFailed, baselineError }) {
  if (baselineFailed) {
    return `Remediation: fix the failing baseline regression test before relying on the mutation gate (${baselineError}).`;
  }
  if (!survived.length || killRate >= minKillRate) return '';
  const sample = survived.slice(0, 6).map((item) => `${item.id} (${item.file})`).join(', ');
  return `Remediation: mutation kill rate ${killRate.toFixed(1)}% is below the ${minKillRate}% gate. Strengthen assertions in the regression test so it fails when these behaviors are broken: ${sample}.`;
}

export function runMutationCheck({
  repoRoot = REPO_ROOT,
  testFile = path.join(REPO_ROOT, DEFAULT_TEST_REL),
  mutants = POTETO_MUTANTS,
  minKillRate = DEFAULT_MIN_KILL_RATE,
  timeoutMs = 20000,
} = {}) {
  const testFileAbs = path.resolve(repoRoot, testFile);
  if (!existsSync(testFileAbs)) {
    throw new Error(`test file not found: ${testFileAbs}`);
  }
  const { workspace, tempTestPath } = createIsolatedWorkspace(repoRoot, testFileAbs);
  const startedAt = performance.now();
  try {
    const patterns = [...new Set(mutants.map((item) => item.testPattern).filter(Boolean))];
    const baselinePattern = patterns.length ? `^(?:${patterns.map(escapeRegex).join('|')})$` : '';
    const baseline = runTargetedNodeTest(workspace, tempTestPath, baselinePattern, timeoutMs);
    if (baseline.status !== 0 || baseline.timedOut) {
      const baselineError = baseline.timedOut ? 'baseline test timed out' : `baseline test exited ${baseline.status}`;
      return {
        ok: false,
        baselineFailed: true,
        baselineError,
        minKillRate,
        total: mutants.length,
        killedCount: 0,
        survivedCount: mutants.length,
        killRate: 0,
        durationMs: Math.round(performance.now() - startedAt),
        results: [],
        survived: mutants.map((item) => ({ id: item.id, file: item.file, kind: item.kind, reason: baselineError })),
        remediation: buildRemediation({
          killRate: 0,
          minKillRate,
          survived: [],
          baselineFailed: true,
          baselineError,
        }),
      };
    }

    const originals = new Map();
    const results = [];
    for (const mutant of mutants) {
      const targetAbs = path.join(workspace, mutant.file);
      if (!existsSync(targetAbs)) {
        results.push({ ...mutant, status: 'survived', killed: false, reason: 'target file missing in workspace' });
        continue;
      }
      if (!originals.has(mutant.file)) originals.set(mutant.file, readFileSync(targetAbs, 'utf8'));
      const originalSource = originals.get(mutant.file);
      const applied = applyDeterministicMutation(originalSource, mutant);
      if (!applied.ok) {
        results.push({ ...mutant, status: 'survived', killed: false, reason: applied.reason });
        continue;
      }
      writeFileSync(targetAbs, applied.mutated, 'utf8');
      let outcome;
      try {
        const run = runTargetedNodeTest(workspace, tempTestPath, `^${escapeRegex(mutant.testPattern)}$`, timeoutMs);
        const killed = run.timedOut || run.status !== 0;
        outcome = {
          id: mutant.id,
          file: mutant.file,
          kind: mutant.kind,
          description: mutant.description,
          status: killed ? 'killed' : 'survived',
          killed,
          reason: run.timedOut ? 'timeout' : (killed ? `exit:${run.status}` : 'test passed with mutant'),
        };
      } finally {
        writeFileSync(targetAbs, originalSource, 'utf8');
      }
      results.push(outcome);
    }

    const total = results.length;
    const killedCount = results.filter((item) => item.killed).length;
    const survived = results.filter((item) => !item.killed);
    const killRate = total > 0 ? (killedCount / total) * 100 : 0;
    const ok = total > 0 && killRate >= minKillRate;
    const remediation = buildRemediation({
      killRate,
      minKillRate,
      survived,
      baselineFailed: false,
      baselineError: '',
    });

    return {
      ok,
      baselineFailed: false,
      baselineError: '',
      minKillRate,
      total,
      killedCount,
      survivedCount: survived.length,
      killRate,
      durationMs: Math.round(performance.now() - startedAt),
      results,
      survived,
      remediation,
    };
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}

function parseCliArgs(argv) {
  let testFile = path.join(REPO_ROOT, DEFAULT_TEST_REL);
  let minKillRate = DEFAULT_MIN_KILL_RATE;
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--test-file' && argv[i + 1]) {
      testFile = argv[i + 1];
      i += 1;
    } else if (arg === '--min-kill-rate' && argv[i + 1]) {
      minKillRate = Number(argv[i + 1]);
      i += 1;
    } else if (arg === '--json') {
      json = true;
    }
  }
  return { testFile, minKillRate, json };
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const report = runMutationCheck({
    repoRoot: REPO_ROOT,
    testFile: opts.testFile,
    minKillRate: opts.minKillRate,
  });
  if (opts.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    for (const row of report.results) {
      process.stdout.write(`${row.status.toUpperCase()}\t${row.id}\t${row.kind}\t${row.file}\t${row.reason}\n`);
    }
    const line = `poteto mutation check ${report.ok ? 'passed' : 'failed'}: ${report.killedCount}/${report.total} killed (${report.killRate.toFixed(1)}%, min ${report.minKillRate}%, ${report.durationMs}ms)\n`;
    (report.ok ? process.stdout : process.stderr).write(line);
    if (report.remediation) process.stderr.write(`${report.remediation}\n`);
  }
  if (!report.ok) process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
