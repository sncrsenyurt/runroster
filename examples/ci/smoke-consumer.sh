#!/usr/bin/env bash
# Run the example's unmodified gate in this browser-free Playwright fixture.
set -euo pipefail
gate=${1:?Path to the extracted example gate is required}
logs=$(mktemp -d)
trap 'rm -rf "$logs"' EXIT

bash "$gate" >"$logs/full" 2>&1 || { cat "$logs/full"; exit 1; }
cat "$logs/full"
grep -F 'PASS: 4/4 planned tests clean' "$logs/full"

# Filter execution, not discovery. Preserve Playwright's exit status.
npx() {
  if [[ "$*" == 'playwright test --reporter=json' ]]; then
    command npx "$@" --project=desktop || return $?
    printf '%s\n' 'Filtered Playwright exited 0'
  else
    command npx "$@"
  fi
}
export -f npx
status=0
bash "$gate" >"$logs/filtered" 2>&1 || status=$?
cat "$logs/filtered"
[[ "$status" -eq 1 ]]
grep -Fx 'Filtered Playwright exited 0' "$logs/filtered"
grep -F 'FAIL: 2/4 planned tests clean' "$logs/filtered"
grep -F 'missing [mobile] settings.spec.cjs › Account settings › saves preferences' "$logs/filtered"
grep -F 'missing [mobile] settings.spec.cjs › Account settings › defaults to signed out' "$logs/filtered"
