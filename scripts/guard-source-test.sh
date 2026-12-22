#!/usr/bin/env bash
# Cases for scripts/guard-source.sh. The two that matter are the ones that come
# back a year from now: a 404 that is the bootstrap, and a 404-shaped failure
# that is not.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
script="$here/guard-source.sh"
pass=0
fail=0

case_run() { # name, exit code, stderr text, expected output (or "" for failure)
  local out code
  # A file of this run's own: a fixed path is a file two runs could share, and
  # then one run's case can pass on the other run's stderr.
  local errfile
  errfile=$(mktemp)
  printf '%s' "$3" > "$errfile"
  out=$(bash "$script" "$2" "$errfile" 2>/dev/null)
  code=$?
  rm -f "$errfile"
  if [ "$4" = "" ]; then
    if [ "$code" = 1 ]; then pass=$((pass+1)); echo "ok   $1 (failed closed)"; else fail=$((fail+1)); echo "FAIL $1: expected a refusal, got '$out'"; fi
  elif [ "$code" = 0 ] && [ "$out" = "$4" ]; then
    pass=$((pass+1)); echo "ok   $1 -> $out"
  else
    fail=$((fail+1)); echo "FAIL $1: expected '$4', got '$out' (exit $code)"
  fi
}

case_run "a successful fetch uses main"            0 "whatever"                        main
case_run "bootstrap: main has no guard yet"        1 "gh: Not Found (HTTP 404)"        head
case_run "a rate limit fails closed"               1 "gh: API rate limit exceeded (HTTP 403)" ""
case_run "a server error fails closed"             1 "gh: Server Error (HTTP 500)"     ""
case_run "a network failure fails closed"          1 "dial tcp: connection refused"    ""
case_run "empty stderr fails closed"               1 ""                                ""

printf '\n%s passed, %s failed\n' "$pass" "$fail"
[ "$fail" = 0 ]
