import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { audit } from '../src/audit.mjs';

const demo = name => JSON.parse(readFileSync(new URL('../examples/' + name + '.json', import.meta.url), 'utf8'));
const check = run => audit(demo('plan'), run);
const sample = () => demo('complete');
const entry = run => run.suites[0].specs[0].tests[0];
const cli = (...args) => spawnSync(process.execPath, ['bin/runroster.mjs', ...args], { encoding: 'utf8' });

test('all planned tests ran', () => {
  assert.equal(check(sample()).ok, true);
  assert.equal(check(sample()).counts.passed, 3);
});
test('missing and skipped tests both fail the gate', () => {
  const report = check(demo('partial'));
  assert.equal(report.ok, false);
  assert.deepEqual(report.issues.map(x => x.kind), ['skipped', 'missing']);
});
test('different projects do not match', () => {
  const run = sample();
  entry(run).projectName = 'firefox';
  assert.equal(check(run).counts.missing, 1);
  assert.equal(check(run).counts.unplanned, 1);
});
test('normalizes Windows file paths, preserves nested suite identity', () => {
  const plan = demo('plan');
  const run = sample();
  for (const [doc, file] of [[plan, 'e2e/settings.spec.ts'], [run, '.\\e2e\\settings.spec.ts']]) {
    const root = doc.suites[0];
    root.specs[0].file = file;
    root.suites = [{ title: 'account', specs: root.specs.splice(0, 1) }];
  }
  assert.equal(audit(plan, run).ok, true);
  run.suites[0].suites[0].title = 'billing';
  assert.equal(audit(plan, run).counts.missing, 1);
});
test('fails on no attempts or interruption', () => {
  const run = sample();
  entry(run).results = [];
  run.suites[0].specs[1].tests[0].results[0].status = 'interrupted';
  assert.equal(check(run).counts.incomplete, 2);
});
test('distinguishes flaky and unexpected results', () => {
  const run = sample();
  entry(run).status = 'flaky';
  entry(run).results.unshift({ status: 'failed' });
  const failed = run.suites[0].specs[1].tests[0];
  failed.status = 'unexpected';
  failed.results[0].status = 'timedOut';
  assert.deepEqual(check(run).issues.map(x => x.kind), ['flaky', 'failing']);
});
test('refuses runner errors, without exposing their content', () => {
  const run = sample();
  run.errors.push({ message: 'sensitive payload' });
  assert.equal(check(run).ok, false);
  assert.equal(check(run).runnerErrors, 1);
  assert.doesNotMatch(JSON.stringify(check(run)), /sensitive payload/);
  assert.throws(() => audit(run, sample()), /plan contains runner errors/);
});
test('rejects empty plan, malformed report and duplicate identity', () => {
  assert.throws(() => audit({ suites: [], errors: [] }, sample()), /zero tests/);
  assert.throws(() => check({ suites: [] }), /JSON report/);
  const run = sample();
  run.suites[0].specs.push(run.suites[0].specs[0]);
  assert.throws(() => check(run), /duplicate test identity/);
});
test('rejects an executed report reused as the plan', () => {
  const filtered = demo('partial');
  filtered.suites[0].specs.pop(); // keep only the passed test
  assert.throws(() => audit(filtered, filtered), /plan contains execution attempts/);
  const plan = demo('plan');
  entry(plan).results = [{ status: 'passed' }];
  assert.throws(() => audit(plan, sample()), /plan contains execution attempts/);
  const result = cli('examples/complete.json', 'examples/complete.json');
  assert.equal(result.status, 2);
  assert.match(result.stderr, /plan contains execution attempts/);
});
test('CLI exit 0 complete, 1 incomplete, 2 invalid', () => {
  const plan = 'examples/plan.json';
  assert.equal(cli(plan, 'examples/complete.json').status, 0);
  const missing = cli('--json', plan, 'examples/partial.json');
  assert.equal(missing.status, 1);
  assert.equal(JSON.parse(missing.stdout).counts.missing, 1);
  assert.equal(cli(plan, 'examples/nonexistent.json').status, 2);
});

test('analytics includes clean planned tests and all issue outcomes without changing the core output', async () => {
  const { auditWithTests } = await import('../src/audit.mjs');
  const run = demo('partial');
  const detailed = auditWithTests(demo('plan'), run);
  const { tests, ...rest } = detailed;
  assert.deepEqual(rest, check(run));
  assert.deepEqual(tests.map(t => t.kind).sort(), ['missing', 'passed', 'skipped']);
  assert.ok(tests.every(t => Array.isArray(t.titlePath)));
  assert.equal('tests' in check(run), false);
});
