#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { audit } from '../../src/audit.mjs';
import { loadReport } from '../../src/load-report.mjs';

const usage = [
  'Usage: node examples/history/history.mjs init',
  '       node examples/history/history.mjs record <stream> <run-id> <plan.json> <run.json>',
  '       node examples/history/history.mjs summary <stream>',
  'Set RUNROSTER_DATABASE_URL in the environment; never pass credentials as arguments.'
].join('\n');

function label(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 &&
    !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value) && !value.startsWith('-');
}

function connection() {
  const raw = process.env.RUNROSTER_DATABASE_URL;
  if (!raw) throw new Error('RUNROSTER_DATABASE_URL is required');
  let url;
  try { url = new URL(raw); } catch { throw new Error('Invalid database URL'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || !url.pathname.slice(1)) {
    throw new Error('Expected a PostgreSQL connection URL');
  }
  // Local disposable PostgreSQL is supported without TLS. Remote hosts must
  // use verified TLS; do not permit query options that override SSL settings.
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const modes = url.searchParams.getAll('sslmode');
  const allowed = new Set(['sslmode', 'channel_binding']);
  if ([...url.searchParams.keys()].some(key => !allowed.has(key)) ||
      modes.length > 1 || url.searchParams.getAll('channel_binding').length > 1 ||
      (!local && modes[0] !== 'verify-full') ||
      (local && modes.length && !['disable', 'verify-full'].includes(modes[0])) ||
      (url.searchParams.has('channel_binding') && url.searchParams.get('channel_binding') !== 'require')) {
    throw new Error('Use sslmode=verify-full for remote PostgreSQL (optional channel_binding=require)');
  }
  try {
    const client = new pg.Client({
      connectionString: raw,
      enableChannelBinding: url.searchParams.get('channel_binding') === 'require',
      connectionTimeoutMillis: 10000,
      query_timeout: 15000,
      statement_timeout: 12000
    });
    // Keep asynchronous connection failures from printing driver diagnostics.
    client.on('error', () => {});
    return client;
  } catch {
    throw new Error('Invalid database connection settings');
  }
}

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
    const result = record ? audit(loadReport(planFile, 'plan'), loadReport(runFile, 'run')) : null;
    client = connection();
    try {
      await client.connect();
      if (init) {
        await client.query(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
        console.log('History schema ready.');
      } else if (record) {
        await client.query(`
          INSERT INTO runroster_history_v1
            (stream, run_id, audit_ok, planned, reported, runner_errors, counts, issues)
          VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)
          ON CONFLICT (stream, run_id) DO UPDATE
            SET audit_ok = EXCLUDED.audit_ok, planned = EXCLUDED.planned,
                reported = EXCLUDED.reported, runner_errors = EXCLUDED.runner_errors,
                counts = EXCLUDED.counts, issues = EXCLUDED.issues
        `, [stream, runId, result.ok, result.planned, result.reported,
          result.runnerErrors, JSON.stringify(result.counts), JSON.stringify(result.issues)]);
        console.log(JSON.stringify({ stream, runId, ...result }));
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
