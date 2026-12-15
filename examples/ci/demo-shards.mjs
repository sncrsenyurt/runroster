import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const playwright = createRequire(import.meta.url).resolve('@playwright/test/cli');
const cwd = fileURLToPath(new URL('.', import.meta.url));
const runroster = fileURLToPath(new URL('../../bin/runroster.mjs', import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'runroster-shards-'));
const plan = join(temp, 'plan.json');

function run(args, status, env = {}) {
  const result = spawnSync(process.execPath, args, {
    cwd, env: { ...process.env, ...env }, encoding: 'utf8', timeout: 90_000
  });
  if (result.error) throw result.error;
  assert.equal(result.status, status, result.stdout + result.stderr);
  return result.stdout;
}

function audit(blobs, name, status) {
  const report = join(temp, name + '.json');
  run([playwright, 'merge-reports', '--reporter=json', blobs], 0, { PLAYWRIGHT_JSON_OUTPUT_FILE: report });
  return JSON.parse(run([runroster, '--json', plan, report], status));
}

try {
  const config = ['--config=shards.config.cjs'];
  run([playwright, 'test', ...config, '--list', '--reporter=json'], 0, { PLAYWRIGHT_JSON_OUTPUT_FILE: plan });

  const both = join(temp, 'both');
  const one = join(temp, 'one');
  mkdirSync(both);
  mkdirSync(one);
  for (const shard of [1, 2]) {
    const output = join(temp, 'artifact-' + shard);
    mkdirSync(output);
    run([playwright, 'test', ...config, '--shard=' + shard + '/2', '--reporter=blob'], 0, {
      PLAYWRIGHT_BLOB_OUTPUT_FILE: join(output, 'shard.zip')
    });
    assert.deepEqual(readdirSync(output), ['shard.zip']);
    copyFileSync(join(output, 'shard.zip'), join(both, shard + '.zip'));
  }
  copyFileSync(join(both, '1.zip'), join(one, '1.zip'));

  const complete = audit(both, 'complete', 0);
  assert.equal(complete.counts.passed, 4);
  const partial = audit(one, 'partial', 1);
  assert.equal(partial.counts.passed, 2);
  assert.deepEqual(partial.issues.map(issue => issue.kind), ['missing', 'missing']);
  assert.deepEqual(partial.issues.map(issue => issue.titlePath.at(-1)).sort(), ['adds one item', 'starts with an empty cart']);
  console.log('Both shards: 4/4 verified. Only shard 1: rejected with two named missing tests.');
} finally {
  rmSync(temp, { recursive: true, force: true });
}
