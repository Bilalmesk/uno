import base64
import hashlib
import queue
import socket
import sys
import threading
import unittest
from unittest.mock import patch

import verify as m

TOKEN = "ab" * 16


class HarnessSafety(unittest.TestCase):
    def test_only_exact_fixture_page(self):
        self.assertTrue(m.is_fixture_page(f"http://uno.localhost/index.html?t={TOKEN}#peer=user:1"))
        for address in [
            f"https://uno.localhost/index.html?t={TOKEN}",
            f"http://uno.localhost.example/index.html?t={TOKEN}",
            f"http://uno.localhost:7777/index.html?t={TOKEN}",
            f"http://u@uno.localhost/index.html?t={TOKEN}",
            f"http://uno.localhost/resource?t={TOKEN}",
            f"http://uno.localhost/index.html?q=1&t={TOKEN}",
            "http://uno.localhost/index.html?t=wrong",
            "http://[invalid",
            "",
            None,
        ]:
            self.assertFalse(m.is_fixture_page(address), address)

    def test_verdict_wants_every_expected_case_and_nothing_else(self):
        passing = {label: "PASS" for label in m.EXPECTED_CASES}
        self.assertEqual(m.verdict(passing), 0)
        # A failing case is named, not counted.
        one_failed = dict(passing, **{"03-themed-title-quit": "FAIL: something"})
        self.assertEqual(m.verdict(one_failed), 1)
        # An extra case is a set change, not a silent pass.
        self.assertEqual(m.verdict(dict(passing, **{"11-new": "PASS"})), 1)
        # So is a missing one.
        missing = dict(passing)
        missing.pop("10-title-close-quit-no-escape")
        self.assertEqual(m.verdict(missing), 1)
        # And the baseline case is required, not exempt.
        self.assertIn("09-baseline-external-with-native-open", m.EXPECTED_CASES)

    def test_baseline_patch_adds_only_the_probe_flag(self):
        """The baseline carries the debugger and nothing else.

        A future edit that widened this patch would quietly change what the
        before half of a before-and-after measures, which is the one thing the
        eleven cases exist to prevent.
        """
        from pathlib import Path

        patch = (Path(__file__).resolve().parent / "baseline-probe-port.patch").read_text(
            encoding="utf-8"
        )
        files = [line for line in patch.splitlines() if line.startswith("+++ ")]
        self.assertEqual(files, ["+++ b/shell/src/main.rs"], "the patch touches more than one file")
        added = [l[1:] for l in patch.splitlines() if l.startswith("+") and not l.startswith("+++")]
        removed = [l[1:] for l in patch.splitlines() if l.startswith("-") and not l.startswith("---")]
        joined = "\n".join(added)
        # The two functions and the builder prologue are the whole change.
        self.assertIn("fn probe_browser_args(probe: bool, port: Option<&str>) -> Option<String> {", joined)
        self.assertIn("fn developer_probe_args() -> Option<String> {", joined)
        self.assertIn("let mut webview_builder = WebViewBuilder::new();", joined)
        self.assertIn("webview_builder = webview_builder.with_additional_browser_args(args);", joined)
        self.assertIn('std::env::var("UNO_DEV_PROBE")', joined)
        self.assertIn('std::env::var("UNO_DEV_PROBE_PORT")', joined)
        self.assertIn("--remote-debugging-address=127.0.0.1", joined)
        # The only line replaced is the one that opened the builder chain.
        self.assertEqual(removed, ["    let webview = WebViewBuilder::new()"])
        # And nothing of the close path travels with it.
        for forbidden in (
            "UNO_CLOSE_ANSWER",
            "native_close_dialog",
            "MessageDialog",
            "ClosePlan",
            "set_pref",
            "with_window_icon",
            "fn close",
        ):
            self.assertNotIn(forbidden, joined, forbidden)

    def test_uploaded_log_keeps_only_launch_evidence(self):
        import tempfile
        from pathlib import Path

        # Real lines, as log_line writes them: every line carries the "shell: "
        # prefix and most messages repeat it inside.
        log = "\n".join([
            "shell: probe: asked WebView2 for a loopback debugger: --remote-debugging-port=19011",
            "shell: shell: started pid=12 core=C:\\temp\\uno.exe",
            "shell: shell: core spawned pid=13",
            "shell: page: first request /index.html",
            "shell: navigation: handed to the browser: https://example.test/a?t=" + TOKEN + "#x",
            "shell: asset: nothing is served at /missing.js",
            "shell: bridge: page token accepted",
            "shell: icon: 32px taken from the exe's own resource",
            "shell: some unrelated line that must not be published",
        ]) + "\n"
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "uno.log"
            path.write_text(log, encoding="utf-8")
            kept = m.filtered_log(path)
        self.assertIn(
            "shell: probe: asked WebView2 for a loopback debugger: --remote-debugging-port=19011", kept
        )
        self.assertIn("shell: shell: started pid=12 core=C:\\temp\\uno.exe", kept)
        self.assertIn("shell: page: first request /index.html", kept)
        self.assertIn("shell: navigation: handed to the browser: https://example.test/a", kept)
        self.assertIn("shell: asset: nothing is served at /missing.js", kept)
        self.assertIn("shell: bridge: page token accepted", kept)
        self.assertEqual(len(kept), 7)
        joined = "\n".join(kept)
        self.assertNotIn(TOKEN, joined)
        self.assertNotIn("unrelated", joined)
        self.assertNotIn("icon:", joined)

    def test_only_loopback_cdp(self):
        self.assertTrue(m.is_fixture_socket("ws://127.0.0.1:19011/devtools/page/A-1", 19011))
        for address in [
            "ws://localhost:19011/devtools/page/A-1",
            "ws://127.0.0.1:19012/devtools/page/A-1",
            "ws://192.0.2.1:19011/devtools/page/A-1",
            "ws://127.0.0.1:19011/devtools/browser/A-1",
            "ws://127.0.0.1:19011/devtools/page/A-1?q=1",
            "ws://127.0.0.1:19011/devtools/page/A-1#surprise",
            "wss://127.0.0.1:19011/devtools/page/A-1",
            None,
        ]:
            self.assertFalse(m.is_fixture_socket(address, 19011), address)

    def test_loopback_websocket_handles_masking_fragments_and_ping(self):
        errors = queue.Queue()
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            listener.listen()
            listener.settimeout(3)
            port = listener.getsockname()[1]

            def fake_webview():
                try:
                    conn, _ = listener.accept()
                    with conn, conn.makefile("rb") as stream:
                        conn.settimeout(3)
                        self.assertTrue(stream.readline().startswith(b"GET /devtools/page/check "))
                        header = {}
                        while (line := stream.readline()) != b"\r\n":
                            name, value = line.split(b":", 1)
                            header[name.lower()] = value.strip()
                        key = header[b"sec-websocket-key"]
                        accept = base64.b64encode(hashlib.sha1(key + b"258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest())
                        conn.sendall(b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + b"\r\n\r\n")

                        def client_frame():
                            first, length = stream.read(2)
                            self.assertTrue(length & 128)
                            mask = stream.read(4)
                            data = stream.read(length & 127)
                            return first, bytes(byte ^ mask[i % 4] for i, byte in enumerate(data))

                        self.assertEqual(client_frame(), (0x81, b"request"))
                        conn.sendall(b"\x01\x03abc\x89\x01x\x80\x03def")
                        self.assertEqual(client_frame(), (0x8a, b"x"))
                except BaseException as exc:
                    errors.put(exc)

            worker = threading.Thread(target=fake_webview)
            worker.start()
            try:
                ws = m.LoopbackWebSocket(f"ws://127.0.0.1:{port}/devtools/page/check", port)
                try:
                    ws.send("request")
                    self.assertEqual(ws.recv(), "abcdef")
                finally:
                    ws.close()
            finally:
                worker.join(4)
            self.assertFalse(worker.is_alive())
            if not errors.empty():
                raise errors.get()

    def test_default_refuses_non_hosted_or_self_hosted(self):
        for env in [{}, {"GITHUB_ACTIONS": "true", "RUNNER_OS": "Windows"},
                    {"GITHUB_ACTIONS": "true", "RUNNER_OS": "Windows", "RUNNER_ENVIRONMENT": "self-hosted"},
                    {"GITHUB_ACTIONS": "true", "RUNNER_OS": "Linux", "RUNNER_ENVIRONMENT": "github-hosted"}]:
            self.assertFalse(m.isolated(env, False))
        self.assertTrue(m.isolated(
            {"GITHUB_ACTIONS": "true", "RUNNER_OS": "Windows", "RUNNER_ENVIRONMENT": "github-hosted"}, False))

    def test_linux_cannot_launch_any_fixture_even_with_vm_flag(self):
        if m.os.name == "nt":
            self.skipTest("this test is the non-Windows refusal")
        args = ["proof", "--root", ".", "--baseline", "not-present-a", "--candidate", "not-present-b",
                "--baseline-sha", "0"*40, "--candidate-sha", "1"*40, "--out", "not-created",
                "--confirm-disposable-windows-vm", "--execute"]
        with patch.object(sys, "argv", args), patch.object(m.subprocess, "Popen") as spawn:
            with self.assertRaisesRegex(AssertionError, "requires explicit execution"):
                m.main()
            spawn.assert_not_called()


class ExternalQuitWaits(unittest.TestCase):
    """The two shells answer "is it gone" differently, so the check must too.

    Main's helper waits on the shell's own process handle, so its exit is already
    done when it returns and an immediate poll is the assertion. The pinned
    baseline's helper waits on the single-instance mutex, which is signalled while
    the process is still tearing down, so an immediate poll there is a race: it
    passed every run until it failed one at the release gate.
    """

    class Helper:
        def __init__(self, code=0):
            self.code, self.killed = code, False

        def wait(self, timeout=None):
            return self.code

        def poll(self):
            return None

        def kill(self):
            self.killed = True

    def app(self, baseline, exits, helper_code=0):
        from pathlib import Path

        app = m.App.__new__(m.App)
        app.baseline, app.core = baseline, None
        app.exe, app.fixture, app.env = Path("uno-shell.exe"), Path("."), {}
        remaining = list(exits)

        class Proc:
            def poll(_self):
                return remaining.pop(0) if len(remaining) > 1 else remaining[0]

        class Win:
            def live(_self, core):
                return False

        app.proc, app.win = Proc(), Win()
        self.helper = self.Helper(helper_code)
        return app

    def quit(self, app, wait=0.2):
        with patch.object(m.subprocess, "Popen", return_value=self.helper), \
                patch.object(m, "BASELINE_EXIT_WAIT", wait):
            app.external_quit()

    def test_the_candidate_must_be_gone_when_the_helper_returns(self):
        app = self.app(baseline=False, exits=[None])
        with self.assertRaisesRegex(AssertionError, "still running"):
            self.quit(app)

    def test_the_baseline_may_be_gone_a_moment_later(self):
        # The failure that reached the release gate: the helper returned 0 and the
        # shell was still tearing down.
        self.quit(self.app(baseline=True, exits=[None, None, 0]))

    def test_the_baseline_must_still_exit_cleanly(self):
        app = self.app(baseline=True, exits=[1])
        with self.assertRaisesRegex(AssertionError, "non-zero"):
            self.quit(app)

    def test_the_baseline_is_not_waited_for_forever(self):
        app = self.app(baseline=True, exits=[None])
        with self.assertRaisesRegex(TimeoutError, "did not exit"):
            self.quit(app)

    def test_a_helper_that_reports_failure_is_not_an_exit(self):
        app = self.app(baseline=True, exits=[None], helper_code=1)
        with self.assertRaisesRegex(AssertionError, "failed to retire"):
            self.quit(app)


class ColdTargetWait(unittest.TestCase):
    """A cold profile is slow; a dead shell is not slow, it is over."""

    def test_a_target_ends_the_wait(self):
        self.assertEqual(m.await_target(lambda: "page", lambda: True), "page")

    def test_a_dead_shell_ends_the_wait_early(self):
        import time

        began = time.monotonic()
        self.assertIsNone(m.await_target(lambda: None, lambda: False, seconds=30))
        self.assertLess(time.monotonic() - began, 5, "a dead shell was waited out to the deadline")

    def test_a_live_shell_is_waited_for_but_not_forever(self):
        import time

        began = time.monotonic()
        self.assertIsNone(m.await_target(lambda: None, lambda: True, seconds=0.2))
        self.assertLess(time.monotonic() - began, 5)


if __name__ == "__main__":
    unittest.main()
