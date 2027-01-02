"""Exercise run-all.sh's real launcher on ephemeral loopback ports, not Telegram."""
from contextlib import contextmanager
import http.server
import os
from pathlib import Path
import re
import shlex
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.request

HERE = Path(__file__).resolve().parent
SYSTEM_PYTHON = sys.executable
PORTS = re.compile(r"\b(?:8665|8666|89[0-9]{2})\b")


class ForeignHandler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"unrelated service")

    def log_message(self, *_):
        pass


class FixtureRunnerTest(unittest.TestCase):
    # Every full run starts dozens of real servers and 250+ mock commands.
    # Give passing runs the same budget as failure-path runs under CI load.
    suite_timeout = 90

    def setUp(self):
        self.work = tempfile.TemporaryDirectory(prefix="uno-ui-runner-test.")
        self.addCleanup(self.work.cleanup)
        self.path = Path(self.work.name)
        (self.path / "test/ui").mkdir(parents=True)
        (self.path / "docs").mkdir()
        (self.path / "internal/server").mkdir(parents=True)
        (self.path / "internal/server/server.go").symlink_to(HERE.parent.parent / "internal/server/server.go")
        (self.path / "docs/index.html").write_text("<p>test site</p>")
        self.bin = self.path / "bin"
        self.bin.mkdir()
        self.trace = self.path / "trace"
        self.modes = self.path / "modes"
        self.nodes = self.path / "nodes"
        self.release = self.path / "release"
        self.regression = self.path / "test/ui/test_fixture_runner.py"
        self.npm = self.path / "npm-ran"
        original = (HERE / "run-all.sh").read_text()
        ports = dict.fromkeys(PORTS.findall(original))
        allocations = []
        try:
            for port in ports:
                listener = socket.socket()
                allocations.append(listener)
                listener.bind(("127.0.0.1", 0))
                ports[port] = str(listener.getsockname()[1])
        finally:
            for listener in allocations:
                listener.close()
        self.expected = [
            PORTS.sub(lambda m: ports[m[0]], line.removeprefix("run "))
            for line in original.splitlines() if line.startswith("run node ")
        ]
        # run-all.sh asks the screenshot comparison the question that has an
        # answer where it runs: --check in CI, --report everywhere else. The
        # `run node` line is the CI one, so the expectation carries the mode this
        # environment would choose - otherwise the test only passes on a runner
        # and reds on the machine of anyone debugging it.
        if not os.environ.get("CI"):
            self.expected = [
                line.replace("site-screenshots.js --check", "site-screenshots.js --report")
                for line in self.expected
            ]
        self.expected_modes = []
        for line in original.splitlines():
            if "start_fixture " not in line or not line.endswith("|| exit 1"):
                continue
            env, args = line.split("start_fixture ", 1)
            fields = args.split(" ||", 1)[0].split()
            mode = fields[1] if len(fields) > 1 else "app"
            order = "desc" if env.startswith("ORDER=desc") else "-"
            send = env.split("=")[1].strip() if env.startswith("SEND_MODE=") else "settle"
            self.expected_modes.append(f"{ports[fields[0]]} {mode} {order} {send}")
        self.first = int(ports["8901"])
        self.site = int(ports["8666"])
        (self.path / "test/ui/run-all.sh").write_text(PORTS.sub(lambda m: ports[m[0]], original))
        for fixture in ("stub.py", "clip.mp4"):
            (self.path / "test/ui" / fixture).symlink_to(HERE / fixture)
        # Mock runs spawn no browser. Never touch host swap or unrelated
        # Chrome processes during these launcher regressions.
        self.shim("sudo", "exit 0")
        self.shim("pgrep", "exit 1")
        self.shim("npm", 'touch "$UNO_TEST_NPM"')
        self.shim("node", '''
printf '%s\n' "$1" >> "$UNO_TEST_NODES"
if [ "$UNO_TEST_SCENARIO" = success ]; then
    case "$1" in
        test/ui/test.js) curl -fsS "${2%%#*}/api/state" >/dev/null ;;
        test/ui/site.js) curl -fsS "$2/" | grep -q 'test site' ;;
    esac
fi
# A harness that fails has to fail the run. One in the middle of the list, and the
# last one, because `exit $fail` sits at the end and that is what a rewrite loses.
if [ "$UNO_TEST_SCENARIO" = fail_middle ] && [ "$1" = test/ui/chat-load.js ]; then exit 7; fi
if [ "$UNO_TEST_SCENARIO" = fail_last ] && [ "$1" = "$UNO_TEST_LAST" ]; then exit 7; fi
''')
        self.shim("python3", f'''
if [ "$1" = test/ui/test_fixture_runner.py ]; then
    exec {shlex.quote(SYSTEM_PYTHON)} "$@"
fi
# The scratch copy has no mixed-chat test beside it; the real run-all.sh
# runs the real file, and this stand-in only keeps the launcher test about
# the launcher.
if [ "$1" = test/ui/test_mixed_chat.py ]; then
    exit 0
fi
if [ "$1" = -m ]; then
    selected_port=$3
else
    selected_port=$2
fi
printf '%s %s\n' "$selected_port" "$$" >> "$UNO_TEST_TRACE"
printf '%s %s %s %s\n' "$selected_port" "$3" "${{ORDER:--}}" "${{SEND_MODE:-settle}}" >> "$UNO_TEST_MODES"
if [ "$selected_port" = "$UNO_TEST_FIRST" ]; then
    case "$UNO_TEST_SCENARIO" in
        race)
            while [ ! -f "$UNO_TEST_RELEASE" ]; do sleep .02; done
            ;;
        timeout)
            exec {shlex.quote(SYSTEM_PYTHON)} -c "import signal; signal.pause()"
            ;;
        dead)
            echo "synthetic fixture exited" >&2
            exit 19
            ;;
    esac
fi
exec {shlex.quote(SYSTEM_PYTHON)} "$@"
''')

    def shim(self, name, body):
        executable = self.bin / name
        executable.write_text("#!/bin/sh\n" + body + "\n")
        executable.chmod(0o755)

    def launch(self, scenario, *, child=True, bash_startup=None, shard=None):
        env = {
            **os.environ, "LC_ALL": "C", "PATH": f"{self.bin}:{os.environ['PATH']}",
            "UNO_TEST_FIRST": str(self.first), "UNO_TEST_TRACE": str(self.trace),
            "UNO_TEST_NODES": str(self.nodes), "UNO_TEST_SCENARIO": scenario, "UNO_TEST_LAST": shlex.split(self.expected[-1])[1],
            "UNO_TEST_RELEASE": str(self.release), "TMPDIR": str(self.path),
            "UNO_TEST_NPM": str(self.npm),
        }
        env["UNO_TEST_MODES"] = str(self.modes)
        env.pop("ORDER", None)
        env.pop("SEND_MODE", None)
        env.pop("BASH_ENV", None)
        # The shard settings belong to the job that runs the real list. Inherited
        # here they filter this test's own fixtures out of the run, and then the
        # harness that is supposed to fail never runs - the test passes on a run
        # that executed nothing, which is the hole it exists to catch.
        for key in ("SHARD_INDEX", "SHARD_COUNT", "PORT_BASE"):
            env.pop(key, None)
        if shard:
            env["SHARD_INDEX"], env["SHARD_COUNT"] = map(str, shard)
        if bash_startup is not None:
            startup = self.path / "bash-startup"
            startup.write_text(bash_startup)
            env["BASH_ENV"] = str(startup)
        command = ["bash", "test/ui/run-all.sh"]
        if child:
            # This copy has no regression module, so it cannot recurse.
            command.append("--fixture-runner-child")
        process = subprocess.Popen(
            command, cwd=self.path, env=env,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, start_new_session=True,
        )
        self.addCleanup(self.stop_test_processes, process)
        return process

    @staticmethod
    def stop_test_processes(process):
        # Only the private process group created by launch(), including fixture
        # children the old runner may have abandoned.
        try:
            os.killpg(process.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        process.wait(timeout=4)
        if process.stdout is not None:
            process.stdout.close()

    def wait_first_child(self):
        timeout = time.monotonic() + 6
        while time.monotonic() < timeout:
            if self.trace.exists() and self.trace.read_text().strip():
                port, pid = map(int, self.trace.read_text().splitlines()[0].split())
                if port == self.first:
                    return pid
            time.sleep(.02)
        self.fail("the runner did not start its first fixture")

    def assert_fixture_failed(self, process, pid, expected):
        until = time.monotonic() + 14
        while process.poll() is None and not self.nodes.exists() and time.monotonic() < until:
            time.sleep(.02)
        self.assertFalse(self.nodes.exists(), "a browser harness started without its own fixture")
        output, _ = process.communicate(timeout=2)
        self.assertNotEqual(process.returncode, 0, output)
        self.assertIn(expected, output)
        self.assertEqual(len(self.trace.read_text().splitlines()), 1, output)
        with self.assertRaises(ProcessLookupError):
            os.kill(pid, 0)
        return output

    @contextmanager
    def foreign_listener(self):
        with http.server.ThreadingHTTPServer(("127.0.0.1", self.first), ForeignHandler) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                yield
            finally:
                server.shutdown()
                thread.join(timeout=2)

    def test_bind_race_does_not_run_harness_or_stop_foreign_listener(self):
        process = self.launch("race")
        pid = self.wait_first_child()
        with self.foreign_listener():
            self.release.touch()
            output = self.assert_fixture_failed(process, pid, "exited before binding")
            self.assertIn("Address already in use", output)
            with urllib.request.urlopen(f"http://127.0.0.1:{self.first}/api/state", timeout=2) as response:
                self.assertEqual(response.read(), b"unrelated service")

    def test_timeout_stops_and_reaps_only_the_fixture_without_running_harness(self):
        process = self.launch("timeout")
        pid = self.wait_first_child()
        self.assert_fixture_failed(process, pid, "did not bind within")

    def test_interrupted_start_reaps_its_child(self):
        process = self.launch("timeout")
        pid = self.wait_first_child()
        process.send_signal(signal.SIGTERM)
        output, _ = process.communicate(timeout=5)
        self.assertEqual(process.returncode, 143, output)
        self.assertFalse(self.nodes.exists(), output)
        with self.assertRaises(ProcessLookupError):
            os.kill(pid, 0)

    def test_other_bash_job_does_not_block_or_get_stopped(self):
        other = self.path / "other-pid"
        process = self.launch("success", bash_startup=f'''sleep {self.suite_timeout + 30} </dev/null >/dev/null 2>&1 &
printf '%s\n' "$!" > {shlex.quote(str(other))}
''')
        output, _ = process.communicate(timeout=self.suite_timeout)
        self.assertEqual(process.returncode, 0, output)
        self.assertIn("test/ui/test.js", self.nodes.read_text())
        self.assertIn("test/ui/site.js", self.nodes.read_text())
        # This unrelated job shares the runner's shell, not its fixture.
        os.kill(int(other.read_text()), 0)
        for line in self.trace.read_text().splitlines():
            _, pid = map(int, line.split())
            with self.assertRaises(ProcessLookupError):
                os.kill(pid, 0)

    def test_already_dead_fixture_receives_no_signal(self):
        signals = self.path / "signals"
        process = self.launch("dead", bash_startup=f'''# Record attempts without signaling a stale numeric PID in the failing case.
kill() {{
    printf '%s\n' "$*" >> {shlex.quote(str(signals))}
    return 1
}}
''')
        pid = self.wait_first_child()
        output = self.assert_fixture_failed(process, pid, "exited before binding")
        self.assertIn("synthetic fixture exited", output)
        self.assertEqual(signals.read_text() if signals.exists() else "", "")

    def test_public_entry_stops_when_fixture_regressions_fail(self):
        self.regression.write_text("raise SystemExit('synthetic regression failed')\n")
        process = self.launch("success", child=False)
        output, _ = process.communicate(timeout=12)
        self.assertNotEqual(process.returncode, 0, output)
        self.assertIn("synthetic regression failed", output)
        self.assertFalse(self.npm.exists(), output)
        self.assertFalse(self.nodes.exists(), output)
        self.assertFalse(self.trace.exists(), output)

    def test_internal_entry_cannot_skip_an_available_regression_module(self):
        self.regression.write_text("raise SystemExit('unexpected module execution')\n")
        process = self.launch("success")
        output, _ = process.communicate(timeout=12)
        self.assertNotEqual(process.returncode, 0, output)
        self.assertNotIn("unexpected module execution", output)
        self.assertFalse(self.npm.exists(), output)
        self.assertFalse(self.trace.exists(), output)

    def test_lockfile_install_failure_stops_before_any_fixture_or_harness(self):
        self.shim("npm", 'printf "%s\\n" "$*" > "$UNO_TEST_NPM"; exit 7')
        process = self.launch("success")
        output, _ = process.communicate(timeout=12)
        self.assertEqual(process.returncode, 1, output)
        self.assertEqual(self.npm.read_text().strip(), "ci --prefix test/ui --no-audit --no-fund")
        self.assertFalse(self.nodes.exists(), output)
        self.assertFalse(self.trace.exists(), output)

    def test_single_harness_shard_skips_unassigned_fixtures(self):
        process = self.launch("success", shard=(0, len(self.expected)))
        output, _ = process.communicate(timeout=15)
        self.assertEqual(process.returncode, 0, output)
        self.assertEqual(self.nodes.read_text().splitlines(), [shlex.split(self.expected[0])[1]])
        self.assertEqual(self.modes.read_text().splitlines(), self.expected_modes[:1])

    def test_a_harness_that_fails_fails_the_run(self):
        # The failure-becomes-a-pass hole: with run() swallowing its status the
        # script exits 0 with every harness red, and the interface job is green
        # while the interface was never exercised.
        process = self.launch("fail_middle")
        output, _ = process.communicate(timeout=self.suite_timeout)
        self.assertNotEqual(process.returncode, 0, output)
        self.assertIn("FAILED: node test/ui/chat-load.js", output)

    def test_the_last_harness_failing_fails_the_run(self):
        # `exit $fail` is the last line: a rewrite that returns the last command's
        # status instead loses every earlier failure and this one with it.
        process = self.launch("fail_last")
        output, _ = process.communicate(timeout=self.suite_timeout)
        self.assertNotEqual(process.returncode, 0, output)
        self.assertIn("FAILED: " + self.expected[-1], output)

    def test_starts_ordinary_fixtures_and_the_static_site_then_reaps_them(self):
        # Exercise the public command with a lightweight stand-in regression.
        self.regression.write_text(
            "from pathlib import Path\nPath('regression-ran').touch()\n"
        )
        process = self.launch("success", child=False)
        output, _ = process.communicate(timeout=self.suite_timeout)
        self.assertEqual(process.returncode, 0, output)
        self.assertTrue((self.path / "regression-ran").exists(), output)
        self.assertIn("test/ui/test.js", self.nodes.read_text())
        self.assertIn("test/ui/site.js", self.nodes.read_text())
        executed = [line[4:] for line in output.splitlines() if line.startswith("--- node ")]
        self.assertEqual(executed, self.expected)
        self.assertEqual(self.modes.read_text().splitlines(), self.expected_modes)
        timings = [line for line in output.splitlines() if line.startswith("harness time: ")]
        self.assertEqual(len(timings), len(self.expected))
        # The timing line carries the shard now, between the port and the harness,
        # so this asserts the fields it is about rather than one exact spelling of
        # the whole line.
        self.assertTrue(any(
            "group=0" in line and "mode=none" in line and "port=0" in line
            and line.rstrip().endswith("test/ui/avatar.js")
            for line in timings), timings)
        ports = set()
        for line in self.trace.read_text().splitlines():
            port, pid = map(int, line.split())
            ports.add(port)
            with self.assertRaises(ProcessLookupError):
                os.kill(pid, 0)
        self.assertIn(self.first, ports)
        self.assertIn(self.site, ports)


if __name__ == "__main__":
    unittest.main()
