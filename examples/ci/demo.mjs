import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const playwright = require.resolve('@playwright/test/cli');
const cwd = fileURLToPath(new URL('.', import.meta.url));
const cli = fileURLToPath(new URL('../../bin/runroster.mjs', import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'runroster-demo-'));
const paths = Object.fromEntries(['plan', 'complete', 'partial'].map(k => [k, join(temp, k + '.json')]));
function run(args, env = {}) {
  const result = spawnSync(process.execPath, args, {
    cwd, env: { ...process.env, ...env }, encoding: 'utf8', timeout: 90_000
  });
  if (result.error) throw result.error;
  return result;
}
function report(name, ...args) {
  const result = run([playwright, 'test', '--reporter=json', ...args], { PLAYWRIGHT_JSON_OUTPUT_FILE: paths[name] });
  assert.equal(result.status, 0, result.stdout + result.stderr);
}
function audit(name, exitCode) {
  const result = run([cli, '--json', paths.plan, paths[name]]);
  assert.equal(result.status, exitCode, result.stdout + result.stderr);
  return JSON.parse(result.stdout);
}
try {
  report('plan', '--list');
  report('complete');
  assert.equal(audit('complete', 0).counts.passed, 4);
  console.log('Complete run: Playwright passed; RunRoster passed (4/4).');
  report('partial', '--project=desktop');
  const partial = audit('partial', 1);
  assert.equal(partial.counts.passed, 2);
  assert.equal(partial.counts.missing, 2);
  assert.deepEqual(partial.issues.map(({ kind, project }) => [kind, project]), [['missing', 'mobile'], ['missing', 'mobile']]);
  console.log('Filtered run: Playwright passed; RunRoster rejected it (2 missing mobile tests).');
  const reused = run([cli, paths.partial, paths.partial]);
  assert.equal(reused.status, 2, reused.stdout + reused.stderr);
  assert.match(reused.stderr, /plan contains execution attempts/);
  console.log('An executed filtered report cannot be accidentally reused as its own plan.');
} finally {
  rmSync(temp, { recursive: true, force: true });
}
