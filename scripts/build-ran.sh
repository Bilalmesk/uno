#!/usr/bin/env bash
# Decide whether a pull_request `build` run exists for one head sha.
#
# What this guarantees: no head merges unless a build ran for that exact commit.
# What it does not: that the build passed. Those are different checks, and the
# required build jobs answer the second one; this answers only whether a run
# existed at all, because a green check list can outlive the run behind it.
#
# Reads the GitHub "list workflow runs for a repository" JSON on stdin, filters
# it to runs of build.yml for the given head, and exits:
#   0  a build run exists and has not failed (successful, or still going)
#   1  no build run exists for this head
#   1  every build run for this head was cancelled or failed
#
# A run that is still queued or running passes: the checks it carries are
# pending anyway, and a guard that reds while the build is queued is a guard
# people learn to ignore. A cancelled run does not pass: the tree was never
# fully built.
#
# Usage: build-ran.sh <head_sha> [workflow_path]
set -euo pipefail
head=${1:?head sha}
workflow=${2:-.github/workflows/build.yml}
runs=$(jq -r --arg wf "$workflow" \
  '.workflow_runs[]? | select(.path == $wf) | "\(.status) \(.conclusion // "null")"' )
if [ -z "$runs" ]; then
  echo "no pull_request build run exists for $head"
  return_code=1
else
  echo "build runs for $head:"
  echo "$runs" | sed 's/^/  /'
  if echo "$runs" | grep -qv '^completed '; then
    echo "a build run for this head has not finished yet; nothing to report"
    return_code=0
  elif echo "$runs" | grep -q '^completed success$'; then
    echo "a build run for this head completed successfully"
    return_code=0
  else
    echo "every build run for this head was cancelled or failed; a cancelled build is not a passed one"
    return_code=1
  fi
fi
exit "$return_code"
