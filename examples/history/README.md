# PostgreSQL QA Analytics dashboard

A one-off gate tells you what CI missed today. History helps QA teams notice
the same skipped, missing, flaky, or failing tests across multiple runs.
The dashboard stores **audit results, not Playwright reports**, in a
PostgreSQL database you control. It does not change the core offline CLI.

## Get started

1. The dashboard requires PostgreSQL. For a hosted database, I recommend
   [Neon](https://neon.com/); create a dedicated project and copy its Node.js
   connection string from **Connect**. For a remote
   database use `sslmode=verify-full` (see
   [Neon's secure connection guide](https://neon.com/docs/connect/connect-securely)).
   Node-postgres negotiates SCRAM channel binding when offered if the URL
   includes `channel_binding=require`; TLS certificate verification is required
   regardless. Alternatively, use a local PostgreSQL instance with a
   disposable database.
2. Set the connection string in your shell or secret manager as
   `RUNROSTER_DATABASE_URL`. Never commit it, put it in a CLI argument,
   or paste it into issue reports. Use a direct connection for schema setup,
   and a minimally privileged role for recording and reading history.
3. From the root of the RunRoster checkout, install the dashboard dependency
   and initialize the table once:

   ```sh
   npm ci --prefix examples/history --ignore-scripts
   node examples/history/history.mjs init
   ```

4. Populate a fresh stream with three synthetic CI audits:

   ```sh
   node examples/history/demo.mjs
   ```

   This creates a uniquely named `demo-…` stream, prints a summary,
   and prints the dashboard command to run from the checkout root.
   Copy that command to start the dashboard.

   Open http://127.0.0.1:8787/ to inspect test-level pass/issue counts,
   file-level clean rates and breakdowns of failing, flaky, missing, skipped and incomplete observations (combined across projects), daily and weekly trends, and recent runs. Recording times and trend dates use UTC in every view. Click a test
   in the problematic tests table (or **Include clean tests and files** to show
   clean-only identities as well) to inspect its individual outcomes and tested
   commits across the same latest 100 audits. Only planned observations count;
   unplanned and legacy aggregate-only records are excluded. Click a run
   ID to inspect its commit, audit totals, and individual outcomes (issues
   first, 100 per page). Older aggregate-only records show recorded issues
   without inventing passing test identities.
   Stop the local server with Ctrl+C. The summary reports 3 runs, 1 clean run and two recurring test identities
   (one missing, one skipped, each twice). Each invocation creates a separate demo stream, leaving existing CI
   streams untouched. Demo rows remain in the database until you delete them;
   use a disposable database for evaluation.

## Add it to CI

### GitHub Actions

Copy [the QA Analytics workflow](playwright-history.yml) into
`.github/workflows/` of your npm-based Playwright project. It fetches a
pinned RunRoster checkout including the history companion and installs its
database dependency. Initialize the schema once as described above, then
add `RUNROSTER_DATABASE_URL` as a GitHub Actions secret using the restricted
recording role. Change the branch and Playwright commands to match your
project; enable the workflow only on a trusted, protected branch.

The workflow runs on pushes to `main`, not pull requests. It keeps the
database URL out of the Playwright execution step, records valid audits
(including incomplete or failing test runs), and fails if either Playwright
or the audit fails. Invalid reports or a database outage fail the job
without replacing the original test result with a clean audit. It does not
upload the raw reports. Each run attempt gets its own history ID and the
tested app commit. Start the dashboard with your repo's stream, for example
`node examples/history/dashboard.mjs owner/my-app:full-suite`.

Keep the separate [offline PR gate](../ci/playwright-roster.yml) for
untrusted pull requests. Do not add database credentials to that workflow.

### Other CI providers

Generate independent plan and execution JSON as described in the main README.
Give each logical workflow/configuration its own stream (for instance
`my-app:full-suite`), and use a distinct ID for each CI run and attempt.
Install the companion in the checked-out RunRoster directory. Set
`RUNROSTER_COMMIT_SHA` to the actual tested commit (in GitHub Actions,
`GITHUB_SHA` when that is the checkout SHA) to associate results with commits. Initialize the
schema separately; the CI role only needs SELECT, INSERT and UPDATE on
`runroster_history_v1`. As a trusted-job step, set
`RUNROSTER_DATABASE_URL` using your CI secret manager, and run:

```bash
# Preserve Playwright's original exit code when generating these reports.
# Run even when the audit finds issues so failures go into history.
history_status=0
node tools/runroster/examples/history/history.mjs record \
  "${GITHUB_REPOSITORY}:full-suite" "${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}" \
  .roster/plan.json .roster/run.json || history_status=$?
if [ "$history_status" -eq 2 ]; then
  echo "History storage or input failed"
fi
# The workflow must still enforce the original Playwright AND RunRoster
# status. Never use a clean history summary to override a failing run.
exit "$history_status"
```

Keep the original gate if you don't want a storage outage to fail your
workflow. A history record returns 0 for a clean audit, 1 for an audit
mismatch and 2 for invalid reports, invalid arguments, or storage failures.
An invalid discovery/run pair is never stored. Recording the same stream
and ID again replaces the audit data instead of counting it twice, retaining
the first recording timestamp. Summary covers at most the latest 100 records,
with up to 50 recurring issue identities (same kind, project, file, title path).
Analytics reports rates per planned test observation rather than assuming each test was selected in every run. A clean-run audit and a clean-test observation are different metrics. Historic aggregate-only records lack test-level observations; the dashboard excludes them from test rates and daily/weekly test trends while retaining run counts and run rates. A period with no test-level observations displays an unavailable test rate, not zero or 100%. First/last issue commits are associations in this window, not root-cause attribution. Re-run `init` to migrate an existing schema without deleting historic records.

## Data and security

The schema contains the stream, run ID, recording time, audit status, counts,
runner-error count, per-test outcome identities, and an optional tested commit hash. Test names and paths can themselves
be sensitive: review them before enabling any remote destination. Raw error
messages, traces, attachments, and report JSON are not stored. No history operation runs unless you explicitly invoke the companion with
your database URL. The dashboard binds only to 127.0.0.1 and displays one
configured stream. It has no authentication and must not be exposed to the
internet; use a read-only role for viewing. Remote connections require verified TLS; use a dedicated role/database
and restrict the CI secret to trusted branches. Do not expose secrets to
fork pull requests or run untrusted code with database credentials.

Streams are logical grouping, not an access-control boundary. Anyone with
table access can read multiple streams; use separate databases/roles for
separate trust boundaries. Records are retained until your database owner
deletes them. Apply your own retention policy to the dedicated table.

## Verification

Run `npm run smoke --prefix examples/history` against a disposable
PostgreSQL database after setting the URL. The repository CI uses a temporary
PostgreSQL service; it doesn't require a Neon account or production data.
