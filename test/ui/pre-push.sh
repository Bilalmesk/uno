#!/usr/bin/env bash
# The checks that have each cost a round, in the order they cost the least.
#
#   bash test/ui/pre-push.sh
#
# 1. Every test/ui/*.js is named by run-all.sh. A harness nothing runs is worse
#    than no harness: it reads as coverage.
# 2. No workflow expression opens with a doubled brace. YAML says yes to one;
#    GitHub then refuses the file with no jobs and nothing to read.
# 3. No tracked symlink points outside the repository. A link into /tmp reached
#    main once and broke every clone without that directory.
# 4. Every string the page translates has an Arabic entry.
# 5. Settings still reads Arabic when the window does, at both widths, which is
#    the check that refuses a new row with no translation.
#
# Run it from the repository root before a push. It exits non-zero on the first
# category that fails and says which file and why.
set -u
fail=0
note() { printf '%s\n' "$*" >&2; }

if [ ! -f test/ui/run-all.sh ]; then
  note "run this from the repository root"
  exit 2
fi

# 1. Registration.
while IFS= read -r candidate; do
  [ -e "$candidate" ] || continue
  name=$(basename "$candidate")
  case "$name" in
    shoot-docs.js|site-screenshots.js|unread-boundary.js|overflow.js|css-recalc-cost.js|player-cost.js|pre-push.sh) continue ;;
    # Shared fixture modules: required by the cases that use them, and not
    # harnesses themselves. The same two names are skipped in run-all.sh.
    fixture-accounts.js|fixture-accounts-ids.js) continue ;;
  esac
  if ! grep -q "test/ui/$name" test/ui/run-all.sh; then
    note "test/ui/$name has no line in test/ui/run-all.sh, so nothing runs it"
    fail=1
  fi
done <<< "$(ls test/ui/*.js 2>/dev/null)"

# 2. Links that leave the repository. With BASE_REF set - CI does that - only
#    the links this branch adds are judged, so a link that is already on main
#    cannot block every pull request until it is removed on its own.
link_escapes() {
  case "$1" in
    /*|../*|*/../*) return 0 ;;
  esac
  return 1
}
if [ -n "${BASE_REF-}" ] && git rev-parse --verify --quiet "$BASE_REF" >/dev/null; then
  while IFS= read -r path; do
    [ -n "$path" ] || continue
    mode=$(git ls-tree "$BASE_REF" -- "$path" | awk '{print $1}')
    [ "$mode" = "120000" ] && continue
    now=$(git ls-tree HEAD -- "$path" | awk '{print $1}')
    [ "$now" = "120000" ] || continue
    target=$(git cat-file -p "HEAD:$path" 2>/dev/null || true)
    if link_escapes "$target"; then
      note "this branch adds a link $path that points at $target, outside the repository"
      fail=1
    fi
  done <<< "$(git diff --name-only --diff-filter=A "$BASE_REF"...HEAD)"
else
  while IFS= read -r row; do
    [ -n "$row" ] || continue
    mode=$(printf '%s' "$row" | awk '{print $1}')
    path=$(printf '%s' "$row" | awk '{print $4}')
    [ "$mode" = "120000" ] || continue
    target=$(git cat-file -p "HEAD:$path" 2>/dev/null || true)
    if link_escapes "$target"; then
      note "tracked link $path points at $target, which is outside the repository"
      fail=1
    fi
  done <<< "$(git ls-tree -r HEAD)"
fi

# 2. Workflow expressions. YAML reads `${{{{ x }}}}` as an ordinary string and
#    says yes; GitHub then refuses the whole file at workflow-parse time, with no
#    jobs and no log to read. Six files went in that way once. A parse that
#    cannot see what it parses is not a check, so the expression is read as text
#    here, and actionlint is used instead wherever it exists.
if [ -d .github/workflows ]; then
  if command -v actionlint >/dev/null 2>&1; then
    if ! actionlint -no-color .github/workflows/*.yml >/tmp/pre-push-actionlint.log 2>&1; then
      note "actionlint refused a workflow file; see /tmp/pre-push-actionlint.log"
      fail=1
    fi
  else
    for wf in .github/workflows/*.yml; do
      [ -e "$wf" ] || continue
      while IFS= read -r row; do
        [ -n "$row" ] || continue
        note "$wf:${row%%:*} opens an expression with a doubled brace: $(printf '%s' "${row#*:}" | sed 's/^[[:space:]]*//' | cut -c1-90)"
        fail=1
      done <<< "$(grep -n '\${{[[:space:]]*{' "$wf" || true)"
      while IFS= read -r row; do
        [ -n "$row" ] || continue
        note "$wf:${row%%:*} has an expression that never closes on its line"
        fail=1
      done <<< "$(grep -n '\${{' "$wf" | grep -v '}}' || true)"
    done
  fi
fi

# 3. Arabic entries.
if [ -f web/static/app.js ]; then
  node test/ui/arabic-strings.js >/dev/null || {
    note "an Arabic entry is missing; run: node test/ui/arabic-strings.js"
    fail=1
  }
fi

# 5. Settings under Arabic, at both widths.
if [ "${SKIP_SETTINGS_LAYOUT-}" != "1" ]; then
  chrome=${CHROME_PATH:-/usr/bin/google-chrome}
  if [ ! -f "$chrome" ] || [ ! -x "$chrome" ]; then
    note "Set CHROME_PATH to an executable Chrome browser to run the Settings-in-Arabic check"
    fail=1
  elif [ ! -f test/ui/stub.py ]; then
    note "The Settings-in-Arabic check requires test/ui/stub.py"
    fail=1
  else
    port=${PRE_PUSH_PORT:-8999}
    ready=$(mktemp)
    rm -f "$ready"
    UNO_UI_FIXTURE_READY="$ready" python3 test/ui/stub.py "$port" app >/tmp/pre-push-stub.log 2>&1 &
    stub=$!
    for _ in $(seq 1 40); do [ -f "$ready" ] && break; sleep 0.25; done
    if [ -f "$ready" ]; then
      # A harness that cannot start is not a harness that failed: say which.
      if ! node -e "require.resolve('puppeteer-core', { paths: ['test/ui', '.'] })" >/dev/null 2>&1; then
        note "the Settings-in-Arabic check needs puppeteer-core, which is not installed here: install it, then run this again"
        fail=1
      elif ! node test/ui/settings-layout.js "http://127.0.0.1:$port/#peer=user:1" >/dev/null; then
        note "Settings does not read Arabic, or overflows: run node test/ui/settings-layout.js against the stub"
        fail=1
      fi
    else
      note "the fixture for the Settings check did not start; see /tmp/pre-push-stub.log"
      fail=1
    fi
    kill "$stub" 2>/dev/null || true
    wait "$stub" 2>/dev/null || true
    rm -f "$ready"
  fi
fi

if [ "$fail" -eq 0 ]; then
  # Say what ran, not what the script can do: a line claiming the browser check
  # when it was skipped is the same lie as a green suite over a file nothing runs.
  if [ "${SKIP_SETTINGS_LAYOUT-}" = "1" ]; then
    echo "pre-push: registration, workflow expressions, tracked links and Arabic entries pass; the Settings-in-Arabic check was skipped"
  else
    echo "pre-push: registration, workflow expressions, tracked links, Arabic entries and Settings in Arabic pass"
  fi
fi
exit "$fail"
