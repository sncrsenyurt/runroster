const outcomes = new Set(['expected', 'unexpected', 'flaky', 'skipped']);
const statuses = new Set(['passed', 'failed', 'timedOut', 'skipped', 'interrupted']);

function readReport(report, label, depth = 0) {
  function invalid(reason) { throw new Error(label + ': ' + reason); }
  if (!report || !Array.isArray(report.suites) || !Array.isArray(report.errors)) {
    invalid('expected a Playwright JSON report with suites and errors arrays');
  }
  const tests = new Map();
  function walk(suite, groups, level) {
    if (level > 100) invalid('suite nesting exceeds 100 levels');
    if (!suite || typeof suite.title !== 'string') invalid('invalid suite title');
    for (const field of ['specs', 'suites']) {
      if (field in suite && !Array.isArray(suite[field])) invalid('invalid ' + field + ' array');
    }
    const path = level === 0 ? groups : [...groups, suite.title];
    for (const spec of suite.specs ?? []) {
      if (!spec || typeof spec.file !== 'string' || !spec.file || typeof spec.title !== 'string' ||
          !Array.isArray(spec.tests) || !spec.tests.length) invalid('invalid test specification');
      for (const entry of spec.tests) {
        if (!entry || typeof entry.projectName !== 'string' || !outcomes.has(entry.status) ||
            !Array.isArray(entry.results) || !entry.results.every(r => r && statuses.has(r.status))) {
          invalid('unrecognized test outcome or attempt');
        }
        const file = spec.file.replaceAll('\\', '/').replace(/^\.\//, '');
        const titlePath = [...path, spec.title];
        const project = entry.projectName;
        const id = JSON.stringify([project, file, titlePath]);
        if (tests.has(id)) invalid('duplicate test identity; use unique titles and disable repeatEach');
        tests.set(id, { project, file, titlePath, outcome: entry.status, attempts: entry.results.map(r => r.status) });
      }
    }
    for (const child of suite.suites ?? []) walk(child, path, level + 1);
  }
  for (const suite of report.suites) walk(suite, [], depth);
  return { tests, errors: report.errors.length };
}

function evaluate(plan, run, includeTests) {
  const expected = readReport(plan, 'plan');
  const actual = readReport(run, 'run');
  if (expected.errors) throw new Error('plan contains runner errors; regenerate it');
  if (!expected.tests.size) throw new Error('plan contains zero tests; refusing to pass an empty roster');
  for (const test of expected.tests.values()) {
    if (test.attempts.length) {
      throw new Error('plan contains execution attempts; regenerate it using playwright test --list --reporter=json');
    }
  }
  const issues = [];
  const tests = [];
  const counts = { passed: 0, skipped: 0, incomplete: 0, failing: 0, flaky: 0, missing: 0, unplanned: 0 };
  function classify(kind, { project, file, titlePath }) {
    counts[kind]++;
    if (kind !== 'passed') issues.push({ kind, project, file, titlePath });
    if (includeTests) tests.push({ kind, project, file, titlePath });
  }
  for (const [id, planned] of expected.tests) {
    const test = actual.tests.get(id);
    if (!test) classify('missing', planned);
    else if (test.outcome === 'skipped' || (test.attempts.length && test.attempts.every(s => s === 'skipped'))) classify('skipped', test);
    else if (!test.attempts.length || ['interrupted', 'skipped'].includes(test.attempts.at(-1))) classify('incomplete', test);
    else if (test.outcome === 'unexpected') classify('failing', test);
    else if (test.outcome === 'flaky') classify('flaky', test);
    else classify('passed', test);
  }
  for (const [id, test] of actual.tests) {
    if (!expected.tests.has(id)) classify('unplanned', test);
  }
  return {
    ok: !actual.errors && !issues.length,
    planned: expected.tests.size,
    reported: actual.tests.size,
    runnerErrors: actual.errors,
    counts,
    issues,
    ...(includeTests ? { tests } : {})
  };
}

export function audit(plan, run) {
  return evaluate(plan, run, false);
}

export function auditWithTests(plan, run) {
  return evaluate(plan, run, true);
}
