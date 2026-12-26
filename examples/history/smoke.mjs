import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const base = fileURLToPath(new URL('../../', import.meta.url));
const stream = 'smoke-' + randomUUID();
const temp = mkdtempSync(join(tmpdir(), 'runroster-history-'));
const run = (args, expected = 0, env = process.env) => {
  const result = spawnSync(process.execPath, ['examples/history/history.mjs', ...args], {
    cwd: base, env, encoding: 'utf8', timeout: 30000
  });
  assert.equal(result.status, expected, result.stderr || result.error?.message);
  return result;
};
const record = (id, file, expected, scope = stream) =>
  JSON.parse(run(['record', scope, id, 'examples/plan.json', file], expected).stdout);
const summary = scope => JSON.parse(run(['summary', scope]).stdout);

try {
  // Use a dedicated disposable test database, never a production connection.
  assert.ok(process.env.RUNROSTER_DATABASE_URL, 'Set the disposable test database URL');
  run(['init']);
  run(['init']); // Repeated initialization is safe.
  record('clean', 'examples/complete.json', 0);
  record('partial-1', 'examples/partial.json', 1);
  record('partial-1', 'examples/partial.json', 1); // Upsert is idempotent.
  const partial = JSON.parse(readFileSync(join(base, 'examples/partial.json'), 'utf8'));
  partial.errors.push({ message: 'FAKE_SECRET_MUST_NOT_BE_STORED' });
  const fixture = join(temp, 'with-runner-error.json');
  writeFileSync(fixture, JSON.stringify(partial));
  const recorded = record('partial-2', fixture, 1);
  assert.equal(recorded.runnerErrors, 1);
  assert.doesNotMatch(JSON.stringify(recorded), /FAKE_SECRET/);
  record('other', 'examples/partial.json', 1, stream + '-other');
  run(['record', stream, 'invalid', 'examples/complete.json', 'examples/complete.json'], 2);
  const report = summary(stream);
  assert.equal(report.runs, 3);
  assert.equal(report.cleanRuns, 1);
  assert.equal(report.runnerErrorRuns, 1);
  assert.deepEqual(report.recurringIssues.map(issue => [issue.kind, issue.occurrences]),
    [['missing', 2], ['skipped', 2]]);
  assert.equal(summary(stream + '-other').runs, 1);
  assert.deepEqual(summary(stream + '-other').recurringIssues, []);
  assert.equal(summary(stream + '-empty').runs, 0);
  assert.doesNotMatch(JSON.stringify(report), /FAKE_SECRET/);
  const insecure = run(['summary', stream], 2, {
    ...process.env, RUNROSTER_DATABASE_URL: 'postgresql://user:FAKE_PASSWORD@example.invalid/db?sslmode=disable'
  });
  assert.match(insecure.stderr, /sslmode=verify-full/);
  assert.doesNotMatch(insecure.stderr, /FAKE_PASSWORD/);
  const missing = run(['summary', stream], 2, { ...process.env, RUNROSTER_DATABASE_URL: '' });
  assert.match(missing.stderr, /RUNROSTER_DATABASE_URL is required/);
  console.log('PostgreSQL history smoke passed: clean, repeated missing/skipped, runner errors, idempotency, isolation, invalid reports and TLS validation.');
} finally {
  rmSync(temp, { recursive: true, force: true });
}
