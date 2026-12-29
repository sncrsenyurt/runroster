#!/usr/bin/env bash
# Run the exact extracted history steps against the browser-free consumer.
set -euo pipefail
generate=${1:?Path to generated plan step}
record=${2:?Path to generated history step}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export GITHUB_REPOSITORY="synthetic/history-$(node -e 'console.log(crypto.randomUUID())')"
export GITHUB_RUN_ATTEMPT=1
export RUNROSTER_COMMIT_SHA=aaaaaaa
export RUNROSTER_CONSUMER_CASE=complete

# Intercept execution only. Discovery stays independent of the filtered run.
# The runner-error case simulates a nonzero exit after a clean valid report.
npx() {
  [[ -z "${RUNROSTER_DATABASE_URL:-}" ]] || return 93
  if [[ "$*" == 'playwright test --list --reporter=json' && "$RUNROSTER_CONSUMER_CASE" == invalid ]]; then
    command npx playwright test --reporter=json
  elif [[ "$*" == 'playwright test --reporter=json' ]]; then
    if [[ "$RUNROSTER_CONSUMER_CASE" == filtered ]]; then
      command npx "$@" --project=desktop
    else
      command npx "$@" || return $?
      if [[ "$RUNROSTER_CONSUMER_CASE" == runner-error ]]; then return 7; fi
    fi
  else
    command npx "$@"
  fi
}
export -f npx

run_case() {
  local name=$1 number=$2 runner=$3 expected=$4 status=0
  export RUNROSTER_CONSUMER_CASE=$name GITHUB_RUN_ID=$number
  export RUNNER_TEMP="$tmp/$name"
  mkdir "$RUNNER_TEMP"
  export GITHUB_OUTPUT="$RUNNER_TEMP/output"
  env -u RUNROSTER_DATABASE_URL bash "$generate"
  grep -Fx "status=$runner" "$GITHUB_OUTPUT"
  PLAYWRIGHT_STATUS=$runner bash "$record" || status=$?
  [[ "$status" -eq "$expected" ]]
  [[ ! -e "$RUNNER_TEMP/runroster-reports" ]]
}
run_case complete 1 0 0
run_case filtered 2 0 1
run_case runner-error 3 7 7
run_case invalid 4 0 2

node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { connection } from './tools/runroster/examples/history/database.mjs';
const client = connection();
try {
  await client.connect();
  const stream = process.env.GITHUB_REPOSITORY + ':full-suite';
  const {rows} = await client.query(
    'SELECT run_id,audit_ok,planned,reported,counts,commit_sha FROM runroster_history_v1 WHERE stream=$1 ORDER BY run_id',
    [stream]);
  assert.deepEqual(rows.map(r=>[r.run_id,r.audit_ok,r.planned,r.reported,r.counts.missing,r.commit_sha]),
    [['1-1',true,4,4,0,'aaaaaaa'],['2-1',false,4,2,2,'aaaaaaa'],['3-1',true,4,4,0,'aaaaaaa']]);
  console.log('History workflow consumer passed: complete, filtered green, runner failure preserved, invalid plan not stored.');
} finally {
  await client.end();
}
JS
