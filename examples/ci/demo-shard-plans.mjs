import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const playwright = createRequire(import.meta.url).resolve('@playwright/test/cli');
const runroster = fileURLToPath(new URL('../../bin/runroster.mjs', import.meta.url));
const cwd = fileURLToPath(new URL('.', import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'runroster-shard-plans-'));
const shards = ['1/2', '2/2'];

function node(args, expectedStatus, env) {
  const result = spawnSync(process.execPath, args, {
    cwd, encoding: 'utf8', timeout: 90_000, env: { ...process.env, ...env }
  });
  if (result.error) throw result.error;
  assert.equal(result.status, expectedStatus, result.stdout + result.stderr);
  return result.stdout;
}

function report(shard, kind, ...args) {
  const path = join(temp, kind + '-' + shard.replace('/', 'of') + '.json');
  node([playwright, 'test', '--config=shared-shards.config.cjs',
    '--shard=' + shard, '--reporter=json', ...args], 0,
    { PLAYWRIGHT_JSON_OUTPUT_FILE: path });
  return path;
}

function collect(results) {
  const reports = new Map();
  for (const [shard, path] of results) {
    assert(shards.includes(shard), 'unexpected shard ' + shard);
    assert(!reports.has(shard), 'duplicate shard ' + shard);
    reports.set(shard, path);
  }
  for (const shard of shards) assert(reports.has(shard), 'missing shard ' + shard);
  return reports;
}

function audit(plan, result, status) {
  return JSON.parse(node([runroster, '--json', plan, result], status));
}

try {
  // Generate plans from the expected matrix, independently of the worker's selector.
  const plans = new Map(shards.map(shard => [shard, report(shard, 'plan', '--list')]));
  const results = shards.map(shard => [shard, report(shard, 'run')]);
  const complete = collect(results);
  for (const shard of shards) {
    assert.equal(audit(plans.get(shard), complete.get(shard), 0).counts.passed, 3);
  }
  console.log('Both expected shards passed 3/3, including their shared setup.');

  assert.throws(() => collect([results[0]]), /missing shard 2\/2/);
  assert.throws(() => collect([results[0], results[0]]), /duplicate shard 1\/2/);
  console.log('A missing result or repeated shard label failed coverage.');

  // A worker runs shard 1 again and labels its green report as the shard 2 result.
  const mislabeled = collect([results[0], ['2/2', report('1/2', 'mislabeled')]]);
  const wrong = audit(plans.get('2/2'), mislabeled.get('2/2'), 1);
  assert.deepEqual(wrong.issues.filter(i => i.kind === 'missing')
    .map(i => i.titlePath.at(-1)).sort(), ['adds one item', 'starts with an empty cart']);
  assert.equal(wrong.counts.unplanned, 2);
  console.log('A green shard 1 report mislabeled as shard 2 was rejected with two named omissions.');
} finally {
  rmSync(temp, { recursive: true, force: true });
}
