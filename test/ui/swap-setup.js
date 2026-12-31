// The swap setup before the first harness, against disposable fixtures: a setup
// that succeeds, one that times out, and one that fails for its own reason must
// be three different things in the log, and every unsuccessful one must give the
// space back. No runner, no Chrome, no fixture server: this is the script.
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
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
// fixture rather than by the runner's disk.
fs.writeFileSync(fakeSudo, `#!/usr/bin/env bash
echo "$*" >> ${JSON.stringify(calls)}
case "$1" in
  fallocate)
    if [ "\${FAKE_MODE}" = timeout ]; then sleep 30; fi
    if [ "\${FAKE_MODE}" = fail ]; then echo "fallocate: cannot open ${swapfile}: File exists" >&2; exit 3; fi
    : > "${swapfile}" ;;
  swapon)
    if [ "$2" = "--show=NAME" ]; then
      if [ "\${FAKE_MODE}" = success ]; then echo "${swapfile}"; fi
      exit 0
    fi ;;
  swapoff|rm|chmod|mkswap) : ;;
esac
exit 0
`);
fs.chmodSync(fakeSudo, 0o755);

// The setup is the marked block inside run-all.sh, not a restatement of it: the
// fixture extracts what actually runs, so the proof cannot drift from the script.
const runner = fs.readFileSync(path.join(root, 'test/ui/run-all.sh'), 'utf8');
const from = runner.indexOf('# >>> swap-setup');
const to = runner.indexOf('# <<< swap-setup');
assert.ok(from > 0 && to > from, 'run-all.sh must carry the marked swap setup block');
const block = runner.slice(from, to);

function setup(mode, bound) {
  fs.writeFileSync(calls, '');
  try { fs.rmSync(swapfile, { force: true }); } catch (err) {}
  const out = spawnSync('bash', ['-c',
    `${block}\n` +
    `FAKE_MODE=${mode} SUDO=${JSON.stringify(fakeSudo)} SWAPFILE=${JSON.stringify(swapfile)} ` +
    `SWAP_BOUND=${bound} setup_swap`], { encoding: 'utf8', cwd: root });
  return { stdout: out.stdout || '', stderr: out.stderr || '', status: out.status,
    calls: fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean) };
}

// 1. It works: the setup runs, says what it did, and gives nothing back.
const ok = setup('success', 20);
assert.equal(ok.status, 0, 'a successful setup must not fail the script');
assert.doesNotMatch(ok.stderr, /running without it/, `success must not read as a failure: ${ok.stderr}`);
assert.ok(ok.calls.some((c) => c.startsWith('swapon ')), 'the setup must turn the swap on');
assert.ok(!ok.calls.some((c) => c.startsWith('swapoff')), 'a working swap must not be turned off');
assert.ok(!ok.calls.some((c) => c.startsWith('rm ')), 'a working swap file must not be removed');

// 2. It times out: the bound's own status, named as a timeout, and the space is
//    given back.
const slow = setup('timeout', 1);
assert.equal(slow.status, 0, 'a timed-out setup must not fail the script');
assert.match(slow.stderr, /did not finish within its 1s bound \(exit (124|137)\)/,
  `a timeout must say so and carry the status: ${slow.stderr}`);
assert.ok(!/failed \(exit/.test(slow.stderr), 'a timeout must not also read as a plain failure');
assert.ok(slow.calls.some((c) => c.startsWith('rm -f ')), 'a timed-out setup must give the file back');

// 3. It fails for its own reason: the setup's own status and its own last line,
//    not a timeout, and the space is given back.
const bad = setup('fail', 20);
assert.equal(bad.status, 0, 'a failed setup must not fail the script');
assert.match(bad.stderr, /the swap setup failed \(exit 3\)/, `a plain failure must name its status: ${bad.stderr}`);
assert.match(bad.stderr, /its last line was: fallocate: cannot open/, `and its own last line: ${bad.stderr}`);
assert.ok(!/did not finish within/.test(bad.stderr), 'a plain failure must not be labelled a timeout');
assert.ok(bad.calls.some((c) => c.startsWith('rm -f ')), 'a failed setup must give the file back');

console.log('Swap setup: success, timeout and plain failure are three outcomes, and every unsuccessful one gives the space back.');
