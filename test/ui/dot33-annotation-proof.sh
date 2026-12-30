#!/usr/bin/env bash
set -u
# Load only the exact candidate helpers. No runner setup, process killing, swap,
# fixtures, network, or protected workflow changes.
fragment=$(mktemp)
fixture_dir=$(mktemp -d)
trap 'rm -f "$fragment"; rm -rf "$fixture_dir"' EXIT
sed -n '/^escape_annotation_data() {/,/^# Readiness comes from our child/{ /^# Readiness comes from our child/d; p; }' "${1:-test/ui/run-all.sh}" >"$fragment"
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
    killed:1) printf '%s\n' 'FAIL first attempt' | tee -a "$out"; return 1 ;;
    killed:2) printf '%s\n' 'FAIL early assertion' 'starting next case' | tee -a "$out"; return 137 ;;
    fallback:1) printf '%s\n' 'FAIL first attempt' | tee -a "$out"; return 1 ;;
    fallback:2) printf '%s\n' 'ordinary output' 'last progress' | tee -a "$out"; return 3 ;;
    single:1) printf '%s\n' 'PASS first try' | tee -a "$out"; return 0 ;;
    *) echo 'unexpected scenario/attempt' >&2; return 99 ;;
  esac
}
check() { if ! "$@"; then echo "PROOF ASSERTION FAILED: $*" >&2; exit 1; fi; }
run_case() {
  scenario=$1; attempt=0; fail=0
  run_harness node 'case:comma,percent%.js' >"$fixture_dir/result"
  echo "--- $scenario, attempts=$attempt aggregate_fail=$fail"
  sed 's/^::error /synthetic annotation: /' "$fixture_dir/result"
  if [ "$scenario" = single ]; then check test "$attempt" -eq 1; else check test "$attempt" -eq 2; fi
  check test ! -e "$fixture_dir/harness.$$.1.log"
  check test ! -e "$fixture_dir/harness.$$.2.log"
}
run_case silent
check test "$fail" -eq 1
check grep -Fq 'harness verdict: failed - killed at the 180s bound (timeout)' "$fixture_dir/result"
check grep -Fq '::error title=harness case%3Acomma%2Cpercent%25.js last output::nothing was printed' "$fixture_dir/result"
run_case literal
check test "$fail" -eq 1
check grep -Fq 'harness verdict: failed - failed (exit 7)' "$fixture_dir/result"
check grep -Fq '::error title=harness case%3Acomma%2Cpercent%25.js failing case::FAIL literal %250A: value, next%0Dline' "$fixture_dir/result"
check test "$(escape_annotation_data $'a%0A\nb\r')" = 'a%250A%0Ab%0D'
run_case recovery
check test "$fail" -eq 0
check grep -Fq 'harness verdict: passed' "$fixture_dir/result"
if grep -q '^::error ' "$fixture_dir/result"; then exit 1; fi
run_case trailing
check test "$fail" -eq 1
check grep -Fq '::error title=harness case%3Acomma%2Cpercent%25.js failing case::FAIL intended failing case [dummy]' "$fixture_dir/result"
if grep -Fq '::error title=harness case%3Acomma%2Cpercent%25.js last output::ok' "$fixture_dir/result"; then exit 1; fi
run_case killed
check test "$fail" -eq 1
check grep -Fq 'harness verdict: failed - killed after the 180s bound (timeout -k SIGKILL)' "$fixture_dir/result"
check grep -Fq '::error title=harness case%3Acomma%2Cpercent%25.js last output::starting next case' "$fixture_dir/result"
run_case fallback
check test "$fail" -eq 1
check grep -Fq '::error title=harness case%3Acomma%2Cpercent%25.js last output::last progress' "$fixture_dir/result"
run_case single
check test "$fail" -eq 0
if grep -q '^::error ' "$fixture_dir/result"; then exit 1; fi
echo 'PASS all seven exact helper cases; both attempt paths cleaned'
