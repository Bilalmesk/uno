#!/usr/bin/env bash
# Both successful command execution and exactly one real, well-formed
# measurement are required. Do not infer success from a trailing log marker.
set -euo pipefail
log=$1
shift
"$@" | tee "$log"
mapfile -t verdicts < <(grep -E '^[[:space:]]+upsert_measure_test\.go:[0-9]+:[[:space:]]+UPSERT_COST([[:space:]]|$)' "$log" || true)
if [[ ${#verdicts[@]} -ne 1 ]]; then
  echo "expected exactly one emitted upsert cost verdict" >&2
  exit 1
fi
if ! [[ "${verdicts[0]}" =~ ^[[:space:]]+upsert_measure_test\.go:[0-9]+:[[:space:]]+UPSERT_COST[[:space:]]ratio=([0-9]+\.[0-9])[[:space:]]cost=[^[:space:]]+[[:space:]]floor=[^[:space:]]+[[:space:]]go=go[^[:space:]]+[[:space:]][[:alnum:]_]+/[[:alnum:]_]+$ ]]; then
  echo "malformed upsert cost verdict" >&2
  exit 1
fi
ratio=${BASH_REMATCH[1]}
# 40x is the existing gross-regression threshold, not a comparative benchmark.
if ! awk -v r="$ratio" 'BEGIN { exit !(r > 0 && r <= 40) }'; then
  echo "invalid or over-budget upsert cost ratio: $ratio" >&2
  exit 1
fi
printf 'Verified: %s\n' "${verdicts[0]}"
