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
const swapfile = path.join(dir, 'swap file.test').replaceAll('\\', '/');
const calls = path.join(dir, 'calls.log');
const release = path.join(dir, 'release.marker').replaceAll('\\', '/');
const fakeCommand = path.join(dir, 'fake-swap').replaceAll('\\', '/');

// A command that does nothing to the machine and records what it was asked to do.
// The mode decides how the setup behaves, so each outcome is produced by the
// fixture rather than by the runner's disk. `rm` really removes the disposable
// file and the failing fallocate really leaves bytes behind, so the cleanup is
// proved by the file being gone rather than by a call being logged.
fs.writeFileSync(fakeCommand, `#!/usr/bin/env bash
echo "$*" >> "$FAKE_CALLS"
case "$1" in
  fallocate)
    if [ "$FAKE_MODE" = killed ]; then exit 137; fi
    if [ "\${FAKE_MODE}" = timeout ]; then head -c 4096 /dev/zero > "$FAKE_FILE"; sleep 30; fi
    if [ "\${FAKE_MODE}" = timeout-termp ]; then
      # The writer must not hold the command substitution's pipe, or the setup
      # would wait for it and the ordering this case is about would vanish.
      ( trap '' TERM; exec >/dev/null 2>&1 </dev/null
        while [ ! -e "$FAKE_RELEASE" ]; do sleep 0.1; done
        head -c 4096 /dev/zero > "$FAKE_FILE" ) &
      sleep 30
    fi
    if [ "\${FAKE_MODE}" != success ]; then head -c 4096 /dev/zero > "$FAKE_FILE"; echo "fallocate: cannot open $FAKE_FILE: No space left on device" >&2; exit 3; fi
    head -c 4096 /dev/zero > "$FAKE_FILE" ;;
  swapon)
    if [ "$2" = "--show=NAME" ]; then
      if [ "\${FAKE_MODE}" = unreadable ]; then echo "swapon: cannot read /proc/swaps" >&2; exit 1; fi
      if [ "\${FAKE_MODE}" = swapoff-fails ]; then echo "$FAKE_FILE"; fi
      if [ "$FAKE_MODE" = similar ]; then echo "\${FAKE_FILE%.test}Xtest"; fi
      exit 0
    fi ;;
  rm) [[ "\${@: -1}" == "$FAKE_FILE" ]] || exit 2; /bin/rm -f -- "$FAKE_FILE" ;;
  swapoff) if [ "\${FAKE_MODE}" = swapoff-fails ]; then echo "swapoff: Device or resource busy" >&2; exit 1; fi; echo 'Invalid argument' >&2; exit 1 ;;
  chmod|mkswap) : ;;
esac
exit 0
`);
fs.chmodSync(fakeCommand, 0o755);

const runner = fs.readFileSync(path.join(root, 'test/ui/run-all.sh'), 'utf8');
const from = runner.indexOf('# >>> swap-setup');
const to = runner.indexOf('# <<< swap-setup');
assert.ok(from > 0 && to > from, 'run-all.sh must carry the marked swap setup block');
const block = runner.slice(from, to);

function setup(mode, { bound = 20, preexisting = false } = {}) {
  fs.writeFileSync(calls, '');
  fs.rmSync(release, { force: true });
  fs.rmSync(swapfile, { force: true });
  if (preexisting) fs.writeFileSync(swapfile, 'not ours');
  const out = spawnSync('bash', ['-c', block + '\nsetup_swap "$1" "$2" "$3"', 'fixture',
    swapfile, fakeCommand, String(bound)], {
    encoding: 'utf8', cwd: root, timeout: 20000, env: { ...process.env, FAKE_MODE: mode, FAKE_FILE: swapfile, FAKE_CALLS: calls, FAKE_RELEASE: release },
  });
  assert.ifError(out.error);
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

// 2. It times out: the bound's own status, named as a timeout, and the file is
//    kept. 124 does not prove the writers retired, so the space is not given back
//    on the strength of the supervisor's exit alone.
const slow = setup('timeout', { bound: 1 });
assert.equal(slow.status, 0, 'a timed-out setup must not fail the script');
assert.match(slow.stderr, /killed at its 1s bound \(exit 124\); swap state unknown, leaving .* in place/,
  `a timeout must say it is unknown and carry the status: ${slow.stderr}`);
assert.ok(!/failed \(exit/.test(slow.stderr), 'a timeout must not also read as a plain failure');
assert.ok(!slow.calls.some((c) => c.startsWith('rm ')), 'a timed-out setup must not remove the file');
assert.ok(slow.exists, 'the file must be preserved after a timeout');

// 2b. The case that makes 124 untrustworthy, proved in the order it happens: the
//     supervisor returns 124 while a TERM-ignoring descendant is still alive and
//     has written nothing yet, then the descendant writes into the file the setup
//     kept. The writer's streams are detached from the captured pipe, so the
//     setup cannot be waiting for it, and a release marker this test controls
//     decides when the write happens.
const late = setup('timeout-termp', { bound: 1 });
assert.equal(late.status, 0, 'a killed setup must not fail the script');
assert.match(late.stderr, /killed at its 1s bound \(exit 124\); swap state unknown/,
  `a killed setup must say the state is unknown: ${late.stderr}`);
assert.ok(!late.calls.some((c) => c.startsWith('rm ')), 'a killed setup must not remove the file');
assert.ok(fs.existsSync(swapfile), 'the file must exist when the setup returns');
assert.equal(fs.statSync(swapfile).size, 0,
  'the setup must return before the surviving writer has written, or this case proves nothing');
fs.writeFileSync(release, 'go');
const lateDeadline = Date.now() + 8000;
while (Date.now() < lateDeadline && fs.statSync(swapfile).size === 0) {
  spawnSync('sleep', ['0.1']);
}
assert.ok(fs.statSync(swapfile).size > 0,
  'the surviving writer must write into the file the setup kept, after the setup returned 124');
fs.rmSync(release, { force: true });

// A forced kill leaves ownership of outstanding writes uncertain.
const killed = setup('killed');
assert.equal(killed.status, 0);
assert.match(killed.stderr, /killed at its 20s bound \(exit 137\); swap state unknown/);
assert.ok(killed.exists);
assert.ok(!killed.calls.some(c => /^(rm|swapoff|swapon) /.test(c)));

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
assert.match(blind.stderr, /the swap list could not be read .*swap state unknown, leaving .* in place/,
  `an unreadable list must say it is leaving the file: ${blind.stderr}`);
assert.ok(!blind.calls.some((c) => c.startsWith('rm ')), 'an unreadable list must not remove anything');
assert.ok(blind.exists, 'the file must be preserved when the swap state is unknown');

// 4b. Deactivation fails: the file stays, because a swap that would not turn off
//     may still be holding the file.
const stuck = setup('swapoff-fails');
assert.match(stuck.stderr, /swapoff of .* swap state unknown, leaving the file in place/, `a failed swapoff must say so: ${stuck.stderr}`);
assert.ok(!stuck.calls.some((c) => c.startsWith('rm ')), 'a failed swapoff must not remove the file');
assert.ok(stuck.exists, 'the file must be preserved when swapoff fails');

// 5. A file is already there: it is not ours, so nothing is written into it and
//    nothing removes it.
const taken = setup('success', { preexisting: true });
assert.match(taken.stderr, /already exists .*leaving it alone/, `an existing file must be reported: ${taken.stderr}`);
assert.ok(!taken.calls.some((c) => c.startsWith('fallocate')), 'an existing file must not be written into');
assert.ok(!taken.calls.some((c) => c.startsWith('rm ')), 'an existing file must not be removed');
assert.ok(taken.exists, 'the file that was already there stays');

assert.equal(fs.readFileSync(swapfile, 'utf8'), 'not ours');
assert.ok(!bad.calls.some(c => c.startsWith('swapoff')), 'an inactive file needs no swapoff');
const similar = setup('similar');
assert.ok(!similar.calls.some(c => c.startsWith('swapoff')), 'only an exact path may be deactivated');
assert.ok(!similar.exists);
fs.writeFileSync(calls, '');
const race = spawnSync('bash', ['-c', block + '\nsetup_swap "$1" "$2" 20 & setup_swap "$1" "$2" 20 & wait', 'race',
  swapfile, fakeCommand], { encoding: 'utf8', cwd: root, timeout: 20000,
  env: { ...process.env, FAKE_MODE: 'success', FAKE_FILE: swapfile, FAKE_CALLS: calls } });
assert.ifError(race.error);
assert.equal(race.status, 0);
assert.match(race.stderr, /leaving it alone/);
assert.equal(fs.readFileSync(calls, 'utf8').split('\n').filter(line => line.startsWith('fallocate ')).length, 1,
  'a single winner among the competing creators');
fs.rmSync(swapfile);
fs.unlinkSync(calls);
fs.unlinkSync(fakeCommand);
fs.rmdirSync(dir);
console.log('Swap setup passed all ten allocation, timeout, kill and cleanup cases.');
