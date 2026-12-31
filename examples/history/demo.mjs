// Populate a fresh stream with synthetic audits; never write to a caller's CI stream.
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const stream = `demo-${randomUUID()}`;
const env = { ...process.env };
// Demo fixtures do not represent a tested application commit.
delete env.RUNROSTER_COMMIT_SHA;

function history(args, expected = 0) {
  const result = spawnSync(process.execPath, ['examples/history/history.mjs', ...args], {
    cwd: root, env, encoding: 'utf8', timeout: 30000
  });
  if (result.status !== expected) {
    throw new Error(result.stderr?.trim() || 'History command did not return the expected exit status');
  }
  return result.stdout;
}

try {
  if (process.argv.length !== 2) throw new Error('Usage: node examples/history/demo.mjs');
  console.log(`Synthetic demo stream: ${stream}`);
  history(['record', stream, 'run-1', 'examples/plan.json', 'examples/complete.json']);
  for (const id of ['run-2', 'run-3']) {
    history(['record', stream, id, 'examples/plan.json', 'examples/partial.json'], 1);
  }
  console.log(history(['summary', stream]).trim());
  console.log(`Open dashboard: node examples/history/dashboard.mjs ${stream}`);
} catch (error) {
  console.error('RunRoster demo: ' + error.message);
  process.exitCode = 2;
}
