// A bounded snapshot from the same 100 most recent stream records.
// Older aggregate-only records remain visible in run history but are not
// counted in per-test denominators.
export async function analytics(client, stream, includeClean = false) {
  const { rows } = await client.query(`
    WITH recent AS MATERIALIZED (
      SELECT * FROM runroster_history_v1 WHERE stream = $1
      ORDER BY recorded_at DESC, run_id LIMIT 100
    ), observations AS (
      SELECT recorded_at, run_id, commit_sha, item.*
      FROM recent
      CROSS JOIN LATERAL jsonb_to_recordset(test_outcomes)
        AS item(kind text, project text, file text, "titlePath" jsonb)
      WHERE kind <> 'unplanned'
    ), observed_runs AS (
      SELECT run_id, count(*)::int AS planned,
        count(*) FILTER (WHERE kind = 'passed')::int AS passed
      FROM observations GROUP BY run_id
    ), per_test AS (
      SELECT project, file, "titlePath",
        encode(sha256(convert_to(jsonb_build_array(project, file, "titlePath")::text, 'UTF8')), 'hex') AS "testId",
        count(*)::int AS planned,
        count(*) FILTER (WHERE kind = 'passed')::int AS clean,
        count(*) FILTER (WHERE kind = 'failing')::int AS failing,
        count(*) FILTER (WHERE kind = 'flaky')::int AS flaky,
        count(*) FILTER (WHERE kind = 'missing')::int AS missing,
        count(*) FILTER (WHERE kind = 'skipped')::int AS skipped,
        count(*) FILTER (WHERE kind = 'incomplete')::int AS incomplete,
        min(recorded_at) FILTER (WHERE kind <> 'passed') AS "firstIssueAt",
        (array_agg(commit_sha ORDER BY recorded_at, run_id)
          FILTER (WHERE kind <> 'passed'))[1] AS "firstIssueCommit",
        max(recorded_at) FILTER (WHERE kind <> 'passed') AS "lastIssueAt",
        (array_agg(commit_sha ORDER BY recorded_at DESC, run_id)
          FILTER (WHERE kind <> 'passed'))[1] AS "lastIssueCommit"
      FROM observations GROUP BY project, file, "titlePath"
      HAVING $2::boolean OR count(*) FILTER (WHERE kind <> 'passed') > 0
      ORDER BY count(*) FILTER (WHERE kind <> 'passed') DESC,
        count(*) DESC, project, file, "titlePath" LIMIT 100
    ), per_file AS (
      SELECT file, count(*)::int AS planned,
        count(*) FILTER (WHERE kind <> 'passed')::int AS issues,
        count(*) FILTER (WHERE kind = 'failing')::int AS failing,
        count(*) FILTER (WHERE kind = 'flaky')::int AS flaky,
        count(*) FILTER (WHERE kind = 'missing')::int AS missing,
        count(*) FILTER (WHERE kind = 'skipped')::int AS skipped,
        count(*) FILTER (WHERE kind = 'incomplete')::int AS incomplete
      FROM observations GROUP BY file
      HAVING $2::boolean OR count(*) FILTER (WHERE kind <> 'passed') > 0
      ORDER BY issues DESC, planned DESC, file LIMIT 30
    ), daily AS (
      SELECT to_char(r.recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
        count(*)::int AS runs, count(*) FILTER (WHERE r.audit_ok)::int AS clean,
        COALESCE(sum(o.planned),0)::int AS planned, COALESCE(sum(o.passed),0)::int AS passed
      FROM recent r LEFT JOIN observed_runs o USING (run_id)
      GROUP BY day ORDER BY day
    ), weekly AS (
      SELECT to_char(date_trunc('week', r.recorded_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS week,
        count(*)::int AS runs, count(*) FILTER (WHERE r.audit_ok)::int AS clean,
        COALESCE(sum(o.planned),0)::int AS planned, COALESCE(sum(o.passed),0)::int AS passed
      FROM recent r LEFT JOIN observed_runs o USING (run_id)
      GROUP BY week ORDER BY week
    ), run_list AS (
      SELECT run_id AS "runId", recorded_at AS "recordedAt", commit_sha AS commit,
        audit_ok AS ok, planned, reported, runner_errors AS "runnerErrors", counts
      FROM recent ORDER BY recorded_at DESC, run_id LIMIT 20
    )
    SELECT
      (SELECT count(*)::int FROM recent) AS runs,
      (SELECT count(*) FILTER (WHERE audit_ok)::int FROM recent) AS "cleanRuns",
      (SELECT count(*) FILTER (WHERE test_outcomes IS NULL)::int FROM recent) AS "legacyRuns",
      (SELECT count(*)::int FROM observations) AS observations,
      (SELECT count(*) FILTER (WHERE kind = 'passed')::int FROM observations) AS "cleanObservations",
      (SELECT count(*) FILTER (WHERE kind = 'flaky')::int FROM observations) AS "flakyObservations",
      (SELECT count(*) FILTER (WHERE kind = 'failing')::int FROM observations) AS "failingObservations",
      (SELECT count(*) FILTER (WHERE kind = 'missing')::int FROM observations) AS "missingObservations",
      (SELECT count(*) FILTER (WHERE kind = 'skipped')::int FROM observations) AS "skippedObservations",
      (SELECT count(*) FILTER (WHERE kind = 'incomplete')::int FROM observations) AS "incompleteObservations",
      COALESCE((SELECT jsonb_agg(to_jsonb(per_test) ORDER BY planned-clean DESC, planned DESC, project, file, "titlePath") FROM per_test), '[]'::jsonb) AS tests,
      COALESCE((SELECT jsonb_agg(to_jsonb(per_file) ORDER BY issues DESC, planned DESC, file) FROM per_file), '[]'::jsonb) AS files,
      COALESCE((SELECT jsonb_agg(to_jsonb(daily) ORDER BY day) FROM daily), '[]'::jsonb) AS days,
      COALESCE((SELECT jsonb_agg(to_jsonb(weekly) ORDER BY week) FROM weekly), '[]'::jsonb) AS weeks,
      COALESCE((SELECT jsonb_agg(to_jsonb(run_list) ORDER BY "recordedAt" DESC, "runId") FROM run_list), '[]'::jsonb) AS "recentRuns"
  `, [stream, includeClean]);
  return { stream, ...rows[0] };
}

// Fetch one run from the explicitly configured stream, with bounded pages.
// Legacy runs have issue identities only; never synthesize successful tests.
export async function runDetails(client, stream, runId, page = 1) {
  const { rows } = await client.query(`
    SELECT run_id AS "runId", recorded_at AS "recordedAt",
      commit_sha AS commit, audit_ok AS ok, planned, reported,
      runner_errors AS "runnerErrors", counts, test_outcomes IS NULL AS legacy,
      jsonb_array_length(COALESCE(test_outcomes, issues)) AS total,
      COALESCE((
        SELECT jsonb_agg(entry.value ORDER BY (entry.value->>'kind' = 'passed'), entry.ordinality)
        FROM (
          SELECT value, ordinality
          FROM jsonb_array_elements(COALESCE(test_outcomes, issues))
            WITH ORDINALITY AS item(value, ordinality)
          ORDER BY (value->>'kind' = 'passed'), ordinality
          LIMIT 100 OFFSET $3
        ) entry
      ), '[]'::jsonb) AS tests
    FROM runroster_history_v1 WHERE stream = $1 AND run_id = $2
  `, [stream, runId, (page - 1) * 100]);
  return rows[0] ? { stream, ...rows[0], page } : null;
}

// A test's recorded observations in the same bounded window as the overview.
// Hash the full structured identity, not the display name; project/file/title
// boundaries matter and no raw test names need to go in the URL.
export async function testDetails(client, stream, testId) {
  const { rows } = await client.query(`
    WITH recent AS MATERIALIZED (
      SELECT * FROM runroster_history_v1 WHERE stream = $1
      ORDER BY recorded_at DESC, run_id LIMIT 100
    )
    SELECT run_id AS "runId", recorded_at AS "recordedAt",
      commit_sha AS commit, audit_ok AS ok, item.*
    FROM recent
    CROSS JOIN LATERAL jsonb_to_recordset(test_outcomes)
      AS item(kind text, project text, file text, "titlePath" jsonb)
    WHERE kind <> 'unplanned'
      AND encode(sha256(convert_to(jsonb_build_array(project, file, "titlePath")::text, 'UTF8')), 'hex') = $2
    ORDER BY recorded_at DESC, run_id
  `, [stream, testId]);
  if (!rows.length) return null;
  const { project, file, titlePath } = rows[0];
  const counts = Object.fromEntries(['passed','failing','flaky','missing','skipped','incomplete']
    .map(kind => [kind, rows.filter(row => row.kind === kind).length]));
  return { stream, project, file, titlePath, counts, observations: rows };
}
