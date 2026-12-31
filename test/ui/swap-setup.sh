#!/usr/bin/env bash
# The swap setup every interface shard runs before its first harness, in a form a
# fixture can exercise. run-all.sh sources this and calls setup_swap; the harness
# in swap-setup.js overrides SUDO, SWAPFILE and SWAP_BOUND and reads back what it
# printed, so the three outcomes are demonstrated rather than described.
#
# The setup is bounded the way a harness is. `fallocate` and `swapon` can block on
# a full or slow disk, and an unbounded step before the first harness looks exactly
# like a shard still working: nothing printed, nothing ended.
#
# A bound that reports every failure as a timeout says nothing useful, so the
# outcomes are separated by the status the bound returns: 124 is timeout's own,
# 137 is its SIGKILL after the grace period, and anything else is the setup
# failing with its own code and its own last line.
setup_swap() {
  local sudo_cmd=${SUDO:-sudo}
  local file=${SWAPFILE:-/swapfile}
  local bound=${SWAP_BOUND:-120}
  local log status
  log=$(mktemp)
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
  # A setup that stopped part-way leaves the file behind - 4G on a runner with one
  # disk - so the space is given back unless the swap is actually on. A swap that
  # is off holds nothing, so this is safe to run after any of the three outcomes.
  if ! "$sudo_cmd" swapon --show=NAME --noheadings 2>/dev/null | grep -qx "$file"; then
    "$sudo_cmd" swapoff "$file" 2>/dev/null || true
    "$sudo_cmd" rm -f "$file" 2>/dev/null || true
  fi
  rm -f "$log"
  return 0
}
