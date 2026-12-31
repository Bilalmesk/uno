// The swap setup before the first harness, against disposable fixtures: a setup
// that succeeds, one that times out, one that fails for its own reason, one whose
// swap list cannot be read, and one that finds a file already there. The fixture
// extracts the marked block from run-all.sh, so it runs the code that runs.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uno-swap-'));
const swapfile = path.join(dir, 'swapfile');
const calls = path.join(dir, 'calls.log');
const fakeSudo = path.join(dir, 'sudo');

// A sudo that does nothing to the machine and records what it was asked to do.
// The mode decides how the setup behaves, so each outcome is produced by the
// fixture rather than by the runner's disk. `rm` really removes the disposable
// file and the failing fallocate really leaves bytes behind, so the cleanup is
// proved by the file being gone rather than by a call being logged.
fs.writeFileSync(fakeSudo, `#!/usr/bin/env bash
echo "$*" >> ${JSON.stringify(calls)}
case "$1" in
  fallocate)
    if [ "\${FAKE_MODE}" = timeout ]; then head -c 4096 /dev/zero > "${swapfile}"; sleep 30; fi
    if [ "\${FAKE_MODE}" = fail ]; then head -c 4096 /dev/zero > "${swapfile}"; echo "fallocate: cannot open ${swapfile}: No space left on device" >&2; exit 3; fi
    head -c 4096 /dev/zero > "${swapfile}" ;;
  swapon)
    if [ "$2" = "--show=NAME" ]; then
      if [ "\${FAKE_MODE}" = unreadable ]; then echo "swapon: cannot read /proc/swaps" >&2; exit 1; fi
      if [ "\${FAKE_MODE}" = success ]; then echo "${swapfile}"; fi
      exit 0
    fi ;;
  rm) /bin/rm -f "\${@: -1}" ;;
  swapoff) if [ "\${FAKE_MODE}" = swapoff-fails ]; then echo "swapoff: Device or resource busy" >&2; exit 1; fi ;;
  chmod|mkswap) : ;;
esac
exit 0
`);
fs.chmodSync(fakeSudo, 0o755);

const runner = fs.readFileSync(path.join(root, 'test/ui/run-all.sh'), 'utf8');
const from = runner.indexOf('# >>> swap-setup');
const to = runner.indexOf('# <<< swap-setup');
assert.ok(from > 0 && to > from, 'run-all.sh must carry the marked swap setup block');
const block = runner.slice(from, to);

function setup(mode, { bound = 20, preexisting = false } = {}) {
  fs.writeFileSync(calls, '');
  fs.rmSync(swapfile, { force: true });
  if (preexisting) fs.writeFileSync(swapfile, 'not ours');
  const out = spawnSync('bash', ['-c',
    `${block}\n` +
    `FAKE_MODE=${mode} SUDO=${JSON.stringify(fakeSudo)} SWAPFILE=${JSON.stringify(swapfile)} ` +
    `SWAP_BOUND=${bound} setup_swap`], { encoding: 'utf8', cwd: root });
  return { stdout: out.stdout || '', stderr: out.stderr || '', status: out.status,
    calls: fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean),
    exists: fs.existsSync(swapfile) };
}

// 1. It works: the setup runs, says what it did, and gives nothing back.
const ok = setup('success');
assert.equal(ok.status, 0, 'a successful setup must not fail the script');
assert.doesNotMatch(ok.stderr, /running without it/, `success must not read as a failure: ${ok.stderr}`);
assert.ok(ok.calls.some((c) => c.startsWith('swapon ')), 'the setup must turn the swap on');
assert.ok(!ok.calls.some((c) => c.startsWith('swapoff')), 'a working swap must not be turned off');
assert.ok(!ok.calls.some((c) => c.startsWith('rm ')), 'a working swap file must not be removed');
assert.ok(ok.exists, 'a working swap file stays');

// 2. It times out: the bound's own status, named as a timeout, and the space is
//    given back - the file is gone, not merely asked to go.
const slow = setup('timeout', { bound: 1 });
assert.equal(slow.status, 0, 'a timed-out setup must not fail the script');
assert.match(slow.stderr, /did not finish within its 1s bound \(exit (124|137)\)/,
  `a timeout must say so and carry the status: ${slow.stderr}`);
assert.ok(!/failed \(exit/.test(slow.stderr), 'a timeout must not also read as a plain failure');
assert.ok(slow.calls.some((c) => c.startsWith('rm ')), 'a timed-out setup must remove the file');
assert.ok(!slow.exists, 'the partially allocated file must be gone after a timeout');

// 3. It fails for its own reason: the setup's own status and its own last line,
//    not a timeout, and the space is given back.
const bad = setup('fail');
assert.equal(bad.status, 0, 'a failed setup must not fail the script');
assert.match(bad.stderr, /the swap setup failed \(exit 3\)/, `a plain failure must name its status: ${bad.stderr}`);
assert.match(bad.stderr, /its last line was: fallocate: cannot open/, `and its own last line: ${bad.stderr}`);
assert.ok(!/did not finish within/.test(bad.stderr), 'a plain failure must not be labelled a timeout');
assert.ok(!bad.exists, 'the partially allocated file must be gone after a plain failure');

// 4. The swap list cannot be read: that is not the same answer as "not in use", so
//    nothing is removed. Deleting a file that might be the running swap is worse
//    than leaving 4G behind.
const blind = setup('unreadable');
assert.match(blind.stderr, /the swap list could not be read .*leaving .* in place/,
  `an unreadable list must say it is leaving the file: ${blind.stderr}`);
assert.ok(!blind.calls.some((c) => c.startsWith('rm ')), 'an unreadable list must not remove anything');
assert.ok(blind.exists, 'the file must be preserved when the swap state is unknown');

// 4b. Deactivation fails: the file stays, because a swap that would not turn off
//     may still be holding the file.
const stuck = setup('swapoff-fails');
assert.match(stuck.stderr, /swapoff of .* leaving the file in place/, `a failed swapoff must say so: ${stuck.stderr}`);
assert.ok(!stuck.calls.some((c) => c.startsWith('rm ')), 'a failed swapoff must not remove the file');
assert.ok(stuck.exists, 'the file must be preserved when swapoff fails');

// 5. A file is already there: it is not ours, so nothing is written into it and
//    nothing removes it.
const taken = setup('success', { preexisting: true });
assert.match(taken.stderr, /already exists .*leaving it alone/, `an existing file must be reported: ${taken.stderr}`);
assert.ok(!taken.calls.some((c) => c.startsWith('fallocate')), 'an existing file must not be written into');
assert.ok(!taken.calls.some((c) => c.startsWith('rm ')), 'an existing file must not be removed');
assert.ok(taken.exists, 'the file that was already there stays');

console.log('Swap setup: success, timeout, plain failure, an unreadable swap list, a failed swapoff and an existing file are six different outcomes; the space comes back only when the swap state is known and the file is not in use.');
