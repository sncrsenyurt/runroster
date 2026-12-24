import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const playwright = createRequire(import.meta.url).resolve('@playwright/test/cli');
const cli = fileURLToPath(new URL('../../bin/runroster.mjs', import.meta.url));
const cwd = fileURLToPath(new URL('.', import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'runroster-outcomes-'));

function node(args, expectedStatus, env = {}) {
  const result = spawnSync(process.execPath, args, {
    cwd, env: { ...process.env, ...env }, encoding: 'utf8', timeout: 90_000
  });
  if (result.error) throw result.error;
  assert.equal(result.status, expectedStatus, result.stdout + result.stderr);
  return result.stdout;
}

function report(name, scenario, status, ...args) {
  const output = join(temp, name + '.json');
  node([playwright, 'test', '--config=outcomes.config.cjs', '--reporter=json', ...args], status, {
    RUNROSTER_DEMO_OUTCOME: scenario,
    PLAYWRIGHT_JSON_OUTPUT_FILE: output
  });
  return output;
}

try {
  const plan = report('plan', 'clean', 0, '--list');
  const check = (path, status) => JSON.parse(node([cli, '--json', plan, path], status));
  const clean = check(report('clean', 'clean', 0), 0);
  assert.equal(clean.counts.passed, 3);
  console.log('Expected-failure test counts as an expected outcome; all 3 planned tests clean.');

  const unstable = check(report('unstable', 'unstable', 0), 1);
  assert.equal(unstable.counts.passed, 1);
  assert.deepEqual(unstable.issues.map(i => [i.kind, i.titlePath.at(-1)]), [
    ['flaky', 'retry-sensitive check'], ['skipped', 'optional path is actually exercised']
  ]);
  console.log('Playwright exited 0; RunRoster rejected one flaky and one skipped test.');

  const unexpected = check(report('unexpected', 'unexpected-pass', 1), 1);
  assert.deepEqual(unexpected.issues.map(i => [i.kind, i.titlePath.at(-1)]), [
    ['failing', 'known failure behaves as expected']
  ]);
  console.log('An unexpectedly passing expected-failure test is rejected too.');
} finally {
  rmSync(temp, { recursive: true, force: true });
}
