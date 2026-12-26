#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { connection, label } from './database.mjs';
import { auditWithTests } from '../../src/audit.mjs';
import { loadReport } from '../../src/load-report.mjs';

const usage = [
  'Usage: node examples/history/history.mjs init',
  '       node examples/history/history.mjs record <stream> <run-id> <plan.json> <run.json>',
  '       node examples/history/history.mjs summary <stream>',
  'Set RUNROSTER_DATABASE_URL in the environment; never pass credentials as arguments.'
].join('\n');

const [command, stream, runId, planFile, runFile, ...extra] = process.argv.slice(2);
let client;
try {
  if (['--help', '-h'].includes(command) && stream === undefined) {
    console.log(usage);
  } else {
    const init = command === 'init' && stream === undefined;
    const record = command === 'record' && label(stream) && label(runId) &&
      planFile && runFile && !planFile.startsWith('-') && !runFile.startsWith('-') && !extra.length;
    const summary = command === 'summary' && label(stream) && runId === undefined;
    if (!init && !record && !summary) throw new Error(usage);
    // Validate before connecting; invalid/ambiguous reports are never stored.
    const result = record ? auditWithTests(loadReport(planFile, 'plan'), loadReport(runFile, 'run')) : null;
    const commit = record ? process.env.RUNROSTER_COMMIT_SHA || null : null;
    if (commit && !/^[a-f0-9]{7,64}$/i.test(commit)) throw new Error('RUNROSTER_COMMIT_SHA must be a Git commit hash');
    client = connection();
    try {
      await client.connect();
      if (init) {
        await client.query(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
        console.log('History schema ready.');
      } else if (record) {
        await client.query(`
          INSERT INTO runroster_history_v1
            (stream, run_id, audit_ok, planned, reported, runner_errors, counts, issues, test_outcomes, commit_sha)
          VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb, $10)
          ON CONFLICT (stream, run_id) DO UPDATE
            SET audit_ok = EXCLUDED.audit_ok, planned = EXCLUDED.planned,
                reported = EXCLUDED.reported, runner_errors = EXCLUDED.runner_errors,
                counts = EXCLUDED.counts, issues = EXCLUDED.issues,
                test_outcomes = EXCLUDED.test_outcomes, commit_sha = EXCLUDED.commit_sha
        `, [stream, runId, result.ok, result.planned, result.reported,
          result.runnerErrors, JSON.stringify(result.counts), JSON.stringify(result.issues), JSON.stringify(result.tests), commit]);
        const { tests, ...auditResult } = result;
        console.log(JSON.stringify({ stream, runId, ...auditResult }));
        process.exitCode = result.ok ? 0 : 1;
      } else {
        const { rows } = await client.query(`
          WITH recent AS (
            SELECT * FROM runroster_history_v1 WHERE stream = $1
            ORDER BY recorded_at DESC, run_id LIMIT 100
          ), recurring AS (
            SELECT issue->>'kind' AS kind, issue->>'project' AS project,
                   issue->>'file' AS file, issue->'titlePath' AS "titlePath",
                   count(*)::int AS occurrences
            FROM recent CROSS JOIN LATERAL jsonb_array_elements(issues) AS entry(issue)
            GROUP BY 1, 2, 3, 4 HAVING count(*) >= 2
            ORDER BY occurrences DESC, kind, project, file, "titlePath" LIMIT 50
          )
          SELECT (SELECT count(*)::int FROM recent) AS runs,
                 (SELECT count(*)::int FROM recent WHERE audit_ok) AS "cleanRuns",
                 (SELECT count(*)::int FROM recent WHERE runner_errors > 0) AS "runnerErrorRuns",
                 COALESCE((SELECT jsonb_agg(to_jsonb(recurring)
                   ORDER BY occurrences DESC, kind, project, file, "titlePath") FROM recurring), '[]'::jsonb)
                    AS "recurringIssues"
        `, [stream]);
        console.log(JSON.stringify({ stream, ...rows[0] }, null, 2));
      }
    } catch {
      // Driver diagnostics may contain credentials or report values.
      throw new Error('Database operation failed; check the connection, role and schema (run init first)');
    }
  }
} catch (error) {
  console.error('RunRoster history: ' + error.message);
  process.exitCode = 2;
} finally {
  if (client) {
    try { await client.end(); } catch {
      console.error('RunRoster history: database disconnect failed');
      process.exitCode = 2;
    }
  }
}
