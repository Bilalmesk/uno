#!/usr/bin/env bash
set -u
# Load only the exact candidate helpers. No runner setup, process killing, swap,
# fixtures, network, or protected workflow changes.
fragment=$(mktemp)
fixture_dir=$(mktemp -d)
trap 'rm -f "$fragment"; rm -rf "$fixture_dir"' EXIT
sed -n '/^escape_annotation_data() {/,/^# Readiness comes from our child/{ /^# Readiness comes from our child/d; p; }' test/ui/run-all.sh >"$fragment"
bash -n "$fragment"
source "$fragment"
pkill() { return 0; }
# Simulate exit/output of the bounded child, keeping actual product verdict,
# annotation, cleanup and selection code intact.
attempt=0
scenario=
run_bounded() {
  local out=$1
  attempt=$((attempt+1))
  case "$scenario:$attempt" in
    silent:1) printf '%s\n' 'PASS previous attempt' | tee -a "$out"; return 1 ;;
    silent:2) : >"$out"; return 124 ;;
    trailing:1) printf '%s\n' 'FAIL first attempt only' | tee -a "$out"; return 1 ;;
    trailing:2) printf '%s\n' 'FAIL intended failing case [dummy]' 'ok   following successful case' 'FAILED: 1/2' | tee -a "$out"; return 1 ;;
    literal:1) printf '%s\n' 'FAIL first attempt' | tee -a "$out"; return 1 ;;
    literal:2) printf 'FAIL literal %%0A: value, next\rline\n' | tee -a "$out"; return 7 ;;
    recovery:1) printf '%s\n' 'FAIL first attempt' | tee -a "$out"; return 1 ;;
    recovery:2) printf '%s\n' 'PASS recovered' | tee -a "$out"; return 0 ;;
    *) echo 'unexpected scenario/attempt' >&2; return 99 ;;
  esac
}
check() { if ! "$@"; then echo "PROOF ASSERTION FAILED: $*" >&2; exit 1; fi; }
run_case() {
  scenario=$1; attempt=0; fail=0
  run_harness node 'case:comma,percent%.js' >"$fixture_dir/result"
  echo "--- $scenario, attempts=$attempt aggregate_fail=$fail"
  cat "$fixture_dir/result"
  check test "$attempt" -eq 2
  if [ -e "$fixture_dir/harness.$$.1.log" ]; then
    echo "CONFIRMED RED: first attempt capture left behind after $scenario"
    # Keep separately evaluated scenarios independent, not using stale files.
    rm -f "$fixture_dir/harness.$$.1.log"
  fi
  check test ! -e "$fixture_dir/harness.$$.2.log"
}
run_case silent
check test "$fail" -eq 1
check grep -Fq 'harness verdict: failed - killed at the 180s bound (timeout)' "$fixture_dir/result"
check grep -Fq '::error title=harness case%3Acomma%2Cpercent%25.js last output::nothing was printed' "$fixture_dir/result"
run_case literal
check test "$fail" -eq 1
check grep -Fq 'harness verdict: failed - failed (exit 7)' "$fixture_dir/result"
check grep -Fq '::error title=harness case%3Acomma%2Cpercent%25.js last output::FAIL literal %250A: value, next%0Dline' "$fixture_dir/result"
check test "$(escape_annotation_data $'a%0A\nb\r')" = 'a%250A%0Ab%0D'
run_case recovery
check test "$fail" -eq 0
check grep -Fq 'harness verdict: passed' "$fixture_dir/result"
if grep -q '^::error ' "$fixture_dir/result"; then exit 1; fi
run_case trailing
check test "$fail" -eq 1
# Review expects the diagnostic for an assertion failure to cite the actual
# explicit failure rather than the next passing case in a buffered report.
if grep -Fq '::error title=harness case%3Acomma%2Cpercent%25.js last output::FAIL intended failing case [dummy]' "$fixture_dir/result"; then
  echo 'UNEXPECTED GREEN: actual failure was selected; review updated behavior'
  exit 1
fi
check grep -Fq '::error title=harness case%3Acomma%2Cpercent%25.js last output::ok   following successful case' "$fixture_dir/result"
echo 'CONFIRMED EXPECTED RED: explicit failure displaced by later success; aggregate failure intact'
