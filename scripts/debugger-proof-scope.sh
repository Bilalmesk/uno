#!/usr/bin/env bash
# Print false ONLY for a proven docs-only PR. All other cases need the shipped
# binary debugger check, including tags/main/dispatch and unreadable diffs.
set -uo pipefail
event=${1:-}
base=${2:-}
need() { printf '%s\n' true; exit 0; }
[[ "$event" == pull_request && "$base" =~ ^[0-9a-f]{40}$ ]] || need
git cat-file -e "${base}^{commit}" 2>/dev/null || need
paths="$(mktemp)" || need
trap 'rm -f "$paths"' EXIT
# No grep -q pipeline: it can SIGPIPE git after an early match, and a failed
# diff must never be interpreted as an empty one. Disable rename collapsing
# so both old and new paths are checked. NUL is safe for every Git filename.
if ! git diff --no-ext-diff --no-renames --name-only -z "$base" HEAD >"$paths"; then
  need
fi
while :; do
  path=
  if ! IFS= read -r -d '' path; then
    [[ -z "$path" ]] || need # incomplete/truncated final record
    break
  fi
  case "$path" in
    README.md|docs/*.md)
      [[ "$path" =~ ^[A-Za-z0-9_./-]+$ ]] || need
      ;;
    *) need ;;
  esac
done <"$paths"
printf '%s\n' false
