export const ANY_TEST_DIFF = Symbol('ANY_TEST_DIFF');

const POLICY_KEYS = new Set([
  'testOnlyFlags',
  'requiredValues',
  'requiredFlags',
  'requiredWorkers',
  'flagLabels',
  'workerLabels',
  'requireProdWorkersHealthy',
  'testLabel',
  'prodLabel',
]);

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function formatVal(value) {
  if (value === undefined) return 'missing';
  if (typeof value === 'string') return JSON.stringify(value);
  return String(value);
}

function labelFor(key, labels) {
  const custom = labels && typeof labels[key] === 'string' && labels[key].trim();
  return custom ? `${custom} (${key})` : key;
}

function normalizePolicy(allowedTestDiffs) {
  const empty = {
    testOnlyFlags: {},
    requiredValues: {},
    requiredFlags: [],
    requiredWorkers: [],
    flagLabels: {},
    workerLabels: {},
    requireProdWorkersHealthy: true,
    testLabel: 'Test Preview',
    prodLabel: 'Production',
  };
  if (allowedTestDiffs == null) return empty;

  if (Array.isArray(allowedTestDiffs) || allowedTestDiffs instanceof Set) {
    const testOnlyFlags = {};
    for (const key of allowedTestDiffs) {
      if (typeof key === 'string' && key.trim()) {
        testOnlyFlags[key.trim()] = ANY_TEST_DIFF;
      }
    }
    return { ...empty, testOnlyFlags };
  }

  if (!isPlainObject(allowedTestDiffs)) return empty;

  const keys = Object.keys(allowedTestDiffs);
  const isStructured = keys.some((key) => POLICY_KEYS.has(key));
  if (!isStructured) {
    return { ...empty, testOnlyFlags: { ...allowedTestDiffs } };
  }

  return {
    testOnlyFlags: isPlainObject(allowedTestDiffs.testOnlyFlags) ? { ...allowedTestDiffs.testOnlyFlags } : {},
    requiredValues: isPlainObject(allowedTestDiffs.requiredValues) ? { ...allowedTestDiffs.requiredValues } : {},
    requiredFlags: Array.isArray(allowedTestDiffs.requiredFlags)
      ? allowedTestDiffs.requiredFlags.filter((k) => typeof k === 'string' && k.trim())
      : [],
    requiredWorkers: Array.isArray(allowedTestDiffs.requiredWorkers)
      ? allowedTestDiffs.requiredWorkers.filter((k) => typeof k === 'string' && k.trim())
      : [],
    flagLabels: isPlainObject(allowedTestDiffs.flagLabels) ? allowedTestDiffs.flagLabels : {},
    workerLabels: isPlainObject(allowedTestDiffs.workerLabels) ? allowedTestDiffs.workerLabels : {},
    requireProdWorkersHealthy: allowedTestDiffs.requireProdWorkersHealthy !== false,
    testLabel: typeof allowedTestDiffs.testLabel === 'string' && allowedTestDiffs.testLabel.trim()
      ? allowedTestDiffs.testLabel.trim()
      : empty.testLabel,
    prodLabel: typeof allowedTestDiffs.prodLabel === 'string' && allowedTestDiffs.prodLabel.trim()
      ? allowedTestDiffs.prodLabel.trim()
      : empty.prodLabel,
  };
}

export function formatParityReport(result, {
  testLabel = 'Test Preview',
  prodLabel = 'Production',
} = {}) {
  const mismatches = Array.isArray(result?.mismatches) ? result.mismatches : [];
  if (result?.ok && mismatches.length === 0) {
    const flagCount = Array.isArray(result.checkedFlags) ? result.checkedFlags.length : 0;
    const workerCount = Array.isArray(result.checkedWorkers) ? result.checkedWorkers.length : 0;
    const workerPart = workerCount > 0 ? `, ${workerCount} worker${workerCount === 1 ? '' : 's'} healthy` : '';
    return `Parity check passed: ${testLabel} matches ${prodLabel} (${flagCount} flag${flagCount === 1 ? '' : 's'}${workerPart}).`;
  }
  const lines = [
    `Parity check failed — refusing to start realistic run (${mismatches.length} mismatch${mismatches.length === 1 ? '' : 'es'}):`,
  ];
  for (const item of mismatches) {
    lines.push(`- ${item.message}`);
  }
  return lines.join('\n');
}

export function compareEnvParity(testVersion, prodVersion, allowedTestDiffs = {}) {
  const policy = normalizePolicy(allowedTestDiffs);
  const { testLabel, prodLabel } = policy;
  const mismatches = [];

  const testFlags = isPlainObject(testVersion?.parityFlags) ? testVersion.parityFlags : null;
  const prodFlags = isPlainObject(prodVersion?.parityFlags) ? prodVersion.parityFlags : null;

  if (!testFlags) {
    mismatches.push({
      kind: 'missing_payload',
      env: 'test',
      key: 'parityFlags',
      testValue: testVersion?.parityFlags,
      prodValue: prodFlags ? 'present' : undefined,
      message: `${testLabel} /api/version did not return a parityFlags map.`,
    });
  }
  if (!prodFlags) {
    mismatches.push({
      kind: 'missing_payload',
      env: 'production',
      key: 'parityFlags',
      testValue: testFlags ? 'present' : undefined,
      prodValue: prodVersion?.parityFlags,
      message: `${prodLabel} /api/version did not return a parityFlags map.`,
    });
  }

  if (mismatches.length > 0) {
    const out = { ok: false, mismatches, checkedFlags: [], checkedWorkers: [] };
    return { ...out, summary: formatParityReport(out, { testLabel, prodLabel }) };
  }

  const flagKeys = [...new Set([
    ...Object.keys(testFlags),
    ...Object.keys(prodFlags),
    ...Object.keys(policy.testOnlyFlags),
    ...Object.keys(policy.requiredValues),
    ...policy.requiredFlags,
  ])].sort();

  for (const key of flagKeys) {
    const label = labelFor(key, policy.flagLabels);
    const hasTest = Object.hasOwn(testFlags, key) && testFlags[key] !== undefined;
    const hasProd = Object.hasOwn(prodFlags, key) && prodFlags[key] !== undefined;
    const testValue = testFlags[key];
    const prodValue = prodFlags[key];

    if (Object.hasOwn(policy.testOnlyFlags, key)) {
      const expectedValue = policy.testOnlyFlags[key];
      if (!hasTest) {
        mismatches.push({
          kind: 'test_safety_missing',
          env: 'test',
          key,
          testValue: undefined,
          prodValue,
          ...(expectedValue !== ANY_TEST_DIFF ? { expectedValue } : {}),
          message: expectedValue === ANY_TEST_DIFF
            ? `Test-only flag "${label}" is missing on ${testLabel}.`
            : `Test safety flag "${label}" is missing on ${testLabel} (must be ${formatVal(expectedValue)}).`,
        });
      } else if (expectedValue !== ANY_TEST_DIFF && !Object.is(testValue, expectedValue)) {
        mismatches.push({
          kind: 'test_safety',
          env: 'test',
          key,
          testValue,
          prodValue,
          expectedValue,
          message: `Test safety lock "${label}" is ${formatVal(testValue)} on ${testLabel} (must be ${formatVal(expectedValue)}).`,
        });
      }
      continue;
    }

    if (!hasTest || !hasProd) {
      const where = !hasTest && !hasProd
        ? `both ${testLabel} and ${prodLabel}`
        : !hasTest
          ? testLabel
          : prodLabel;
      mismatches.push({
        kind: 'flag_missing',
        key,
        testValue,
        prodValue,
        message: `Parity flag "${label}" is missing on ${where}.`,
      });
      continue;
    }

    const hasRequired = Object.hasOwn(policy.requiredValues, key);
    const requiredValue = policy.requiredValues[key];
    const equal = Object.is(testValue, prodValue);

    if (hasRequired) {
      const testBad = !Object.is(testValue, requiredValue);
      const prodBad = !Object.is(prodValue, requiredValue);
      if (testBad && prodBad) {
        mismatches.push({
          kind: 'required_value',
          key,
          testValue,
          prodValue,
          expectedValue: requiredValue,
          message: `"${label}" must be ${formatVal(requiredValue)} for realistic parity runs (${testLabel} is ${formatVal(testValue)}, ${prodLabel} is ${formatVal(prodValue)}).`,
        });
      } else if (testBad) {
        mismatches.push({
          kind: 'required_value',
          env: 'test',
          key,
          testValue,
          prodValue,
          expectedValue: requiredValue,
          message: `"${label}" is ${formatVal(testValue)} on ${testLabel}, but must be ${formatVal(requiredValue)} (${prodLabel} is ${formatVal(prodValue)}).`,
        });
      } else if (prodBad) {
        mismatches.push({
          kind: 'required_value',
          env: 'production',
          key,
          testValue,
          prodValue,
          expectedValue: requiredValue,
          message: `"${label}" is ${formatVal(prodValue)} on ${prodLabel}, but must be ${formatVal(requiredValue)} (${testLabel} is ${formatVal(testValue)}).`,
        });
      }
      continue;
    }

    if (!equal) {
      mismatches.push({
        kind: 'flag_mismatch',
        key,
        testValue,
        prodValue,
        message: `"${label}" does not match ${prodLabel}: ${testLabel} is ${formatVal(testValue)}, ${prodLabel} is ${formatVal(prodValue)}.`,
      });
    }
  }

  const testWorkers = isPlainObject(testVersion?.workers) ? testVersion.workers : null;
  const prodWorkers = isPlainObject(prodVersion?.workers) ? prodVersion.workers : null;
  const workerKeys = [...new Set([
    ...policy.requiredWorkers,
    ...(testWorkers ? Object.keys(testWorkers) : []),
    ...(prodWorkers ? Object.keys(prodWorkers) : []),
  ])].sort();

  if (workerKeys.length > 0 && !testWorkers) {
    mismatches.push({
      kind: 'workers_missing',
      env: 'test',
      key: 'workers',
      testValue: testVersion?.workers,
      prodValue: prodWorkers ? 'present' : undefined,
      message: `${testLabel} /api/version did not report a workers health map.`,
    });
  }
  if (workerKeys.length > 0 && policy.requireProdWorkersHealthy && !prodWorkers) {
    mismatches.push({
      kind: 'workers_missing',
      env: 'production',
      key: 'workers',
      testValue: testWorkers ? 'present' : undefined,
      prodValue: prodVersion?.workers,
      message: `${prodLabel} /api/version did not report a workers health map.`,
    });
  }

  for (const worker of workerKeys) {
    const label = labelFor(worker, policy.workerLabels);
    if (testWorkers && testWorkers[worker] !== true) {
      mismatches.push({
        kind: 'worker_unhealthy',
        env: 'test',
        key: worker,
        testValue: testWorkers[worker],
        prodValue: prodWorkers ? prodWorkers[worker] : undefined,
        expectedValue: true,
        message: `Worker "${label}" is not healthy on ${testLabel} (heartbeat missing or stale).`,
      });
    }
    if (policy.requireProdWorkersHealthy && prodWorkers && prodWorkers[worker] !== true) {
      mismatches.push({
        kind: 'worker_unhealthy',
        env: 'production',
        key: worker,
        testValue: testWorkers ? testWorkers[worker] : undefined,
        prodValue: prodWorkers[worker],
        expectedValue: true,
        message: `Worker "${label}" is not healthy on ${prodLabel} (heartbeat missing or stale).`,
      });
    }
  }

  const out = {
    ok: mismatches.length === 0,
    mismatches,
    checkedFlags: flagKeys,
    checkedWorkers: workerKeys,
  };
  return { ...out, summary: formatParityReport(out, { testLabel, prodLabel }) };
}
