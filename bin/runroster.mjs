#!/usr/bin/env node
import { loadReport } from '../src/load-report.mjs';
import { audit } from '../src/audit.mjs';
const args = process.argv.slice(2);
const usage = 'Usage: node bin/runroster.mjs [--json] <playwright-plan.json> <playwright-run.json>';
const clean = value => value.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, '?');

try {
  if (args.length === 1 && ['-h', '--help'].includes(args[0])) {
    console.log(usage);
  } else {
    const json = args[0] === '--json';
    const files = json ? args.slice(1) : args;
    if (files.length !== 2 || files.some(f => f.startsWith('-'))) throw new Error(usage);
    const result = audit(loadReport(files[0], 'plan'), loadReport(files[1], 'run'));
    if (json) console.log(JSON.stringify(result, null, 2));
    else {
      console.log((result.ok ? 'PASS' : 'FAIL') + ': ' + result.counts.passed + '/' + result.planned + ' planned tests clean; ' + result.reported + ' reported');
      for (const t of result.issues) {
        console.log(clean(t.kind + ' [' + (t.project || 'default') + '] ' + t.file + ' › ' + t.titlePath.join(' › ')));
      }
      if (result.runnerErrors) console.log('Runner errors: ' + result.runnerErrors + ' (open the original report for details)');
    }
    process.exitCode = result.ok ? 0 : 1;
  }
} catch (err) {
  console.error('RunRoster: ' + clean(err.message));
  process.exitCode = 2;
}
