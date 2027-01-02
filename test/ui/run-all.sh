#!/usr/bin/env bash
# Runs every interface harness. A green build should mean the interface was
# exercised, not just compiled.
#
# `set -u` and nothing else: no -e, no ERR trap. run_harness reads run_bounded's
# status as `run_bounded "$out" "$@"; code=$?` at both call sites, which under
# -e would abort the whole run at the first red harness instead of retrying it.
# If -e is ever added, both sites become
# `if run_bounded "$out" "$@"; then code=0; else code=$?; fi`.
set -u
cd "$(dirname "$0")/../.." || exit 1

# The public command always checks its fixture launcher before starting a browser.
# Only the test's stripped scratch copy may run as a child without recursing.
if [ "$#" -eq 0 ]; then
  # A new harness is not done until this file names it. Two landed and were never
  # run - #438's and the message search's - and both looked green for the only
  # reason that matters: nothing executed them. The three files skipped here are
  # not harnesses: two capture pictures for the site, and one is a function the
  # page-side harnesses load.
  for candidate in test/ui/*.js; do
    # The fixture runner copies this script into a scratch directory that has no
    # harnesses beside it, and runs it there with no arguments. An unmatched glob
    # is the literal pattern, which is not a harness and is not an omission.
    [ -e "$candidate" ] || continue
    name=$(basename "$candidate")
    case "$name" in
      shoot-docs.js|site-screenshots.js|unread-boundary.js|overflow.js|css-recalc-cost.js|player-cost.js) continue ;;
    esac
    if ! grep -q "test/ui/$name" "$0"; then
      echo "test/ui/$name is a harness this script never runs" >&2
      exit 1
    fi
  done
  python3 test/ui/test_fixture_runner.py || exit 1
elif [ "$#" -ne 1 ] || [ "$1" != "--fixture-runner-child" ] ||
     [ -e test/ui/test_fixture_runner.py ] || [ -L test/ui/test_fixture_runner.py ]; then
  echo "run-all.sh takes no arguments in a checkout" >&2
  exit 2
fi

# Install inside test/ui so Node resolves the browser driver from its checked-in lock.
# A broken lock must fail the run before launching any harness.
npm ci --prefix test/ui --no-audit --no-fund || exit 1

# Sharding: a shard runs every SHARD_COUNT-th registered harness, starting at
# SHARD_INDEX. Defaults keep the script exactly as it was (one shard, all of
# it). PORT_BASE moves every fixture port, so two shards can share one machine
# without fighting over 8901-8943; on separate runners it can stay 0.
shard_index=${SHARD_INDEX:-0}
shard_count=${SHARD_COUNT:-1}
port_base=${PORT_BASE:-0}
if (( shard_count < 1 )) || (( shard_index < 0 )) || (( shard_index >= shard_count )); then
  echo "SHARD_INDEX/SHARD_COUNT are not a valid split" >&2
  exit 2
fi

# Chrome's video decoder can spike past the runner's memory during playback,
# and the OOM killer takes the whole job mid-harness with nothing printed.
# Swap absorbs the spike; the runner user has passwordless sudo. Say what the
# setup achieved: a silently failed swapoff looks exactly like a silent kill.
#
# The setup is bounded the way a harness is. `fallocate` and `swapon` can block
# on a full or slow disk, and an unbounded step before the first harness looks
# exactly like a shard still working: nothing printed, nothing ended.
#
# A bound that reports every failure as a timeout says nothing useful, so the
# three outcomes are separated by the status the bound returns: 124 is timeout's
# own, 137 is its SIGKILL after the grace period, and anything else is the setup
# itself failing with its own code. Each prints its own line and the run
# continues without swap - a runner without swap still runs the harnesses, it
# only loses the memory cushion.
# The setup is bounded the way a harness is, and its three outcomes are marked out
# so test/ui/swap-setup.js can run this exact code against disposable fixtures -
# the fixture extracts the marked block rather than restating it, so there is one
# copy of the logic and the proof cannot drift from what runs.
#
# A bound that reports every failure as a timeout says nothing useful, so the
# outcomes are separated by the status the bound returns: 124 is timeout's own,
# 137 is its SIGKILL after the grace period, and anything else is the setup
# failing with its own code and its own last line.
# >>> swap-setup
setup_swap() {
  local sudo_cmd=${SUDO:-sudo}
  local file=${SWAPFILE:-/swapfile}
  local bound=${SWAP_BOUND:-120}
  local log status listing listed=0 removed=0
  # A file that is already there is not ours: it may be a previous run's or someone
  # else's data, and mkswap on it would destroy what is in it. Say so, leave it, and
  # run without swap.
  if [ -e "$file" ]; then
    echo "a file already exists at $file; leaving it alone and running without swap" >&2
    return 0
  fi
  log=$(mktemp)
  listing=$(mktemp)
  setsid timeout -k 10 "$bound" bash -c "
    $sudo_cmd fallocate -l 4G $file && $sudo_cmd chmod 600 $file &&
      $sudo_cmd mkswap $file && $sudo_cmd swapon $file
  " >"$log" 2>&1
  status=$?
  if [ "$status" -eq 0 ]; then
    cat "$log"
  elif [ "$status" -eq 124 ] || [ "$status" -eq 137 ]; then
    echo "the swap setup did not finish within its ${bound}s bound (exit $status); running without it" >&2
  else
    echo "the swap setup failed (exit $status); running without it" >&2
    echo "its last line was: $(tail -n 1 "$log")" >&2
  fi
  # Is the swap on? Three answers, not two: listed, not listed, and the list could
  # not be read. The listing is bounded like everything else, and a listing that
  # did not finish or did not succeed is not evidence that the file is unused.
  if setsid timeout -k 5 15 "$sudo_cmd" swapon --show=NAME --noheadings >"$listing" 2>/dev/null; then
    if grep -qx "$file" "$listing"; then listed=1; fi
    # Only a file this call created, and only once the list says it is not in use,
    # is removed - and only after swapoff has confirmed the deactivation.
    if [ "$listed" -eq 0 ]; then
      if setsid timeout -k 5 30 "$sudo_cmd" swapoff "$file" >/dev/null 2>&1; then
        if setsid timeout -k 5 30 "$sudo_cmd" rm -f "$file" >/dev/null 2>&1; then
          removed=1
        else
          echo "swapoff of $file finished but the file could not be removed" >&2
        fi
      else
        echo "swapoff of $file did not finish or failed; leaving the file in place" >&2
      fi
    fi
  else
    echo "the swap list could not be read or did not finish; leaving $file in place rather than removing a swap that may be in use" >&2
  fi
  if [ "$removed" -eq 1 ]; then
    echo "the swap setup left nothing behind" >&2
  fi
  rm -f "$log" "$listing"
  return 0
}
# <<< swap-setup
setup_swap
free -h
fail=0

# GitHub's workflow commands are line-based and percent-encoded: a % begins an
# escape, a carriage return or newline ends the command, and a title ends at the
# first colon or comma. A case line can carry all of them - a JSON payload with a
# percentage, a multi-line detail - so both parts are encoded before they are
# printed.
escape_annotation_data() {
  local s=$1
  s=${s//'%'/'%25'}
  s=${s//$'\r'/'%0D'}
  s=${s//$'\n'/'%0A'}
  printf '%s' "$s"
}
escape_annotation_title() {
  local s
  s=$(escape_annotation_data "$1")
  s=${s//':'/'%3A'}
  s=${s//','/'%2C'}
  printf '%s' "$s"
}

# One bounded run of one harness: echoed to the step log as before, and kept
# so a failure can name the case it died on.
run_bounded() {
  local out=$1; shift
  TMPDIR="$fixture_dir" setsid timeout -k 10 180 "$@" 2>&1 | tee -a "$out"
  return "${PIPESTATUS[0]}"
}
# Puppeteer creates each temporary profile under TMPDIR. A machine can run
# several shards, so never stop headless browsers belonging to another run.
stop_harness_browsers() {
  local profile="--user-data-dir=$fixture_dir/puppeteer_dev_" pid
  compgen -G "$fixture_dir/puppeteer_dev_*" >/dev/null || return 0
  while read -r pid; do
    [[ -r /proc/$pid/cmdline ]] || continue
    if grep -zFq -- "$profile" "/proc/$pid/cmdline" 2>/dev/null; then
      kill -TERM "$pid" 2>/dev/null || true
    fi
  done < <(pgrep -u "$UID" -x 'chrome|chromium|chrome-headless' || true)
}
run_harness() {
  # The arguments are printed as they are, and one of them is a harness mode
  # named "fail": a reader took that for the verdict once already, so the verdict
  # gets a line of its own that cannot be confused with an argument.
  echo "--- $*"
  local verdict=passed
  # One file per attempt. Both attempts used to append to one file, so the last
  # line of a failing retry could be the first attempt's PASS - an annotation
  # naming the wrong case, or a PASS that displaced a real FAIL.
  local first_out="$fixture_dir/harness.$$.1.log"
  local retry_out="$fixture_dir/harness.$$.2.log"
  local out=$first_out
  local code=0 reason=passed last_case= case_label="last output"
  # A harness whose Chrome does not exit leaves an orphan renderer holding
  # hundreds of MB; ~55 launches later the runner runs out of memory and the
  # OOM killer takes the whole job mid-harness, with no FAILED line anywhere.
  # Each harness is bounded in time and the leftovers are reaped afterwards,
  # so one wedged run costs its own verdict, not the whole report.
  # -k 10: if the harness ignores SIGTERM, SIGKILL follows ten seconds later.
  # setsid: the harness gets its own process group, so whatever kills the
  # wedged group (the evidence is a harness SIGKILLed while this script's own
  # next echo never appeared) cannot take this script down with it.
  # A single retry follows on the cleaned slate, matching the close probe's
  # answer to the same class of runner flake.
  run_bounded "$out" "$@"; code=$?
  if [ "$code" -ne 0 ]; then
    stop_harness_browsers
    echo "retrying once: $*"
    run_bounded "$retry_out" "$@"; code=$?
    if [ "$code" -ne 0 ]; then fail=1; verdict=failed; echo "FAILED: $*"; fi
    # The attempt that decided the verdict is the one whose output names it.
    out=$retry_out
  fi
  stop_harness_browsers
  # `timeout` answers 124 when its 180s bound expired, and 137 when the -k 10
  # follow-up SIGKILL is what ended the harness. A killed case is not a failed
  # case: it never reached its own assertion, so it prints no failure of its
  # own, and without this line a red here reads as "exit code 1" with no case.
  case "$code" in
    0) reason= ;;
    124) reason="killed at the 180s bound (timeout)" ;;
    137) reason="killed after the 180s bound (timeout -k SIGKILL)" ;;
    *) reason="failed (exit $code)" ;;
  esac
  echo "harness verdict: $verdict${reason:+ - $reason}"
  if [ "$verdict" != passed ]; then
    # Harnesses announce a case as PASS/FAIL, or ok/FAIL with a detail. Anything
    # else is the last thing printed before it died.
    if [ "$code" -eq 124 ] || [ "$code" -eq 137 ]; then
      # A killed harness never reached an assertion, so the last line it printed
      # is the only statement about what it was doing.
      last_case=$(grep -av '^[[:space:]]*$' "$out" 2>/dev/null | tail -1)
    else
      # The case that failed, not the last case that ran: a harness can print a
      # failure and then print ok, and naming the ok line sends the reader to a
      # case that passed. Only when no line says FAIL is the last output used,
      # and then it is described as the last output rather than the failing case.
      last_case=$(grep -aE '^FAIL[[:space:]]' "$out" 2>/dev/null | tail -1)
      if [ -n "$last_case" ]; then case_label="failing case"; else
        last_case=$(grep -av '^[[:space:]]*$' "$out" 2>/dev/null | tail -1)
      fi
    fi
    echo "last case started: ${last_case:-nothing was printed}"
    # A workflow command, not just a log line. GitHub turns ::error:: on stdout
    # into a run annotation, and the annotation is readable where the job log is
    # not: a red run then names its own failing case to anyone who opens it,
    # without touching a workflow file. The harness and its arguments are in the
    # title, the case it died on is the body.
    local name=harness a
    for a in "$@"; do case "$a" in *.js) name=${a##*/} ;; esac; done
    printf '::error title=%s::%s\n' \
      "$(escape_annotation_title "harness $name $case_label")" \
      "$(escape_annotation_data "${last_case:-nothing was printed}")"
    echo "----- last lines from $* -----"
    tail -15 "$out" 2>/dev/null
    echo "----- end of $* -----"
  fi
  rm -f "$first_out" "$retry_out"
}
# Readiness comes from our child after it binds, not an HTTP response from
# whichever process happens to be listening. Keep it as this shell's own job.
fixture_dir=$(mktemp -d "${TMPDIR:-/tmp}/uno-ui.XXXXXXXX") || exit 1
fixture_pid=
fixture_job=
fixture_next=0
owned_fixture_job() {
  local row listing spec
  local job_row='^\[([0-9]+)\][+ -]?[[:blank:]]+([0-9]+)[[:blank:]]'
  [ -n "$fixture_pid" ] || return 1
  # Only live jobs in this shell. Giving jobs a specific %job would bypass
  # the running/stopped filters; inspect each long listing row instead.
  listing=$(jobs -lr; jobs -ls)
  while IFS= read -r row; do
    if [[ $row =~ $job_row ]] && [ "${BASH_REMATCH[2]}" = "$fixture_pid" ]; then
      spec=%${BASH_REMATCH[1]}
      if [ -z "$fixture_job" ] || [ "$spec" = "$fixture_job" ]; then
        printf '%s\n' "$spec"
        return 0
      fi
    fi
  done <<< "$listing"
  return 1
}
reap_fixture() {
  local job
  if job=$(owned_fixture_job); then
    fixture_job=$job
    # Never signal a bare PID: the child may have exited since its receipt.
    kill -TERM -- "$job" 2>/dev/null || true
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      owned_fixture_job >/dev/null || break
      sleep 0.1
    done
    if owned_fixture_job >/dev/null; then
      kill -KILL -- "$job" 2>/dev/null || true
    fi
    wait "$job" 2>/dev/null || true
  fi
  fixture_pid=
  fixture_job=
}
cleanup() {
  reap_fixture
  rm -rf -- "$fixture_dir"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

launch_fixture() {
  local port=$1 mode=${2:-app} receipt deadline
  fixture_next=$((fixture_next + 1))
  local ready=$fixture_dir/$fixture_next.ready log=$fixture_dir/$fixture_next.log
  UNO_UI_FIXTURE_READY="$ready" python3 test/ui/stub.py "$port" "$mode" >"$log" 2>&1 &
  fixture_pid=$!
  fixture_job=$(owned_fixture_job) || fixture_job=
  deadline=$((SECONDS + 10))
  while [ "$SECONDS" -lt "$deadline" ]; do
    if [ -z "$fixture_job" ] || ! owned_fixture_job >/dev/null; then
      echo "the fixture for port $port exited before binding its own listener" >&2
      cat "$log" >&2
      return 1
    fi
    if [ -f "$ready" ] && IFS= read -r receipt <"$ready" &&
        [ "$receipt" = "$fixture_pid $port" ]; then
      return 0
    fi
    sleep 0.1
  done
  echo "the fixture for port $port did not bind within 10s" >&2
  cat "$log" >&2
  return 1
}

# Register the complete suite before starting a fixture. A group identifies
# one fixture lifetime, even when a later group reuses its port. Group zero
# runs without a shared listener. Keep arguments as arrays, including URL
# fragments and the send harness's optional mode, without re-parsing text.
ports=(0)
modes=(none)
orders=("")
sends=("")
groups=()
argc=()
argv=()
group=0
start_fixture() {
  if (( group != 0 )); then echo "nested fixture on port $1" >&2; return 1; fi
  group=${#ports[@]}
  ports+=("$1")
  modes+=("${2:-app}")
  orders+=("${ORDER-}")
  sends+=("${SEND_MODE-settle}")
}
stop_fixture() {
  if (( group == 0 )); then echo "unmatched fixture stop" >&2; exit 1; fi
  group=0
}
run() {
  groups+=("$group")
  argc+=("$#")
  argv+=("$@")
}

start_fixture 8901 || exit 1
# The setup that ran before this shard, proved against disposable fixtures: success,
# timeout and a plain failure are three outcomes, and every unsuccessful one gives
# the space back. It rides with the first fixture group because a runner whose
# fixture never bound must run no harness at all - this one included.
run node test/ui/swap-setup.js
run node test/ui/test.js http://127.0.0.1:8901/#peer=user:1
run node test/ui/window-close.js http://127.0.0.1:8901/
# Message details: every fact the core holds, a counter Telegram never reported
# left out rather than drawn as a zero, and both languages.
run node test/ui/message-details.js http://127.0.0.1:8901/#peer=user:1
# A quote draws the name and first line the core sent with the page, so it never
# asks for a message the app already holds.
run node test/ui/reply-preview.js http://127.0.0.1:8901/#peer=user:1
# Hiding one message keeps it on this device and asks Telegram nothing.
run node test/ui/hide-message.js http://127.0.0.1:8901/#peer=user:1
run node test/ui/logout-cleanup.js http://127.0.0.1:8901/
run node test/ui/logout-offline.js http://127.0.0.1:8901/#peer=user:1
run node test/ui/login-blocked.js http://127.0.0.1:8901/#peer=user:1
run node test/ui/order.js http://127.0.0.1:8901/#peer=user:1
run node test/ui/scheduled.js http://127.0.0.1:8901/#peer=user:1
run node test/ui/silent-send.js http://127.0.0.1:8901/#peer=user:1
run node test/ui/chat-load.js http://127.0.0.1:8901/#peer=user:1
run node test/ui/desktop-shortcuts.js http://127.0.0.1:8901/#peer=user:1
# The four places the page still behaved like a page - a selection over the
# chrome, a picture lifted out of the window, the engine's focus rectangle, a
# scroll that chained to the document - and the two things they must not break:
# a message still selects and copies, a file dropped from the desktop arrives.
run node test/ui/engine-artefacts.js http://127.0.0.1:8901/#peer=user:1
# Desktop pane resize; narrow layout remains a single reading surface.
run node test/ui/shell-layout.js http://127.0.0.1:8901/#peer=user:1
run node test/ui/sidebar.js http://127.0.0.1:8901/#peer=user:1
run node test/ui/outgoing-call.js http://127.0.0.1:8901/#peer=user:1
run node test/ui/older-history-deletion.js http://127.0.0.1:8901/
run node test/ui/history-cursor.js http://127.0.0.1:8901/
run node test/ui/conversation-window.js http://127.0.0.1:8901/
run node test/ui/draft-navigation.js http://127.0.0.1:8901/
# Draft sync: composer text is stored as the Telegram draft on a slower
# debounce, send and an emptied composer clear it, a refusal is silent.
run node test/ui/draft-sync.js http://127.0.0.1:8901/#peer=user:1
# Draft send order: a refused send keeps the draft, a confirmed send clears it
# only after an in-flight save, and text typed during the send is not wiped.
run node test/ui/draft-send-order.js http://127.0.0.1:8901/#peer=user:1
run node test/ui/chat-empty-states.js http://127.0.0.1:8901/#peer=user:1
run node test/ui/offline-state.js http://127.0.0.1:8901/#peer=user:1
run node test/ui/diagnostics.js http://127.0.0.1:8901/#peer=user:1
run node test/ui/catch-up-notice.js http://127.0.0.1:8901/#peer=user:1
run node test/ui/chat-search.js http://127.0.0.1:8901/#peer=user:1
# A store failure is the server's own: a 5xx is asked twice, a 4xx once, and
# the panel says so without a toast (#486).
run node test/ui/search-store-failure.js http://127.0.0.1:8901/#peer=user:1
run node test/ui/search-generation.js http://127.0.0.1:8901/
# The public half of the search. It answers /api/search/public itself, so it
# runs against the same stub as everything else rather than a port of its own.
run node test/ui/search-world.js http://127.0.0.1:8901/#peer=user:1
run node test/ui/deleted-account.js http://127.0.0.1:8901/
run node test/ui/chat-folders.js http://127.0.0.1:8901/
run node test/ui/folder-presentation.js http://127.0.0.1:8901/
# The row spec for the folder rail: one box, one axis, one label edge, and a row
# whose title is a placeholder still reads as a name (#428).
run node test/ui/folder-rail-rows.js http://127.0.0.1:8901/
run node test/ui/folder-count.js http://127.0.0.1:8901/
run node test/ui/folder-context-menu.js http://127.0.0.1:8901/
run node test/ui/folder-position.js http://127.0.0.1:8901/
run node test/ui/dialog-edits.js http://127.0.0.1:8901/
run node test/ui/bot-intro.js http://127.0.0.1:8901/
run node test/ui/bot-commands.js http://127.0.0.1:8901/
# Every marker on the message list and its rows must match what is on screen: the
# check that makes the class-driven markers a guarantee rather than a convention.
run node test/ui/message-markers.js http://127.0.0.1:8901/
run node test/ui/message-marker-transitions.js http://127.0.0.1:8901/
run node test/ui/service-sentences.js http://127.0.0.1:8901/
run node test/ui/send-wait.js http://127.0.0.1:8901/
run node test/ui/emoji-picker.js http://127.0.0.1:8901/#peer=user:1
run node test/ui/peer-profile.js http://127.0.0.1:8901/
# Profile relationship actions: block/unblock with confirmation, add to
# contacts and report, each through the explicit IPC bridge, confirmed repaint
# and English/compact Arabic.
run node test/ui/peer-actions.js http://127.0.0.1:8901/
# Show peer ID in profile: a local Appearance toggle, off by default, that adds
# the exact numeric peer ID row to the profile dialog (never an access hash).
run node test/ui/peer-id.js
run node test/ui/account-switcher.js http://127.0.0.1:8901/
run node test/ui/signout-cache-warning.js http://127.0.0.1:8901/
run node test/ui/read-time-privacy.js http://127.0.0.1:8901/#peer=user:1
run node test/ui/account-sessions.js http://127.0.0.1:8901/#peer=user:1
run node test/ui/my-profile.js http://127.0.0.1:8901/
run node test/ui/send-scope.js http://127.0.0.1:8901/
stop_fixture

start_fixture 8922 app-entities || exit 1
run node test/ui/entity-offsets.js http://127.0.0.1:8922/
stop_fixture

start_fixture 8923 app-entities-all || exit 1
run node test/ui/entity-types.js http://127.0.0.1:8923/
stop_fixture

start_fixture 8919 app-blanks || exit 1
run node test/ui/message-blanks.js http://127.0.0.1:8919/
stop_fixture

# A call arrives as a service message. The card must name the call: direction,
# whether anyone picked up, how long it ran.
# Poll card: its own fixture, started and reaped by this shell like every other
# one here, so the launcher's readiness receipt and reaping apply to it too.
# A chat with more than one pin: the bar names its position and steps through
# the pins; a chat with one pin keeps the single banner.
start_fixture 8968 app-pins || exit 1
run node test/ui/pinned-bar.js http://127.0.0.1:8968/#peer=channel:901
stop_fixture

# Two step presses in a row, each needing history pages: the landings are
# serialized, so the window cannot take duplicate rows or land on the older pin.
start_fixture 8969 app-pins-paged || exit 1
run node test/ui/pinned-bar-paged.js http://127.0.0.1:8969/#peer=channel:901
stop_fixture

# A channel post's comment count opens its discussion; a forum topic's reply
# count is the same number and must not.
start_fixture 8967 app-comments || exit 1
run node test/ui/channel-comments.js http://127.0.0.1:8967/#peer=channel:901
stop_fixture

start_fixture 8946 app-polls || exit 1
run node test/ui/poll-card.js http://127.0.0.1:8946/#peer=user:1
stop_fixture

start_fixture 8945 app-calls || exit 1
run node test/ui/call-details.js http://127.0.0.1:8945/#peer=user:1
run node test/ui/service-labels.js http://127.0.0.1:8945/#peer=user:1
stop_fixture

start_fixture 8920 app-media || exit 1
run node test/ui/message-media-drawn.js http://127.0.0.1:8920/
stop_fixture

# The gate's own promises, measured at the network: a picture starts when the
# list settles, and not while the reader holds the list or reads a menu on its
# row. Three of the four cases fail on a tree without the deferral.
start_fixture 8933 app-media || exit 1
run node test/ui/media-scroll-gate.js http://127.0.0.1:8933/
stop_fixture

# The pictures the site shows are part of the page: a capture that no longer
# matches what the page draws is a red run naming the file, not something a
# reader has to spot. This regenerates them in memory and compares.
start_fixture 8665 app || exit 1
# The committed demos are the runner's own renders, so a capture anywhere else
# differs at the glyph edges. CI asks the question that has an answer there; a
# local run reports the same difference with its numbers and does not pretend to
# arbitrate it. --check stays strict, and is what CI runs.
#
# The two modes are two calls rather than one with a variable, because the list
# of `run node` lines in this file is itself a test fixture
# (test/ui/test_fixture_runner.py reads it as the expected commands). The local
# branch goes through a helper so the single `run node` line below is the one CI
# executes and the expectation stays exactly one entry for this harness.
run_report() {
  run node "$1" --report "${@:2}"
}
if [ -n "${CI:-}" ]; then
run node test/ui/site-screenshots.js --check http://127.0.0.1:8665/
else
  run_report test/ui/site-screenshots.js http://127.0.0.1:8665/
fi
stop_fixture

start_fixture 8921 app-live || exit 1
run node test/ui/live-message.js http://127.0.0.1:8921/
stop_fixture

ORDER=desc start_fixture 8902 app || exit 1
run node test/ui/order.js http://127.0.0.1:8902/#peer=user:1
run node test/ui/chat-contrast.js http://127.0.0.1:8902/#peer=user:1
run node test/ui/composer-contrast.js http://127.0.0.1:8902/#peer=user:1
run node test/ui/composer-menu-theme.js http://127.0.0.1:8902/#peer=user:1
run node test/ui/auto-download-settings.js http://127.0.0.1:8902/#peer=user:1
run node test/ui/channel-composer.js http://127.0.0.1:8902/#peer=channel:901
run node test/ui/header-count.js http://127.0.0.1:8902/#peer=channel:901
# Send follows the composer on a build that cannot record voice, too.
run node test/ui/send-without-voice.js http://127.0.0.1:8902/#peer=user:1
run node test/ui/stickers.js http://127.0.0.1:8902/#peer=user:1
run node test/ui/voice-button.js http://127.0.0.1:8902/#peer=user:1
run node test/ui/color-themes.js http://127.0.0.1:8902/#peer=user:1
run node test/ui/update-notice.js http://127.0.0.1:8902/#peer=user:1
run node test/ui/attachment-review.js http://127.0.0.1:8902/#peer=user:1
run node test/ui/media-deadline.js http://127.0.0.1:8902/#peer=user:1
run node test/ui/markup-entities.js http://127.0.0.1:8902/#peer=user:1
run node test/ui/attachment-progress.js http://127.0.0.1:8902/#peer=user:1
run node test/ui/large-attachment.js http://127.0.0.1:8902/#peer=user:1
run node test/ui/attachment-preview.js http://127.0.0.1:8902/#peer=user:1
# A video must arrive as a video: Telegram classifies by document attribute, so
# the page has to send the size it measured, from the picker and from a drop.
run node test/ui/attachment-video.js http://127.0.0.1:8902/#peer=user:1
run node test/ui/audio-send.js http://127.0.0.1:8902/#peer=user:1
run node test/ui/paste-image.js http://127.0.0.1:8902/#peer=user:1
run node test/ui/edit-caption-limit.js http://127.0.0.1:8902/#peer=user:1
stop_fixture

SEND_MODE=settle start_fixture 8903 app || exit 1
run node test/ui/send.js http://127.0.0.1:8903/#peer=user:1 settle
stop_fixture
SEND_MODE=silent start_fixture 8904 app || exit 1
run node test/ui/send.js http://127.0.0.1:8904/#peer=user:1 silent
stop_fixture
SEND_MODE=fail start_fixture 8905 app || exit 1
run node test/ui/send.js http://127.0.0.1:8905/#peer=user:1 fail
stop_fixture

start_fixture 8906 || exit 1
run node test/ui/links-safety.js http://127.0.0.1:8906/#peer=user:1
run node test/ui/link-navigation.js
run node test/ui/folder-invite-update.js
# Self-contained: it serves web/static itself, with a folder whose rules exclude
# muted and read chats, so the preview and the applied filter can be compared.
run node test/ui/folder-preview.js
stop_fixture

start_fixture 8940 app-inline || exit 1
run node test/ui/inline-keyboard.js http://127.0.0.1:8940/#peer=user:1
# A bubble's clock belongs above the buttons the message carries.
run node test/ui/inline-keyboard-time.js http://127.0.0.1:8940/#peer=user:1
stop_fixture

# Two guards that were written and then never scheduled: links inside a
# conversation, and the login screens including the two-step password step.
start_fixture 8916 || exit 1
run node test/ui/links.js http://127.0.0.1:8916/
stop_fixture

start_fixture 8917 2fa || exit 1
run node test/ui/login.js http://127.0.0.1:8917/
stop_fixture

start_fixture 8938 login || exit 1
run node test/ui/qr-login.js http://127.0.0.1:8938/
stop_fixture

start_fixture 8907 || exit 1
run node test/ui/media.js http://127.0.0.1:8907/#peer=user:1
run node test/ui/appearance-preview.js http://127.0.0.1:8907/
run node test/ui/gif-controls.js
run node test/ui/inline-animation-ownership.js
run node test/ui/audio-playback.js http://127.0.0.1:8907/
run node test/ui/audio-scrub.js
run node test/ui/audio-player.js
run node test/ui/round-seek.js
run node test/ui/video-save.js http://127.0.0.1:8907/
run node test/ui/video-resume-bound.js http://127.0.0.1:8907/#peer=user:1
run node test/ui/video-player.js http://127.0.0.1:8907/#peer=user:1
# Closing the player stops the fetch behind it: the page names the video it
# stopped watching, once, and says nothing while the player is open.
run node test/ui/player-stop-fetch.js http://127.0.0.1:8907/#peer=user:1
run node test/ui/boot-splash.js http://127.0.0.1:8907/#peer=user:1
run node test/ui/video-resume.js http://127.0.0.1:8907/#peer=user:1
run node test/ui/video-next-episode.js http://127.0.0.1:8907/#peer=user:1
run node test/ui/video-sleep-timer.js http://127.0.0.1:8907/#peer=user:1
run node test/ui/media-stall.js http://127.0.0.1:8907/#peer=user:1
run node test/ui/corner-stack-top.js http://127.0.0.1:8907/#peer=user:1
run node test/ui/inline-media-recovery.js http://127.0.0.1:8907/#peer=user:1
run node test/ui/photo-viewer-recovery.js http://127.0.0.1:8907/#peer=user:1
run node test/ui/waiting-contrast.js http://127.0.0.1:8907/#peer=user:1
run node test/ui/overflow.test.js
run node test/ui/shared-media.js http://127.0.0.1:8907/#peer=user:1
run node test/ui/shared-media-work.js
run node test/ui/playback-unrelated-edit.js http://127.0.0.1:8907/#peer=user:1
run node test/ui/chat-keyboard.js http://127.0.0.1:8907/#peer=user:1
run node test/ui/chat-context-menu.js http://127.0.0.1:8907/#peer=user:1
run node test/ui/chat-actions.js http://127.0.0.1:8907/#peer=user:1
run node test/ui/pin-outcome.js http://127.0.0.1:8907/#peer=user:1
run node test/ui/composer-format.js http://127.0.0.1:8907/#peer=user:1
run node test/ui/clip-text.js http://127.0.0.1:8907/#peer=user:1
run node test/ui/chat-document.js http://127.0.0.1:8907/#peer=user:1
run node test/ui/message-context-menu.js http://127.0.0.1:8907/#peer=user:1
run node test/ui/message-menu-actions.js http://127.0.0.1:8907/#peer=user:1
run node test/ui/video-context-menu.js http://127.0.0.1:8907/
run node test/ui/site-context-menu.js http://127.0.0.1:8907/#peer=user:1
run node test/ui/message-selection.js http://127.0.0.1:8907/#peer=user:1
# A whole message selected, then narrowed by dragging across its text: one
# gesture, the whole-message selection gives way to the text selection, and the
# pane leaves selection mode exactly once.
run node test/ui/selection-narrowing.js http://127.0.0.1:8907/#peer=user:1
# A cancelled press, arriving after the drag already made a range: it restores
# and commits nothing, because the person never finished the gesture.
run node test/ui/selection-cancel.js http://127.0.0.1:8907/#peer=user:1
# One move then a cancel in the same turn: the press's record is read after the
# move is applied, so it has a boundary to clear rather than the previous one.
run node test/ui/selection-cancel-boundary.js http://127.0.0.1:8907/#peer=user:1
# A retired press clears the range it painted and nothing else: a selection in
# the same bubble that this press did not make survives it.
run node test/ui/selection-owned-range.js http://127.0.0.1:8907/#peer=user:1
# A held press keeps the keyboard and focus out of the bubble, not only the
# pointer.
run node test/ui/selection-shield.js http://127.0.0.1:8907/#peer=user:1
# Escape during a held press ends the selection, and the range goes with it in
# the same turn.
run node test/ui/selection-escape.js http://127.0.0.1:8907/#peer=user:1
# A press that outlives its chat: the app's own navigation while it is held, then
# the release, which commits nothing and leaves nothing inert.
run node test/ui/selection-navigation.js http://127.0.0.1:8907/#peer=user:1
# Self-contained and sourceless: every factory the page builds through
# window.createX(deps) must be given every dependency its module reads, or
# the module is unsatisfiable at the only place it is built and its own
# tests still pass because they build it themselves.
run node test/ui/factory-deps.js
# Self-contained: a message's action toolbar sits on the bubble's top edge, so
# it can take the click from the message above it. Focus each kind of
# focusable thing in a bubble and ask whether the link above is still
# hit-testable - the class, not only the link case that was fixed.
run node test/ui/toolbar-overlap.js
run node test/ui/delete-confirm-ar.js http://127.0.0.1:8907/#peer=user:1
# A live text selection holds a benign repaint, and nothing else: a delete, a
# hide, an explicit jump, a blur, a press outside, another load of the chat and
# five seconds of holding each end the wait. Last in the group because it hides
# a message, and the fixture remembers that.
run node test/ui/selection-paint.js http://127.0.0.1:8907/#peer=user:1
stop_fixture

# A stream that stops and comes back: what the page missed has to arrive, and
# what the reader was doing has to survive it. The gap is real - the fixture
# closes its streams and changes the world while they are down.
start_fixture 8970 || exit 1
run node test/ui/resync-after-gap.js http://127.0.0.1:8970/#peer=user:1
stop_fixture

# A reply that lands on top of events it predates. The window read is held open
# by the fixture, an event is delivered while it is held, and the reply is
# released on top of it: the event's fact has to survive. Four kinds, because a
# journal written around one of them is usually a journal of that one.
start_fixture 8973 || exit 1
run node test/ui/resync-journal.js http://127.0.0.1:8973/#peer=user:1
stop_fixture

start_fixture 8908 || exit 1
run node test/ui/vault.js http://127.0.0.1:8908/#peer=user:1
run node test/ui/download-progress.js http://127.0.0.1:8908/#peer=user:1
run node test/ui/vault-tmdb.js http://127.0.0.1:8908/#peer=user:1
run node test/ui/vault-stats.js http://127.0.0.1:8908/#peer=user:1
# Every channel at once: the counts and the scan state, with "no scan has
# finished" said in words, and a failed read never shown as an empty account.
run node test/ui/vault-channels.js http://127.0.0.1:8908/#peer=user:1
run node test/ui/vault-subtitle.js http://127.0.0.1:8908/#peer=user:1
# A whole season at one quality: priced before anything is queued, and the
# answer counts what happened rather than what was planned (#495).
run node test/ui/vault-bulk.js http://127.0.0.1:8908/#peer=user:1
stop_fixture

start_fixture 8942 || exit 1
run node test/ui/archive-section.js http://127.0.0.1:8942/
stop_fixture

start_fixture 8966 || exit 1
run node test/ui/row-archive-pointer.js http://127.0.0.1:8966/
stop_fixture

# Opening an unread chat lands on its first unread message and stays unread
# until the messages are walked through: its own fixture, with a read floor
# far below the top of the chat. The fixture is this shell's own child, like
# every other one here, so the launcher reaps it.
# A message's box comes from its content: photos at their own proportions and
# forwards that size to what they carry, with the awkward shapes in the fixture
# (a tall portrait, a wide panorama, a photo with no file, forwarded pictures).
start_fixture 8965 app-shape || exit 1
run node test/ui/message-shape.js http://127.0.0.1:8965/#peer=user:1
run node test/ui/media-shape.js http://127.0.0.1:8965/#peer=user:1
run node test/ui/cinema-card.js http://127.0.0.1:8965/#peer=user:1
stop_fixture

start_fixture 8945 app-unread || exit 1
run node test/ui/unread-jump.js http://127.0.0.1:8945/#peer=user:2
# The same landing is a scroll position in the reader's own chat, so it keeps
# the composer, sends on Enter, and the jump button clears whatever is below.
run node test/ui/unread-landing.js http://127.0.0.1:8945/#peer=user:2
stop_fixture

start_fixture 8909 || exit 1
run node test/ui/rtl.js http://127.0.0.1:8909/#peer=user:1
# The recording meter's level, and that the drawing follows it: silence has to
# read flat, and a louder signal has to read higher.
run node test/ui/voice-meter.js http://127.0.0.1:8909/#peer=user:1
# One scrollbar for the whole app, and a walk that fails when a scroller keeps
# the default because a panel was added without it.
run node test/ui/scrollbars.js http://127.0.0.1:8909/#peer=user:1
# Streamer mode: a local Appearance toggle that blurs names, avatars and times
# on this device only, remembered per profile, nothing sent to Telegram.
run node test/ui/streamer-mode.js http://127.0.0.1:8909/#peer=user:1
run node test/ui/client-identity.js http://127.0.0.1:8909/#peer=user:1
run node test/ui/proxy-settings.js http://127.0.0.1:8909/#peer=user:1
run node test/ui/message-effect.js http://127.0.0.1:8909/#peer=user:1
run node test/ui/message-width.js http://127.0.0.1:8909/#peer=user:1
# Message typography: a local bubble typeface and text size (13-18 px), code
# keeps its monospace face, the composer and chat list are untouched.
run node test/ui/message-font.js http://127.0.0.1:8909/#peer=user:1
run node test/ui/settings-keyboard.js http://127.0.0.1:8909/#peer=user:1
run node test/ui/settings-layout.js http://127.0.0.1:8909/#peer=user:1
# Settings search finds a switch by what it says, and every control it
# lists has to do something: the second reads the page's own source, so a
# switch that renders and changes nothing is caught here.
run node test/ui/settings-search.js http://127.0.0.1:8909/#peer=user:1
run node test/ui/settings-controls.js
run node test/ui/download-preferences.js http://127.0.0.1:8909/
stop_fixture

start_fixture 8910 || exit 1
run node test/ui/ghost.js http://127.0.0.1:8910/#peer=user:1
stop_fixture

# Self-contained: active stories sit in a compact shelf above the chat list.
# Every open starts with the per-story Ghost choice (View normally, View as
# ghost, Cancel/Escape), a story is not counted before its frame is shown, a
# held frame from a closed or switched viewer is discarded, and the viewer
# covers pause, mute, keyboard navigation, focus return, reduced motion and
# EN/compact Arabic.
run node test/ui/stories.js

start_fixture 8911 || exit 1
run node test/ui/keep.js http://127.0.0.1:8911/#peer=user:1
run node test/ui/delete-scope.js http://127.0.0.1:8911/#peer=user:1
stop_fixture

start_fixture 8915 || exit 1
run node test/ui/premium.js http://127.0.0.1:8915/#peer=user:1
stop_fixture

# The account's own premium flag is part of the status, so this group gets its
# own stub: the harness flips it mid-run to watch the same pill both ways.
start_fixture 8918 app-reactions || exit 1
run node test/ui/custom-reaction-gate.js http://127.0.0.1:8918/#peer=user:1
stop_fixture

# A bot answer Telegram marked as a dialog, and one it did not: the alert modal
# group needs the inline-keyboard stub, so it gets its own.
start_fixture 8919 app-inline || exit 1
run node test/ui/alert-modal.js http://127.0.0.1:8919/#peer=user:1
stop_fixture

# A quote jump into history the page has never loaded: its own stub, because
# that fixture serves a long history in pages.
start_fixture 8920 app-paged || exit 1
run node test/ui/quote-jump.js http://127.0.0.1:8920/#peer=user:1
run node test/ui/plain-quote.js
run node test/ui/caption-clear.js
run node test/ui/menu-rebuild.js
stop_fixture
# Self-contained: it serves web/static itself with a scripted paged history, so
# a failing page, an empty advancing page, a chat switch and the 60-page cap can
# each be driven exactly. Jump to the beginning walks the history back to the
# first message and lands on it; a failed page costs one request and shows the
# failure, not the cap message; an empty page with an advancing cursor
# continues; a chat switch stops the walk; the cap stops at 60 and says so.
run node test/ui/jump-beginning.js

# Custom emoji are documents keyed by id, with their own message list and their
# own mode so the shared fixture is untouched.
start_fixture 8921 app-emoji || exit 1
run node test/ui/custom-emoji-entities.js http://127.0.0.1:8921/#peer=user:1
stop_fixture

# More custom emoji in one row than a request carries, a document that fails
# once, and an animated emoji that is video: their own mode and message.
start_fixture 8923 app-emoji-many || exit 1
run node test/ui/custom-emoji-batch.js http://127.0.0.1:8923/#peer=user:1
stop_fixture

# A gif and a video sticker play: their own mode, with their own messages and
# real video bytes on the media route.
start_fixture 8922 app-anim || exit 1
run node test/ui/animations.js http://127.0.0.1:8922/#peer=user:1
stop_fixture

# A protected message may be shown but not copied out: its own mode, with a
# protected and an unprotected message of each kind, so the clipboard actions
# have to follow Telegram's flag rather than the message kind.
start_fixture 8951 app-protected || exit 1
run node test/ui/protected-copy.js http://127.0.0.1:8951/#peer=user:1
stop_fixture

# What a copy hands over: the address behind a link's label, the spans the bubble
# draws, and nothing a refused scheme or an escaping rule should have kept out.
# The clipboard is stubbed in the page, so this measures the payload and the call
# shape, not whether a real paste renders it.
start_fixture 8981 || exit 1
run node test/ui/copy-payload.js http://127.0.0.1:8981/#peer=user:1
stop_fixture

# What building a copy payload costs, and whether it costs a frame: a long
# message carrying forty entities, built fifty times per rep, with the page's
# frames read while twenty of those builds run back to back. The ceilings are
# wide on purpose - this runs on a shared machine - so what they catch is a
# change that goes wrong by orders of magnitude, not a slow afternoon.
start_fixture 8961 app || exit 1
run node test/ui/copy-cost.js http://127.0.0.1:8961/#peer=user:1
stop_fixture

# A photo placeholder is the photo itself, blurred, before any request is made -
# and an honest empty box for the photos Telegram ships no stripped preview for.
start_fixture 8952 app-placeholder || exit 1
run node test/ui/photo-placeholder.js http://127.0.0.1:8952/#peer=user:1
run node test/ui/conversation-preview.js http://127.0.0.1:8952/
stop_fixture

# The page half of the build's protection probe: told by the core that this
# launch is a probe, the page asks about one message exactly once, through the
# same call every copy uses. The other half is the installed-app job that reads
# the core's log, because a browser cannot prove a bridge.
start_fixture 8953 app-protection-probe || exit 1
run node test/ui/protection-probe.js http://127.0.0.1:8953/#peer=user:1
stop_fixture

# The product site is a static page, so it needs only a file server. It is
# checked because it is the first thing anyone sees.
start_fixture 8666 site || exit 1
run node test/ui/site.js http://127.0.0.1:8666
stop_fixture
run node test/ui/avatar.js
# A chat pins one message: the banner under the header has to name it, jump to
# it, and unpin it, and the menu has to offer the pin state the banner shows.
start_fixture 8948 app-pinned || exit 1
run node test/ui/pinned-banner.js http://127.0.0.1:8948/#peer=user:1
stop_fixture
# Saved Messages is a chat in the list before the chat itself exists: the row is
# drawn from the account's own self peer, and must not double when the real
# dialog arrives (#418).
# Every custom folder is drawn with something, the icon a person picks is local
# and tied to that folder, and nothing here writes to the Telegram filter (#415).
start_fixture 8947 || exit 1
run node test/ui/folder-icons.js http://127.0.0.1:8947/
stop_fixture
start_fixture 8949 app-saved || exit 1
run node test/ui/saved-messages.js http://127.0.0.1:8949/#peer=user:1
stop_fixture
start_fixture 8913 || exit 1
run node test/ui/document-card.js http://127.0.0.1:8913/
run node test/ui/media-layout.js http://127.0.0.1:8913/#peer=user:1
run node test/ui/video-playback-recovery.js http://127.0.0.1:8913/#peer=user:1
stop_fixture

# Read-only polls, contacts and pins, including cached rows without a payload.
run node test/ui/media-cards.js
# A link preview is a card with a picture in it: it serves its own pictures so
# the case where the bytes arrive late is a fact in the harness, not a hope.
run node test/ui/link-preview.js
run node test/ui/contract.js
# Three self-contained harnesses: each serves web/static itself, so they need
# no stub and no fixed port. They hold the states a theme can break to the same
# 4.5:1 bar the chat already holds its timestamps to, keep the message action
# row reachable without a mouse, and keep Ctrl+K navigable by keyboard.
run node test/ui/theme-state-contrast.js
# The one-time move of the old default palette. Every other theme harness opts
# out of it by setting the marker, so this is the only place the move itself is
# driven: a fresh install, the old default following once, a chosen palette left
# alone, and going back sticking.
run node test/ui/theme-migration.js
# Self-contained: spoilers and the "edited" marker, checked across a real
# re-render caused by a live arrival.
run node test/ui/message-appearance.js
# Self-contained: the translator. Telegram's own service is the free one, so the
# harness drives the action, the words replaced in place, the way back, the
# language a chat keeps, and the refusal the core sends.
run node test/ui/translate.js
# Self-contained: the message shot. The action, the window, every option and
# every theme, read back from the canvas the window is showing rather than
# from a flag, because the canvas is the picture that gets sent.
run node test/ui/message-shot.js
run node test/ui/message-actions-keyboard.js
run node test/ui/message-tools.js
# Self-contained: emoji shortcodes in the composer, including the three colons
# that are not shortcodes (an address, a time, the middle of a word) and Enter
# taking the offered row instead of sending.
run node test/ui/emoji-shortcodes.js
run node test/ui/search-filters.js
# Self-contained: the third palette scope, which asks Telegram for the text of
# messages. Typing asks nothing, Enter asks once, a flood wait stops the queries,
# and a full page is reported as the first N.
run node test/ui/search-everywhere.js
# Self-contained and sourceless: the Arabic table is read out of app.js itself, so
# a string the page asks for with no entry - answered in English, silently - fails
# here rather than being noticed one word at a time.
run node test/ui/arabic-strings.js
# Self-contained: new messages from the chats you are not reading, checked
# against mute, against the chat already on screen, and against opening a chat.
run node test/ui/notifications.js
# Self-contained: a group's member list - the order the core sent, the owner and
# admin badges, the account marked, a page shorter than the chat saying so, and a
# refusal that is said rather than drawn as an empty group.
run node test/ui/member-list.js
# Join requests: the people a channel is holding at the door. A decision
# carries the one-use handle the core minted for that person in that listing.
run node test/ui/join-requests.js
# Self-contained: clearing the tab you are reading, and proving an archived
# chat is out of reach until you stand in Archive.
run node test/ui/mark-all-read.js
# Self-contained: archive all and unarchive all, including a cancelled question,
# a refusal that stops the run, and a control that goes away with nothing to move.
run node test/ui/archive-all.js
# Self-contained: a chat row says when it was last used, not just what time
# it was, in English and in Arabic.
run node test/ui/chat-row-times.js
# Self-contained: resting on a chat row shows what the list already knows, and
# asks the core for nothing.
run node test/ui/chat-hover-preview.js
# Self-contained: it serves web/static itself. What the chat list answers to the
# keyboard — the first letters of a name move the list, a repeated letter walks
# the matches, and accents do not get in the way.
run node test/ui/chat-typeahead.js
# Self-contained: it serves web/static itself. Swiping a chat row: a long drag
# left archives, a short one snaps back, a vertical one scrolls, a mouse never
# starts one.
run node test/ui/chat-row-swipe.js
# Self-contained: it serves web/static itself. A long chat list answers Page Up
# and Page Down with a screenful, and the arrows still move one row.
run node test/ui/chat-list-paging.js
# Self-contained: it serves web/static itself. A read confirmation survives the
# chat-list reply that was already in flight, moves the cursor so the next
# arrival counts once, and takes the unread divider with it.
run node test/ui/unread-read-confirm.js
# Isolated page state: distinguish unknown, confirmed zero and actual unread.
run node test/ui/unread-floor-state.js
# Self-contained: it serves web/static itself. A sticker and a gif are drawn in
# their own shape while the picture loads, with the words left to a screen
# reader, and one with no reported dimensions keeps the card.
run node test/ui/media-shapes.js
# Self-contained: it serves web/static itself. Settings has a Keyboard shortcuts
# page, and two of the keys it lists are pressed to prove they do what it says.
run node test/ui/settings-shortcuts.js
# Self-contained: it serves web/static itself. The About box names the build the
# shell stamped into itself, not the core's "dev", and a page with no stamp, an
# unknown stamp or a commit without a date each fall back the way they should.
# Self-contained: it serves web/static itself. The tray menu is our own window,
# so its order, keyboard, remembered state and both languages are asserted here
# rather than left to a Windows runner that can only photograph a native popup.
run node test/ui/tray-menu.js
run node test/ui/build-stamp.js
# Self-contained: it serves web/static itself. A voice note recorded in a chat
# reaches the upload API addressed to that chat, a note is never posted into a
# chat the person navigated to, and a recorder that cannot be built releases the
# microphone instead of leaving it open. Only capture is stubbed.
run node test/ui/voice-send.js
# Self-contained: it serves web/static itself. A photo in the viewer zooms with a
# double-click, the wheel and the + and - keys, drags when zoomed, and opens fitted.
run node test/ui/viewer-zoom.js
# Self-contained: it serves web/static itself. A photo opens with its chat's other
# pictures beside it: previous and next, a counter, the arrow keys, the ends
# stopping rather than wrapping, and a one-time or no-forwards row left out.
run node test/ui/gallery-nav.js
# Self-contained: it serves web/static itself. A forwarded post says where it
# came from on its own line, a name-only source shows that name, and a
# message that was not forwarded shows no header.
run node test/ui/forwarded.js
# Self-contained: it serves web/static itself. A channel post shows its
# compacted view and comment counters beside the time, a post with no reported
# counter shows none, a supergroup shows neither, and a live view update
# repaints only the counter while an edit without counters keeps them.
run node test/ui/message-counters.js
# Self-contained: it serves web/static itself. A message that mixes Arabic and
# Latin starts each line on the side its own text reads from, measured on the
# glyphs, and an entity that ends where the next begins leaves no empty span.
run node test/ui/mixed-direction.js
# Self-contained: it serves web/static itself. What a chat row says — who spoke,
# what they sent, and whether the chat is muted, marked unread, mentions you, or
# is holding a draft you never sent.
run node test/ui/chat-row-legibility.js
# Reset settings puts the preferences back and leaves the chats, files and sign-in alone.
start_fixture 8960 || exit 1
run node test/ui/reset-proxy-isolation.js http://127.0.0.1:8960/
run node test/ui/reset-settings.js http://127.0.0.1:8960/#peer=user:1
stop_fixture

# Self-contained: the chat header shows live typing for a group or supergroup
# that was already typing before it was opened, and Saved Messages never does.
run node test/ui/typing-header.js
# Self-contained: a row whose last message is a call still says it is holding
# an unsent draft, in English and Arabic, and the marker returns after typing.
run node test/ui/call-draft-preview.js
run node test/ui/tab-unread-counts.js
# Self-contained: an album read as one post, timed once, sized, and a mixed
# album labelled as what it actually contains.
run node test/ui/albums.js
# Message seconds and the stacked-mark filter, both reaching the drawing.
start_fixture 8960 || exit 1
run node test/ui/general-switches.js http://127.0.0.1:8960/#peer=user:1
stop_fixture

# Dice messages: a number wearing an animation. The stub serves real dice
# values, and the card must show the game's face and the number it landed on.
start_fixture 8943 app-dice || exit 1
run node test/ui/dice-values.js http://127.0.0.1:8943/#peer=user:1
stop_fixture

# Bubble radius, no tails and the faded kept message, each reaching the drawing.
start_fixture 8960 || exit 1
run node test/ui/bubble-shape.js http://127.0.0.1:8960/#peer=user:1
stop_fixture

# Streamer mode is one setting with three doors, and the sidebar switch reports its own state.
start_fixture 8960 || exit 1
run node test/ui/sidebar-streamer.js http://127.0.0.1:8960/#peer=user:1
stop_fixture

# The Storage panel names the cached media and clears it, and the confirm is the guard.
start_fixture 8960 || exit 1
run node test/ui/storage-clear.js http://127.0.0.1:8960/#peer=user:1
stop_fixture

# Isolated held unread refills; keep existing shard assignment unchanged.
start_fixture 8945 app-unread || exit 1
run node test/ui/sparse-unread-floor.js http://127.0.0.1:8945/
stop_fixture

# Peer-wide forum history is labeled honestly, no topic-list RPC or guessed
# General/Closed topic. Ordinary chats keep their original layout.
start_fixture 8971 app-forum || exit 1
run node test/ui/topic-bar.js http://127.0.0.1:8971/#peer=channel:901
stop_fixture

# A player that runs out of bytes, waits, and carries on when they arrive, with
# nothing dispatched by the harness. The clip has to be longer than the player's
# buffer or there is nothing to starve on, so it is generated here rather than
# committed; the parameters are pinned in media-stall-bytes.js, and the gate is a
# fraction of the file so the stall lands in the same place in the video.
if [ ! -s test/ui/clip-long.mp4 ]; then
  # The workflow's harness job is one of the frozen release-path jobs: a change
  # to it could weaken the check the close prompt is proved with, so the tool
  # this harness needs is installed here, by the script that needs it, rather
  # than by a step in that job. If it still is not there the harness fails on a
  # missing clip rather than passing on nothing.
  if ! command -v ffmpeg >/dev/null 2>&1; then
    sudo apt-get update -qq >/dev/null 2>&1
    sudo apt-get install -y -qq ffmpeg >/dev/null 2>&1 || true
  fi
  if command -v ffmpeg >/dev/null 2>&1; then
    ffmpeg -y -f lavfi -i testsrc=size=320x180:rate=15 -t 30 -c:v libx264 \
      -preset veryfast -b:v 60k -pix_fmt yuv420p -g 15 -movflags +faststart \
      -fflags +bitexact -flags:v +bitexact -map_metadata -1 test/ui/clip-long.mp4 \
      >/dev/null 2>&1 ||
      echo "the long clip for the stall harness could not be generated; that harness will fail rather than pass quietly" >&2
  else
    echo "the long clip for the stall harness needs ffmpeg, and it is not installed; that harness will fail rather than pass quietly" >&2
  fi
fi
start_fixture 8972 app-stall || exit 1
run node test/ui/media-range.js http://127.0.0.1:8972/
run node test/ui/media-stall-bytes.js http://127.0.0.1:8972/
stop_fixture

# Pin-step ownership across queued history and retired visits.
start_fixture 8968 app-pins || exit 1
run node test/ui/pin-step-ownership.js http://127.0.0.1:8968/
run node test/ui/escape-closes-menu.js
stop_fixture

if (( group != 0 || ${#groups[@]} == 0 )); then
  echo "incomplete or empty harness plan" >&2
  exit 1
fi

# Keep the loop in this shell so readiness, job ownership and the aggregate
# failure flag survive each group. Timings include one retry when needed.
active=0
offset=0
for i in "${!groups[@]}"; do
  # Skip unassigned entries before binding ports for their fixture.
  if (( shard_count > 1 )) && (( i % shard_count != shard_index )); then
    offset=$((offset + argc[i]))
    continue
  fi
  group=${groups[i]}
  if (( group != active )); then
    reap_fixture
    if (( group != 0 )); then
      ORDER=${orders[group]} SEND_MODE=${sends[group]} \
        launch_fixture "$((ports[group] + port_base))" "${modes[group]}" || exit 1
    fi
    active=$group
  fi
  started=$SECONDS
  # Rewrite this group's fixture port so a shard can run on its own base.
  args=("${argv[@]:offset:argc[i]}")
  if (( port_base != 0 )); then
    for a in "${!args[@]}"; do
      args[a]=${args[a]//127.0.0.1:${ports[group]}/127.0.0.1:$((ports[group] + port_base))}
    done
  fi
  run_harness "${args[@]}"
  printf 'harness time: %ss group=%s mode=%s port=%s shard=%s/%s %s\n' \
    "$((SECONDS - started))" "$group" "${modes[group]}" "$((ports[group] + port_base))" \
    "$shard_index" "$shard_count" "${args[1]}"
  offset=$((offset + argc[i]))
done
reap_fixture
echo "harness result: shard ${shard_index}/${shard_count}: $([ $fail -eq 0 ] && echo all passed || echo failures)"
exit $fail
