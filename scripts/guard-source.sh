#!/usr/bin/env bash
# Which copy of the guard may be used: the one on main, or this pull request's.
#
# The guard and its tests are read from main so a pull request cannot edit the
# check that is judging it. The single exception is the bootstrap: the pull
# request that first adds the guard runs before main has it, and 404 from the
# contents API is the only thing that means "not there yet".
#
# Everything else - a rate limit, a 500, a dropped connection - fails closed.
# A guard that turns green when GitHub hiccups is a guard that will one day
# bless a head that never built, and the failure would look like a mystery merge
# rather than a bug.
#
# Usage: guard-source.sh <exit code of the fetch> <file holding its stderr>
# Prints "main" or "head"; exits 1 with the reason when neither is allowed.
set -uo pipefail
code=${1:?fetch exit code}
err=${2:?file holding the fetch stderr}
if [ "$code" = 0 ]; then
  echo main
  exit 0
fi
if grep -q "HTTP 404" "$err" 2>/dev/null; then
  echo head
  exit 0
fi
echo "the guard could not be read from main and it is not missing: $(head -3 "$err" 2>/dev/null)" >&2
exit 1
