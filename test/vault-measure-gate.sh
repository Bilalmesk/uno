#!/usr/bin/env bash
# A green result requires both the real command's successful exit and exactly
# one well-formed budget verdict emitted by the measurement test.
set -euo pipefail
log=$1
shift
"$@" | tee "$log"
# Match any test-emitted BUDGET verdict first, then validate the unique line.
# This rejects contradictory or malformed extra verdicts too.
mapfile -t verdicts < <(grep -E '^[[:space:]]+scan_measure_20k_test\.go:[0-9]+:[[:space:]]+BUDGET([[:space:]]|$)' "$log" || true)
if [[ ${#verdicts[@]} -ne 1 ]]; then
  echo "expected exactly one emitted Vault budget verdict" >&2
  exit 1
fi
if ! [[ "${verdicts[0]}" =~ ^[[:space:]]+scan_measure_20k_test\.go:[0-9]+:[[:space:]]+BUDGET[[:space:]]measured=[0-9]+\.[0-9]+s[[:space:]]budget=240s[[:space:]]fits=true[[:space:]]headroom=[0-9]+\.[0-9]+s[[:space:]]dominant_cost=(pacing|store[[:space:]]rows|network[[:space:]]\(stubbed\))$ ]]; then
  echo "Vault budget did not pass or was malformed" >&2
  exit 1
fi
printf 'Verified: %s\n' "${verdicts[0]}"
