#!/usr/bin/env bash
# Cases for scripts/build-ran.sh. Each case is a run list and the exit code the
# guard must give for it. The point of the guard is that "no run" and "cancelled
# run" both fail while "still going" passes, so all three are here.
#
# A run list is comma-separated "status:conclusion" pairs; use null for a run
# that has not concluded.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
guard="$here/build-ran.sh"
pass=0
fail=0

runs_json() { # $1: pairs
  local body="" st cn
  local IFS=,
  for pair in $1; do
    st=${pair%%:*}
    cn=${pair#*:}
    if [ "$cn" = null ]; then
      body="$body{\"path\":\".github/workflows/build.yml\",\"status\":\"$st\",\"conclusion\":null},"
    else
      body="$body{\"path\":\".github/workflows/build.yml\",\"status\":\"$st\",\"conclusion\":\"$cn\"},"
    fi
  done
  printf '{"workflow_runs":[%s]}' "${body%,}"
}

case_run() { # $1 name, $2 pairs, $3 expected exit
  local out code
  out=$(runs_json "$2" | bash "$guard" deadbeef 2>&1)
  code=$?
  if [ "$code" = "$3" ]; then
    pass=$((pass+1))
    printf 'ok   %s (exit %s)\n' "$1" "$code"
  else
    fail=$((fail+1))
    printf 'FAIL %s: expected exit %s, got %s\n%s\n' "$1" "$3" "$code" "$out"
  fi
}

case_run "no run at all fails"            ""                          1
case_run "one cancelled run fails"        "completed:cancelled"       1
case_run "one failed run fails"           "completed:failure"         1
case_run "one timed-out run fails"        "completed:timed_out"       1
case_run "one success passes"             "completed:success"         0
case_run "a queued run passes"            "queued:null"               0
case_run "an in-progress run passes"      "in_progress:null"          0
case_run "cancelled then success passes"  "completed:cancelled,completed:success" 0
case_run "success then cancelled passes"  "completed:success,completed:cancelled" 0
case_run "success then failure passes"    "completed:success,completed:failure"   0
case_run "queued after cancelled passes"  "completed:cancelled,queued:null"       0

# A run of some other workflow is not a build run.
other='{"workflow_runs":[{"path":".github/workflows/build-ran.yml","status":"completed","conclusion":"success"}]}'
if echo "$other" | bash "$guard" deadbeef >/dev/null 2>&1; then
  fail=$((fail+1)); echo "FAIL another workflow's run was accepted as a build"
else
  pass=$((pass+1)); echo "ok   another workflow's run is not a build run"
fi

# An empty run list is the shape the API actually returns when nothing ran.
if echo '{"workflow_runs":[]}' | bash "$guard" deadbeef >/dev/null 2>&1; then
  fail=$((fail+1)); echo "FAIL an empty run list passed"
else
  pass=$((pass+1)); echo "ok   an empty run list fails"
fi

# No runs key at all, which is what a refused or empty response looks like.
if echo '{}' | bash "$guard" deadbeef >/dev/null 2>&1; then
  fail=$((fail+1)); echo "FAIL a response with no run list passed"
else
  pass=$((pass+1)); echo "ok   a response with no run list fails"
fi

printf '\n%s passed, %s failed\n' "$pass" "$fail"
[ "$fail" = 0 ]
