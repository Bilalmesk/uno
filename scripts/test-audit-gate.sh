#!/usr/bin/env bash
# Proves where the advisory check sits.
#
# The gate has two halves and both are load-bearing:
#   1. `windows` must NOT wait for `audit`. Waiting cost the release chain 275 s
#      in run 51431544033, because the advisory job installs cargo-audit before
#      it says anything.
#   2. `manifest` and `publish` must wait for `audit`. That is what stops a
#      vulnerable dependency from reaching a manifest or a release.
#
# A comment cannot hold that; this can. Run with --self-test to prove the check
# still fails when the edge comes back.
set -euo pipefail

workflow="${1:-.github/workflows/build.yml}"
status=0

job_block() {
  # the lines of one top-level job, from its key to the next job key
  awk -v want="$1" '
    /^  [A-Za-z0-9_-]+:[ ]*$/ {
      name = $0; sub(/^  /, "", name); sub(/:[ ]*$/, "", name)
      inside = (name == want)
    }
    inside { print }
  ' "$workflow"
}

needs_has() {
  local block
  block="$(job_block "$1")"
  # A here-string, not a pipe: grep -q closing a pipe early makes awk die of
  # SIGPIPE, and under pipefail that reads as "no match" on the run that matched.
  grep -Eq "^[[:space:]]*needs:[[:space:]]*.*\b$2\b" <<<"$block"
}

if needs_has windows audit; then
  echo "FAIL: the Windows build waits for the advisory check again; the release chain pays for it before it can start"
  status=1
fi
for job in manifest publish; do
  if ! needs_has "$job" audit; then
    echo "FAIL: '$job' does not require the advisory check, so a known advisory could reach a release"
    status=1
  fi
done

if [ "${2:-}" = "--self-test" ] || [ "${1:-}" = "--self-test" ]; then
  tmp="$(mktemp)"
  trap 'rm -f "$tmp"' EXIT
  # Put the edge back the way it was and prove this script notices.
  awk '
    /^  windows:[ ]*$/ { win = 1 }
    win && /^[[:space:]]*needs:[[:space:]]*\[shell\][[:space:]]*$/ { print "    needs: [shell, audit]"; next }
    /^  [A-Za-z0-9_-]+:[ ]*$/ && !/^  windows:[ ]*$/ { win = 0 }
    { print }
  ' "$workflow" > "$tmp"
  if bash "$0" "$tmp" >/dev/null 2>&1; then
    echo "FAIL: the self-test put the advisory edge back on the Windows build and this check still passed"
    status=1
  fi
fi

if [ "$status" -eq 0 ]; then
  echo "OK: the advisory check gates the manifest and the publish, and not the Windows build"
fi
exit "$status"
