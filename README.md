# RunRoster

**Did CI run every Playwright test it was supposed to run?**

A green Playwright exit code can mean that a narrow filter or only one browser project passed. RunRoster compares the planned roster with the actual Playwright JSON report and fails if a required test was missing, skipped, interrupted, flaky, or failed unexpectedly. Unexpectedly included tests also fail this strict gate.

The core CLI has no dependencies, API key, uploads, or telemetry. Node.js 22+. The separate QA Analytics dashboard uses PostgreSQL.

## Try it in two minutes

From a directory where you want to keep the checkout, run the following with Git and Node.js 22 or later. There is no `npm install` step.

    git clone https://github.com/sncrsenyurt/runroster.git
    cd runroster
    node bin/runroster.mjs examples/plan.json examples/complete.json

This sample exits 0 and reports `PASS: 3/3 planned tests clean; 3 reported`. Now try the incomplete report:

    node bin/runroster.mjs examples/plan.json examples/partial.json

This is an intentional exit 1:

    FAIL: 1/3 planned tests clean; 2 reported
    skipped [chromium] settings.spec.ts › notifications persist
    missing [chromium] settings.spec.ts › session requires sign-in

For a CI-only setup, [skip to the GitHub Actions workflow](#github-actions). It fetches RunRoster for you.

## Use with your tests

Run the following from your Playwright project. The commands assume you cloned RunRoster next to it (for example, `work/my-app` and `work/runroster`). Use the same commit, config, and intended project selection. Make the plan from the full suite you intend to run, independently of any temporary execution filter. RunRoster rejects plans containing execution attempts, including when an actual report is accidentally supplied for both arguments. Use a fresh discovery report from `--list`.

**PowerShell**

    New-Item -ItemType Directory -Force .roster | Out-Null
    $env:PLAYWRIGHT_JSON_OUTPUT_FILE = ".roster/plan.json"
    npx playwright test --list --reporter=json
    if ($LASTEXITCODE -ne 0) { throw "Playwright discovery failed" }
    $env:PLAYWRIGHT_JSON_OUTPUT_FILE = ".roster/run.json"
    npx playwright test --reporter=json
    $playwrightStatus = $LASTEXITCODE
    Remove-Item Env:PLAYWRIGHT_JSON_OUTPUT_FILE
    node ../runroster/bin/runroster.mjs .roster/plan.json .roster/run.json
    if ($LASTEXITCODE -ne 0 -or $playwrightStatus -ne 0) { exit 1 }

**Bash**

    mkdir -p .roster
    PLAYWRIGHT_JSON_OUTPUT_FILE=.roster/plan.json npx playwright test --list --reporter=json || exit $?
    run_status=0
    PLAYWRIGHT_JSON_OUTPUT_FILE=.roster/run.json npx playwright test --reporter=json || run_status=$?
    node ../runroster/bin/runroster.mjs .roster/plan.json .roster/run.json || exit $?
    exit "$run_status"

Run each pair in a fresh job or delete stale reports before generating new ones. Do not replace Playwright's own exit code with this check. Keep raw reports private: they may contain error text and attachments. The audit prints test identity and outcome, not raw messages or traces. Use `--json` before the file arguments for machine-readable output.

| Exit | Meaning |
| --- | --- |
| 0 | Every planned test was reported with an expected, non-skipped outcome. |
| 1 | A mismatch, bad outcome, or runner error was found. |
| 2 | A report was missing, invalid, ambiguous, or contained no planned tests. |

The identity is browser/project name plus file, enclosing suites, and test title. Never generate the roster with only-failures reporting. For sharding, audit a merged full-run report or use a separate planned roster for each shard. The first release intentionally rejects duplicate identities (including repeated tests under `repeatEach`). It flags intentional skips too; select the intended roster explicitly instead of silently allowing them. Discovery and execution must observe equivalent configuration and environment. This is a completeness check, not proof that assertions were well-designed.

## GitHub Actions

Copy [the example workflow](examples/ci/playwright-roster.yml) into your npm-based Playwright project's `.github/workflows/` folder and commit it. It checks out RunRoster at a fixed commit into `tools/runroster/`; you do not need to copy source files or install a separate package. Keep that directory free for the checkout. To upgrade RunRoster, update the checkout's `ref` to a newer commit you've reviewed.

Adjust the Playwright install and test commands to match your CI environment. Generate the plan before sharding or filtering when you expect full-suite coverage.

To try the same real-report demo that RunRoster's own workflow uses, without installing browsers:

    npm ci --prefix examples/ci --ignore-scripts
    npm run demo:ci

The demo verifies both a complete run and a filtered run that Playwright passes but RunRoster rejects. CI runs this demo and the shard demo on Playwright 1.58.2 and 1.65.0. It does not upload raw reports or require secrets.

To see how retries and intentional failures are treated, run `node examples/ci/demo-outcomes.mjs` after installing the demo dependencies. RunRoster accepts a test that ran and failed *as expected* (Playwright's `test.fail()`), but rejects an unexpected pass, a flaky retry, and a skipped planned test. Playwright itself can exit 0 with a flaky or skipped test.

### Playwright shards

Try the browser-free two-shard example after installing the demo dependencies:

    node examples/ci/demo-shards.mjs

It records an unsharded test plan, runs two passing shards, merges both blob reports, and verifies all four tests with RunRoster. It also merges just one shard to show that valid Playwright JSON can still be incomplete: RunRoster fails and names the two missing tests. In CI, keep the shard exit-code and expected-artifact checks too; roster comparison does not replace them. This example uses the same configuration, Playwright version, and OS for both shards and has no shared setup project.

#### Shards with a shared setup project

When Playwright runs a setup dependency in multiple shards, merging their blob reports can repeat the setup test's identity. RunRoster rejects that merged report as ambiguous (exit 2), even if every shard passed. This was reproduced with Playwright 1.65.0.

Audit each shard separately instead. For shard `1/2`, create its plan with `npx playwright test --list --shard=1/2 --reporter=json` and a fresh `PLAYWRIGHT_JSON_OUTPUT_FILE`. Run the same shard with the same config and selection. Use its own JSON report, or convert only its blob to JSON with `npx playwright merge-reports --reporter=json`, then compare those two files with RunRoster. Repeat for every shard. Require an audit result from **every expected shard** and keep Playwright's own failure status; a passing audit for one shard does not prove the others ran.

Generate the plans independently from the intended shard list before workers run. If a worker both plans and runs the wrong shard, its own audit can pass. Run `node examples/ci/demo-shard-plans.mjs` after installing the demo dependencies to see how independent plans catch a successful shard 1 report mislabeled as shard 2. The demo also rejects missing or duplicate shard labels.

## QA Analytics dashboard (PostgreSQL)

The [QA Analytics dashboard](examples/history/README.md) records all planned test outcomes in a PostgreSQL database you control. Inspect per-test clean rates, failures, flaky or omitted tests, problematic files, daily and weekly trends, and the observed commits in the latest 100 runs of a CI stream. The dashboard requires PostgreSQL; we recommend [Neon](https://neon.com/) for hosted usage or a local PostgreSQL server for development. The normal CLI remains an offline CI gate, with no database or extra dependencies. For trusted branches, copy the [GitHub Actions history workflow](examples/history/playwright-history.yml) to record each audit automatically.

## Development

    npm test

Tried RunRoster in your CI? [Report a bug or integration issue](https://github.com/sncrsenyurt/runroster/issues/new?template=report.yml), including anything that made the first setup difficult. If possible, share the exact RunRoster commit, Playwright version, commands and a tiny synthetic reproducer. Never post real test credentials, customer data, raw error logs or traces.

MIT licensed. This is an independent project and is not affiliated with Microsoft or Playwright.
