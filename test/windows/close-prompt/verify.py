#!/usr/bin/env python3
"""Private Windows conformance harness. No executable runs on import."""
from __future__ import annotations

import argparse
import base64
import ctypes as C
from ctypes import wintypes as W
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import tempfile
import time
from urllib.parse import urlsplit
from urllib.request import ProxyHandler, build_opener

from preflight import check as preflight_check

TIMEOUT = 35.0
# The first target of a cold WebView2 profile is slower than every later
# one; the wait still ends early when the shell is gone.
TARGET_TIMEOUT = 75.0
# How long the pinned baseline's shell may take to be gone after its helper
# returns. Its helper waits on the single-instance mutex rather than the process,
# so the exit lands a moment later; main's helper waits on the process handle and
# is checked immediately.
BASELINE_EXIT_WAIT = TIMEOUT
BUILD = re.compile(r"^[0-9a-f]{40}$")
CDP_PATH = re.compile(r"^/devtools/page/[A-Za-z0-9_-]+$")
SELECTORS = {"#tb-close", "#window-close-keep", "#window-close-quit"}
OPENER = build_opener(ProxyHandler({}))


def require(condition, message):
    if not condition:
        raise AssertionError(message)


def await_(read, label, seconds=TIMEOUT):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        value = read()
        if value:
            return value
        time.sleep(0.09)
    raise TimeoutError(label)


def await_target(find, alive, seconds=TARGET_TIMEOUT):
    """The first WebView2 target of a cold profile, bounded by the shell's life.

    Two different faults, and the wait answers them differently. A profile that
    is still being built needs more time than a warm one, so the bound is wider
    than the rest of the probe uses. A shell that has exited will never open the
    port, so waiting the rest of the bound would turn a dead app into a slow one
    and print the wrong sentence.
    """
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        page = find()
        if page:
            return page
        if not alive():
            return None
        time.sleep(0.09)
    return None


def is_fixture_page(raw):
    try:
        u = urlsplit(raw)
        return (u.scheme, u.netloc, u.path) == ("http", "uno.localhost", "/index.html") and bool(
            re.fullmatch(r"t=[0-9a-f]{32}", u.query)
        )
    except (TypeError, ValueError):
        return False


def page_without_query(raw):
    """A page URL with its query stripped: the query carries the IPC token."""
    try:
        u = urlsplit(raw)
    except (TypeError, ValueError):
        return "<unparsable>"
    return f"{u.scheme}://{u.netloc}{u.path}"


def is_fixture_socket(raw, port):
    try:
        u = urlsplit(raw)
        return (u.scheme, u.netloc) == ("ws", f"127.0.0.1:{port}") and bool(
            CDP_PATH.fullmatch(u.path)
        ) and not u.query and not u.fragment
    except (TypeError, ValueError):
        return False


TOKEN_IN_TEXT = re.compile(r"t=[0-9a-f]{32}")

# The command lines of the last launch, kept for the result file so a failed run
# leaves the evidence behind as an artifact.
LAST_WEBVIEW2: list[str] = []


def webview2_children(shell_pid):
    """The shell's child processes with their command lines, tokens masked.

    Whether --remote-debugging-port reached WebView2 is the first question a
    failed CDP wait raises, and the process table answers it without guessing.
    """
    script = (
        f"Get-CimInstance Win32_Process -Filter \"ParentProcessId={shell_pid}\" | "
        "ForEach-Object { '{0}`t{1}' -f $_.Name, ($_.CommandLine -replace '\r?\n', ' ') }"
    )
    try:
        done = subprocess.run(
            [system_powershell(), "-NoProfile", "-NonInteractive", "-Command", script],
            check=False, timeout=20, capture_output=True, text=True,
        )
    except (OSError, subprocess.SubprocessError):
        return []
    out = []
    for line in (done.stdout or "").splitlines():
        if not line.strip():
            continue
        out.append(TOKEN_IN_TEXT.sub("t=<token>", line.strip()))
    return out


# The shell log is uploaded when a probe fails, and this repository is public.
# Only lines that can carry launch evidence are kept, and a URL on one of them
# loses its query and fragment before it is written. The IPC token is never
# logged by the shell in the first place: an internal navigation returns before
# the navigation handler logs anything, and the token check logs only whether it
# matched.
LOG_KEEP = (
    "probe: ",
    "shell: started pid=",
    "shell: core spawned pid=",
    "shell: the core did not start",
    "shell: another Uno holds the name",
    "page: first request ",
    "asset: nothing is served at ",
    "bridge: page token accepted",
    "bridge: refused a message without the page token",
    "navigation: handed to the browser: ",
    "blocked navigation: ",
    "blocked handoff to the OS: ",
    "close: ",
)
URL_TAIL = re.compile(r"(https?://[^\s?#]+)[^\s]*")


def filtered_log(path):
    """The shell log's launch evidence, with URL queries and fragments removed."""
    kept = []
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return kept
    for line in text.splitlines():
        line = line.rstrip()
        # The shell prefixes every line with "shell: " and most messages then
        # repeat it, so match on the message and write the line as it arrived.
        body = line[len("shell: "):] if line.startswith("shell: ") else line
        if not any(body.startswith(prefix) for prefix in LOG_KEEP):
            continue
        kept.append(URL_TAIL.sub(r"\1", line))
    return kept


def report_webview2(shell_pid):
    """Print what the runtime was actually started with, once per launch."""
    children = webview2_children(shell_pid)
    global LAST_WEBVIEW2
    LAST_WEBVIEW2 = children
    debug = [c for c in children if "remote-debugging-port" in c]
    print(f"webview2 children of {shell_pid}: {len(children)}")
    for child in children:
        print(f"  {child}")
    print(
        "webview2 debug flag: "
        + ("present" if debug else "absent from every child command line")
    )


def system_powershell():
    return str(Path(os.environ["SystemRoot"]) / "System32" / "WindowsPowerShell" / "v1.0" / "powershell.exe")


def isolated(host_env, explicit_vm):
    return explicit_vm or (
        host_env.get("GITHUB_ACTIONS") == "true"
        and host_env.get("RUNNER_OS") == "Windows"
        and host_env.get("RUNNER_ENVIRONMENT") == "github-hosted"
    )


class Win:
    def __init__(self):
        self.u = C.WinDLL("user32", use_last_error=True)
        self.k = C.WinDLL("kernel32", use_last_error=True)
        self.callback = C.WINFUNCTYPE(W.BOOL, W.HWND, W.LPARAM)
        self._bind(self.u, "EnumWindows", W.BOOL, self.callback, W.LPARAM)
        self._bind(self.u, "GetWindowThreadProcessId", W.DWORD, W.HWND, C.POINTER(W.DWORD))
        self._bind(self.u, "IsWindowVisible", W.BOOL, W.HWND)
        self._bind(self.u, "GetWindowTextW", C.c_int, W.HWND, W.LPWSTR, C.c_int)
        self._bind(self.u, "GetClassNameW", C.c_int, W.HWND, W.LPWSTR, C.c_int)
        self._bind(self.u, "GetDlgItem", W.HWND, W.HWND, C.c_int)
        self._bind(self.u, "SetForegroundWindow", W.BOOL, W.HWND)
        self._bind(self.u, "PostMessageW", W.BOOL, W.HWND, W.UINT, W.WPARAM, W.LPARAM)
        self._bind(self.u, "SendMessageTimeoutW", W.LPARAM, W.HWND, W.UINT,
                   W.WPARAM, W.LPARAM, W.UINT, W.UINT, C.POINTER(C.c_size_t))
        self._bind(self.k, "OpenProcess", W.HANDLE, W.DWORD, W.BOOL, W.DWORD)
        self._bind(self.k, "OpenMutexW", W.HANDLE, W.DWORD, W.BOOL, W.LPCWSTR)
        self._bind(self.k, "OpenEventW", W.HANDLE, W.DWORD, W.BOOL, W.LPCWSTR)
        self._bind(self.k, "QueryFullProcessImageNameW", W.BOOL, W.HANDLE, W.DWORD, W.LPWSTR, C.POINTER(W.DWORD))
        self._bind(self.k, "WaitForSingleObject", W.DWORD, W.HANDLE, W.DWORD)
        self._bind(self.k, "TerminateProcess", W.BOOL, W.HANDLE, W.UINT)
        self._bind(self.k, "CloseHandle", W.BOOL, W.HANDLE)

    @staticmethod
    def _bind(dll, name, result, *args):
        api = getattr(dll, name)
        api.restype, api.argtypes = result, args

    def require_clean_namespace(self):
        for api, name in ((self.k.OpenMutexW, r"Local\uno-single-instance"),
                          (self.k.OpenEventW, r"Local\uno-quit-request")):
            C.set_last_error(0)
            handle = api(0x00100000, False, name)
            if handle:
                self.k.CloseHandle(handle)
                raise AssertionError("an existing Uno owns the test desktop singleton")
            require(C.get_last_error() == 2, "the test desktop singleton cannot safely be inspected")

    def pid(self, hwnd):
        p = W.DWORD()
        self.u.GetWindowThreadProcessId(hwnd, C.byref(p))
        return p.value

    def text(self, hwnd, klass=False):
        buf = C.create_unicode_buffer(260)
        call = self.u.GetClassNameW if klass else self.u.GetWindowTextW
        call(hwnd, buf, len(buf))
        return buf.value

    def windows(self, pid, title, dialog=False):
        found = []

        @self.callback
        def record(hwnd, _):
            if self.pid(hwnd) == pid and self.u.IsWindowVisible(hwnd) and self.text(hwnd) == title:
                native = self.text(hwnd, True) == "#32770"
                if native == dialog:
                    found.append(hwnd)
            return True

        self.u.EnumWindows(record, 0)
        require(len(found) < 2, "multiple matching close windows")
        return found[0] if found else None

    def close_main(self, hwnd, pid):
        require(self.pid(hwnd) == pid and self.u.IsWindowVisible(hwnd), "main-window identity changed")
        require(self.u.PostMessageW(hwnd, 0x0010, 0, 0), "WM_CLOSE not posted")

    def answer(self, hwnd, pid, action):
        require(self.pid(hwnd) == pid and self.text(hwnd, True) == "#32770" and self.text(hwnd) == "Close Uno",
                "native dialog identity changed")
        ctl = self.u.GetDlgItem(hwnd, {"yes": 6, "no": 7}[action])
        require(ctl and self.pid(ctl) == pid, "explicit native Yes/No control not available")
        self.u.SetForegroundWindow(hwnd)
        out = C.c_size_t()
        require(self.u.SendMessageTimeoutW(ctl, 0x00F5, 0, 0, 2, 2500, C.byref(out)),
                "native button invocation timed out")

    def open_core(self, pid, exact_path):
        h = self.k.OpenProcess(0x00101001, False, pid)  # synchronize, query limited, terminate (cleanup only)
        require(bool(h), "synthetic core did not start")
        try:
            buf = C.create_unicode_buffer(32768)
            size = W.DWORD(len(buf))
            require(self.k.QueryFullProcessImageNameW(h, 0, buf, C.byref(size)), "core image identity could not be verified")
            require(Path(buf.value).resolve() == exact_path.resolve(), "would operate on a non-fixture core")
            return h
        except BaseException:
            self.k.CloseHandle(h)
            raise

    def live(self, handle):
        result = self.k.WaitForSingleObject(handle, 0)
        require(result in (0, 258), "process state could not be verified")
        return result == 258


class LoopbackWebSocket:
    """Small stdlib-only CDP client for a verified local WebView2 endpoint."""
    def __init__(self, url, port, connect_timeout=5, handshake_timeout=20):
        require(is_fixture_socket(url, port), "CDP socket is not the exact loopback fixture")
        # The bound is a parameter because a cold runtime on a loaded runner can
        # take longer to open its debug port than any DOM query; five seconds
        # stays the default so every existing caller is unchanged.
        self.sock = socket.create_connection(("127.0.0.1", port), timeout=connect_timeout)
        self.connect_timeout = connect_timeout
        # The upgrade is a separate wait with its own failure: the runtime can
        # accept the connection and still not answer the handshake, and that is
        # a different fault from never opening the port. Five seconds is the
        # connect bound; the handshake gets its own, because a debug endpoint
        # that has accepted a socket has already proved it is there.
        self.sock.settimeout(handshake_timeout)
        self.handshake_timeout = handshake_timeout
        self.stream = self.sock.makefile("rb")
        try:
            key = base64.b64encode(os.urandom(16)).decode("ascii")
            path = urlsplit(url).path
            self.sock.sendall((
                f"GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n"
                f"Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\n"
                "Sec-WebSocket-Version: 13\r\n\r\n"
            ).encode("ascii"))
            try:
                status = self.stream.readline(512).split()
            except TimeoutError:
                raise TimeoutError(
                    f"the WebSocket upgrade was not answered within {handshake_timeout}s "
                    "although the port accepted the connection") from None
            require(len(status) >= 2 and status[1] == b"101", "CDP upgrade refused")
            headers = {}
            for _ in range(32):
                line = self.stream.readline(1024)
                if line == b"\r\n":
                    break
                name, sep, value = line.partition(b":")
                require(bool(sep), "invalid CDP upgrade header")
                headers[name.lower()] = value.strip()
            else:
                raise AssertionError("oversized CDP upgrade headers")
            expected = base64.b64encode(hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode("ascii")).digest())
            require(headers.get(b"sec-websocket-accept") == expected, "CDP upgrade signature was wrong")
        except BaseException:
            self.close()
            raise

    def set_timeout(self, seconds):
        """The socket timeout is the deadline for every read, not only the connect.

        A call that may legitimately wait longer than the connect bound has to
        widen it, or it dies as "timed out" before its own deadline: the control
        did exactly that, waiting on a getUserMedia that never resolves because
        the build has no permission handler to answer it.
        """
        self.sock.settimeout(seconds)

    def _write(self, opcode, payload):
        require(len(payload) <= 1 << 20, "oversized CDP frame")
        n = len(payload)
        size = bytes([128 | n]) if n < 126 else b"\xfe" + n.to_bytes(2, "big") if n < 65536 else b"\xff" + n.to_bytes(8, "big")
        mask = os.urandom(4)
        self.sock.sendall(bytes([0x80 | opcode]) + size + mask + bytes(x ^ mask[i % 4] for i, x in enumerate(payload)))

    def send(self, text):
        self._write(1, text.encode("utf-8"))

    def _read(self, n):
        b = self.stream.read(n)
        require(len(b) == n, "CDP socket closed early")
        return b

    def recv(self):
        content = b""
        opcode = None
        for _ in range(256):
            first, second = self._read(2)
            require(not (first & 0x70 or second & 0x80), "unexpected CDP frame format")
            kind, n = first & 15, second & 127
            if n == 126:
                n = int.from_bytes(self._read(2), "big")
            elif n == 127:
                n = int.from_bytes(self._read(8), "big")
            require(n <= 1 << 20 and n + len(content) <= 1 << 20, "oversized CDP response")
            frame = self._read(n)
            if kind == 8:
                raise EOFError("CDP socket closed")
            if kind == 9:
                require(n <= 125, "invalid CDP ping")
                self._write(10, frame)
                continue
            if kind == 10:
                continue
            require((opcode is None and kind == 1) or (opcode == 1 and kind == 0), "unexpected CDP response")
            opcode = 1
            content += frame
            if first & 128:
                return content.decode("utf-8")
        raise AssertionError("CDP response had too many frames")

    def close(self):
        self.stream.close()
        self.sock.close()


def listeners(port):
    """What the platform says is listening on a port, at this moment.

    Used when a connect fails: "nothing was listening" and "something was
    listening but not yet answering" are different faults, and the difference is
    the whole question when a cold runtime is slow to open its debug port.
    """
    try:
        done = subprocess.run(
            [system_powershell(), "-NoProfile", "-NonInteractive", "-Command",
             f"Get-NetTCPConnection -State Listen -LocalPort {int(port)} -ErrorAction SilentlyContinue | "
             "Select-Object -Property LocalAddress,LocalPort,OwningProcess | Format-Table -AutoSize | Out-String"],
            capture_output=True, text=True, timeout=12)
        text = (done.stdout or "").strip()
        return text or f"nothing is listening on port {port}"
    except Exception as exc:  # the check must never be the thing that breaks the run
        return f"the listener on port {port} could not be read: {type(exc).__name__}: {exc}"


class Cdp:
    def __init__(self, port, shell_pid, alive, connect_timeout=5, retry_timeout=20):
        # The three ways this can fail are different faults with different fixes,
        # and one sentence for all of them is not a diagnosis. Keep the last state
        # seen and put it in the timeout message.
        state = {"seen": "no listener on the debug port"}

        def find():
            try:
                with OPENER.open(f"http://127.0.0.1:{port}/json/list", timeout=0.35) as f:
                    data = json.load(f)
            except (OSError, ValueError):
                state["seen"] = "no listener on the debug port"
                return None
            pages = [p for p in data if p.get("type") == "page" and is_fixture_page(p.get("url"))]
            require(len(pages) < 2, "ambiguous WebView targets")
            if pages:
                return pages[0]
            listed = [page_without_query(p.get("url")) for p in data if p.get("type") == "page"]
            state["seen"] = (
                "the debug port is listening and lists no page target"
                if not listed
                else "the debug port lists page targets that are not the fixture document: "
                + ", ".join(sorted(set(listed)))
            )
            return None

        # A cold first launch builds the WebView2 profile before the runtime
        # opens its debug port, and on a loaded runner that outlasts the window
        # the rest of the probe needs: a full 35-second wait saw no listener at
        # all on a first case, with the shell alive and its webview children
        # already running. So the bound is wider and the wait ends the moment the
        # shell itself is gone, which is a different fault with a different
        # sentence rather than more patience.
        p = await_target(find, alive)
        if p is None:
            # Printed, not raised: the case handler scrubs exception text that
            # carries a URL, and the whole point here is to name the spelling the
            # runtime used. The query is stripped, so no IPC token is printed.
            print("cdp state: " + state["seen"], flush=True)
            if not alive():
                print("cdp state: the shell had already exited, so no target could appear", flush=True)
            raise TimeoutError("real WebView2 CDP fixture target did not start")
        # Fail closed before opening a socket if another desktop owns the listener
        # or the platform does not honor the requested loopback binding.
        check = (
            f"$r=Get-NetTCPConnection -State Listen -LocalPort {port} -ErrorAction Stop;"
            "if($r | Where-Object {$_.LocalAddress -notin @('127.0.0.1','::1')}){exit 6};"
            "foreach($o in $r){$p=[int]$o.OwningProcess;$seen=@();"
            f"while($p -and $p -ne {shell_pid} -and $p -notin $seen)"
            "{$seen+=$p;$p=(Get-CimInstance Win32_Process -Filter \"ProcessId=$p\").ParentProcessId};"
            f"if($p -ne {shell_pid}){{exit 7}}"
            "};exit 0"
        )
        subprocess.run([system_powershell(), "-NoProfile", "-NonInteractive", "-Command", check],
                       check=True, timeout=12, capture_output=True)
        uri = p.get("webSocketDebuggerUrl")
        require(is_fixture_socket(uri, port), "non-loopback or unrecognized CDP endpoint")
        # One retry, and what was listening on each attempt, because a connect
        # that times out on a cold runtime has two very different readings: no
        # listener at all (the runtime never opened its port) or a listener that
        # appeared just after the bound expired (the bound was too short). The
        # record says which, so the fix is a decision rather than a guess.
        self.connect_attempts = []
        for attempt, bound in enumerate((connect_timeout, retry_timeout)):
            try:
                self.ws = LoopbackWebSocket(uri, port, bound, handshake_timeout=max(bound, 20))
                self.connect_attempts.append(f"attempt {attempt + 1}: connected within {bound}s")
                break
            except OSError as exc:
                self.connect_attempts.append(
                    f"attempt {attempt + 1} ({bound}s): {type(exc).__name__}: {exc}; listening: {listeners(port)}")
                if attempt:
                    raise
        self.counter = 0

    def call(self, method, **params):
        # The bound is a parameter because a cold getUserMedia on a loaded runner
        # is slower than any DOM query, and the worst legitimate case is what a
        # bound comes from. Eight seconds stays the default, so every existing
        # caller is unchanged.
        timeout = params.pop("timeout", 8)
        self.counter += 1
        i = self.counter
        # The socket's own timeout has to cover the call's whole bound. Without
        # this the socket dies at the connect bound - five seconds - and a call
        # that was allowed twenty-five reports "timed out", which is a harness
        # fault wearing the costume of a result.
        self.ws.set_timeout(timeout + 1)
        try:
            self.ws.send(json.dumps({"id": i, "method": method, "params": params}))
            until = time.monotonic() + timeout
            while time.monotonic() < until:
                msg = json.loads(self.ws.recv())
                if msg.get("id") != i:
                    continue
                # Do not print CDP URLs or payloads: the document query has an IPC token.
                require("error" not in msg, f"CDP {method} refused")
                return msg.get("result", {})
        finally:
            self.ws.set_timeout(self.ws.connect_timeout)
        raise TimeoutError(f"CDP reply timeout: {method}")

    def js(self, expression):
        r = self.call("Runtime.evaluate", expression=expression, returnByValue=True)
        require("exceptionDetails" not in r, "DOM query could not execute")
        return r.get("result", {}).get("value")

    def click(self, selector):
        require(selector in SELECTORS, "unrecognized fixture selector")
        rect = self.js(f"""(() => {{
            const e=document.querySelector({json.dumps(selector)});
            const r=e?.getBoundingClientRect();
            if(!r || !r.width || !r.height)return null;
            const x=r.x+r.width/2,y=r.y+r.height/2;
            return e===document.elementFromPoint(x,y)?{{x,y}}:null;
        }})()""")
        require(bool(rect), "expected renderer choice is not hit-testable")
        for kind in ("mousePressed", "mouseReleased"):
            self.call("Input.dispatchMouseEvent", type=kind, x=rect["x"], y=rect["y"], button="left", clickCount=1)

    def escape(self):
        for kind in ("keyDown", "keyUp"):
            self.call("Input.dispatchKeyEvent", type=kind, key="Escape", code="Escape", windowsVirtualKeyCode=27)

    def close(self):
        self.ws.close()


class App:
    def __init__(self, win, fixture, shell_source, stub, *, preference=None, baseline=False):
        self.win, self.fixture = win, fixture
        # Which shell this fixture runs decides what an immediate exit means; see
        # external_quit.
        self.baseline = baseline
        self.exe, self.stub = fixture / "uno-shell.exe", fixture / "uno.exe"
        self.proc = self.cdp = self.core = None
        fixture.mkdir()
        shutil.copyfile(shell_source, self.exe)
        shutil.copyfile(stub, self.stub)
        self.appstate = fixture / "roaming" / "uno"
        self.appstate.mkdir(parents=True)
        self.log = self.appstate / "uno.log"
        self.pref = self.appstate / "shell.txt"
        if preference is not None:
            self.pref.write_bytes(preference)
        self.env = os.environ.copy()
        for key in ("UNO_CLOSE_ANSWER", "UNO_DEV_PROBE", "UNO_MEDIA_PROBE", "UNO_DEV_PROBE_PORT",
                    "WEBVIEW2_PIPE_FOR_SCRIPT_DEBUGGER"):
            self.env.pop(key, None)
        self.env.update(APPDATA=str(self.appstate.parent), LOCALAPPDATA=str(fixture / "local"),
                        UNO_STUB_DIR=str(fixture), WEBVIEW2_USER_DATA_FOLDER=str(fixture / "webview"))
        (fixture / "local").mkdir()
        self.port = self.hwnd = None

    def start(self, web=True, connect_timeout=5):
        self.win.require_clean_namespace()
        require(self.proc is None, "an earlier fixture process is still registered")
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            self.port = s.getsockname()[1]
        # The shell asks WebView2 for the debugger itself: wry passes its own
        # additional browser arguments, so the WebView2 environment variable
        # never reached the runtime and there was no listener to talk to.
        self.env["UNO_DEV_PROBE"] = "1"
        self.env["UNO_DEV_PROBE_PORT"] = str(self.port)
        self.log.unlink(missing_ok=True)
        self.proc = subprocess.Popen([str(self.exe)], cwd=self.fixture, env=self.env)
        # The shell starts its pipe child before creating a window; capture
        # the original process identity even if the native window later fails.
        self.core = self.win.open_core(await_(self.core_pid, "synthetic core PID not recorded"), self.stub)
        self.hwnd = await_(lambda: self.win.windows(self.proc.pid, "Uno"), "main Uno window absent")
        if web:
            report_webview2(self.proc.pid)
            self.cdp = Cdp(self.port, self.proc.pid, lambda: self.proc.poll() is None,
                           connect_timeout=connect_timeout)
            await_(lambda: self.cdp.js("document.readyState === 'complete' && !!document.querySelector('#tb-close')"),
                   "fixture document is not interactive")
        return self

    def core_pid(self):
        try:
            text = self.log.read_text(encoding="utf-8", errors="replace")
        except OSError:
            return None
        ids = re.findall(r"shell: core spawned pid=(\d+)", text)
        return int(ids[-1]) if ids else None

    def native(self):
        return self.win.windows(self.proc.pid, "Close Uno", dialog=True)

    def themed(self):
        return bool(self.cdp.js("!!document.querySelector('#window-close-confirm[open]')"))

    def presented(self):
        # The page announces `presented` after two frames and refuses a choice
        # until it has, because an answer posted earlier reaches the host for a
        # session it has not recorded as presented. A driver that clicks as soon
        # as the dialog is visible clicks into that gap, which is what cases 03
        # and 10 did: the dialog was on screen, the click was refused, and the
        # host went on to its native fallback with nothing in its log.
        return bool(self.cdp.js(
            "document.querySelector('#window-close-confirm')?.dataset.presented === '1'"
        ))

    def exact_themed(self):
        await_(self.themed, "Uno themed confirmation did not appear")
        require(not self.native(), "native and themed dialogs appeared together")
        require(self.cdp.js("""(() => {
            const d=document.querySelector('#window-close-confirm');
            return d.matches(':modal') && d.getAttribute('role')==='alertdialog'
                && document.activeElement?.id==='window-close-keep'
                && document.querySelector('#window-close-keep').textContent==='Keep in tray'
                && document.querySelector('#window-close-quit').textContent==='Quit Uno';
        })()"""), "themed default focus, role or button labels were not present")
        await_(self.presented, "the themed dialog never announced it was presented")

    def wm_close(self):
        self.win.close_main(self.hwnd, self.proc.pid)

    def before_pref(self):
        return self.pref.read_bytes() if self.pref.exists() else None

    def alive(self):
        return self.proc.poll() is None and self.win.live(self.core)

    def exited(self):
        require(self.proc.wait(timeout=12) == 0, "shell did not exit successfully")
        require(not self.win.live(self.core), "synthetic core survived its shell")

    def hidden(self):
        await_(lambda: self.alive() and not self.win.u.IsWindowVisible(self.hwnd),
               "tray hold didn't keep both processes alive with window hidden")
        require(self.before_pref() == b"tray", "tray preference did not persist")

    def external_quit(self):
        # Same command the real installer calls, aimed only at this fixture
        # in an isolated runner, no install/uninstall performed.
        helper = subprocess.Popen([str(self.exe), "--quit"], cwd=self.fixture, env=self.env)
        try:
            code = helper.wait(timeout=26)
            require(code == 0, "external --quit failed to retire an open close dialog")
            # Two claims, and they are deliberately two assertions.
            #
            # The shell's exit is a claim about the helper as much as about the
            # shell, and the two shells answer it differently. Main's helper waits
            # on the shell's own process handle, so its exit is already done when
            # it returns and a shell still running here is a failure rather than a
            # slow machine. The pinned baseline's helper waits on the
            # single-instance mutex instead, which is signalled while the process
            # is still tearing down, so an immediate poll is a race that passes
            # most of the time and failed this case once. The assertion is the
            # same - the shell is gone, and gone with a clean exit - and only the
            # wait for the baseline is bounded. How long it took is printed, so a
            # slow runner is visible rather than inferred.
            if self.baseline:
                began = time.monotonic()
                await_(lambda: self.proc.poll() is not None,
                       "the baseline shell did not exit after its external quit",
                       seconds=BASELINE_EXIT_WAIT)
                print("baseline shell exit seen %.2f s after the helper returned"
                      % (time.monotonic() - began), flush=True)
                require(self.proc.poll() == 0,
                        "the baseline shell exited non-zero after an external quit")
            else:
                require(self.proc.poll() == 0,
                        "external quit reported success while the shell was still running")
            # The core's teardown is a different claim. The synthetic core is a
            # separate process that notices its shell has gone and exits on its
            # own, and observing another process's teardown once is a race rather
            # than an assertion - the baseline's core outlives its shell by an
            # unbounded moment, which is the difference the candidate removes. So
            # this one is bounded, inherits TIMEOUT, and is named for what it
            # measures.
            await_(lambda: not self.win.live(self.core),
                   "the core is gone after the shell exits, within TIMEOUT")
        finally:
            if helper.poll() is None:
                helper.kill()
                helper.wait(timeout=5)

    def external_quit_refused(self):
        """The baseline cannot retire an open native prompt.

        Its own log says so: "close: quit asked from outside, app gone: false".
        That difference between the two shells is the reason this probe exists,
        so it is recorded and passes rather than raised as a failure. A case that
        can never pass on the baseline teaches everyone to ignore the suite.
        """
        helper = subprocess.Popen([str(self.exe), "--quit"], cwd=self.fixture, env=self.env)
        try:
            code = helper.wait(timeout=26)
        finally:
            if helper.poll() is None:
                helper.kill()
                helper.wait(timeout=5)
        require(code != 0, "the baseline retired an open native prompt: that is a difference worth knowing")
        require(self.proc.poll() is None and self.win.live(self.core),
                "the baseline reported failure but the app or its core was gone")
        require("app gone: false" in self.log_text(), "the baseline log does not record the refusal")

    def log_text(self):
        try:
            return self.log.read_text(encoding="utf-8", errors="replace")
        except OSError:
            return ""

    def restart(self):
        self.cleanup()
        return self.start()

    def cleanup(self):
        if self.cdp:
            try:
                self.cdp.close()
            except Exception:
                pass
            self.cdp = None
        if self.core is None and self.proc:
            pid = self.core_pid()
            if pid is not None:
                try:
                    self.core = self.win.open_core(pid, self.stub)
                except AssertionError:
                    pass  # no verified fixture child to touch
        if self.proc and self.proc.poll() is None:
            self.proc.kill()
            self.proc.wait(timeout=8)
        self.proc = None
        if self.core:
            if self.win.live(self.core):
                self.win.k.TerminateProcess(self.core, 201)
                self.win.k.WaitForSingleObject(self.core, 3000)
            self.win.k.CloseHandle(self.core)
            self.core = None


def sha(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(65536):
            h.update(chunk)
    return h.hexdigest()


# What passing means, written down rather than counted. Every case the fixture
# runs is expected to pass, including the baseline one, which asserts the old
# shell's refusal instead of raising on it. A case added without a line here
# fails at the moment it is added and says why, instead of turning the suite red
# for a reason nobody can see; a case removed has the same effect.
EXPECTED_CASES = (
    "01-baseline-title-no",
    "02-baseline-os-yes",
    "03-themed-title-quit",
    "04-themed-os-keep-and-restart",
    "05-saved-quit",
    "06-missing-renderer-native-no",
    "07-external-with-themed-open",
    "08-external-with-native-fallback-open",
    "09-baseline-external-with-native-open",
    "10-title-close-quit-no-escape",
    "11-slow-paint-title-quit",
)


def verdict(cases, expected=EXPECTED_CASES):
    """0 when every expected case ran and passed, with a message when it did not."""
    ran = set(cases)
    missing = sorted(set(expected) - ran)
    extra = sorted(ran - set(expected))
    if missing or extra:
        print(
            "case set changed: missing %s, unexpected %s. Add or remove the label in "
            "EXPECTED_CASES in verify.py, so that what passing means is written down."
            % (missing or "none", extra or "none"),
            flush=True,
        )
        return 1
    failed = sorted(k for k, v in cases.items() if v != "PASS")
    if failed:
        print("failing cases: " + ", ".join(failed), flush=True)
        return 1
    return 0


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--root", required=True, type=Path, help="Uno source root with test/pipe/stub")
    p.add_argument("--baseline", required=True, type=Path, help="built official uno-shell.exe")
    p.add_argument("--candidate", required=True, type=Path, help="built private uno-shell.exe")
    p.add_argument("--baseline-sha", required=True, help="expected source commit (recorded)")
    p.add_argument("--candidate-sha", required=True, help="expected source commit (recorded)")
    p.add_argument("--out", required=True, type=Path)
    p.add_argument("--confirm-disposable-windows-vm", action="store_true")
    p.add_argument("--execute", action="store_true")
    a = p.parse_args()
    require(os.name == "nt" and a.execute and isolated(os.environ, a.confirm_disposable_windows_vm),
            "refused: requires explicit execution on an isolated hosted Windows runner or disposable VM")
    require(bool(BUILD.fullmatch(a.baseline_sha) and BUILD.fullmatch(a.candidate_sha)) and a.baseline_sha != a.candidate_sha,
            "full distinct source revisions are required")
    base, candidate = a.baseline.resolve(strict=True), a.candidate.resolve(strict=True)
    require(base != candidate and sha(base) != sha(candidate), "baseline/candidate executables must be distinct")
    # Fixed Local\uno singleton/event names make a different APPDATA alone unsafe.
    # A loaded runner can take longer than 8 seconds to start PowerShell, so the
    # check is retried a bounded number of times and refuses with a message when
    # it never answers; see preflight.py.
    other = preflight_check(lambda seconds: subprocess.run(
        [system_powershell(), "-NoProfile", "-NonInteractive", "-Command",
         "if(Get-Process -Name uno,uno-shell -ErrorAction SilentlyContinue){exit 19};exit 0"],
        timeout=seconds, capture_output=True
    ))
    require(other.returncode == 0, "a pre-existing Uno or inaccessible process check makes the session unsafe")
    a.out.mkdir(parents=True, exist_ok=True)
    # The commit the candidate was diffed and audited against. It is the merge's
    # own first parent, which can be newer than the event's base, and a failure
    # months from now has to be reproducible without guessing which tree ran.
    results = {"baseline_source": a.baseline_sha, "candidate_source": a.candidate_sha,
               "candidate_base": os.environ.get("UNO_CLOSE_AUDIT_BASE_SHA", ""),
               "baseline_exe_sha256": sha(base), "candidate_exe_sha256": sha(candidate), "cases": {}}
    win = Win()
    with tempfile.TemporaryDirectory(prefix="uno-close-proof-", ignore_cleanup_errors=True) as folder:
        work = Path(folder)
        stub = work / "synthetic-core.exe"
        build_env = os.environ.copy()
        build_env.update(GOPROXY="off", GOSUMDB="off", GOTOOLCHAIN="local")
        subprocess.run(["go", "build", "-trimpath", "-o", str(stub), "./test/pipe/stub"],
                       cwd=a.root, env=build_env, timeout=180, check=True)
        results["synthetic_core_sha256"] = sha(stub)

        def case(label, binary, callback, pref=None):
            app = App(win, work / label, binary, stub, preference=pref, baseline=binary == base)
            try:
                app.start()
                callback(app)
                results["cases"][label] = "PASS"
            except Exception as exc:
                # Avoid dumping CDP endpoint URLs, account-like query strings or core logs.
                message = str(exc)
                if "://" in message or "t=" in message:
                    message = type(exc).__name__
                results["cases"][label] = f"FAIL: {message}"
            finally:
                if LAST_WEBVIEW2:
                    results.setdefault("webview2_children", {})[label] = LAST_WEBVIEW2
                app.cleanup()
                # The shell's own log is the other half of a failed probe, and a
                # temporary directory takes it away at exit. Only the launch
                # evidence is written out, because this file is published as an
                # artifact when the probe fails.
                kept = filtered_log(app.log)
                if kept:
                    (a.out / f"{label}-uno.log").write_text("\n".join(kept) + "\n", encoding="utf-8")
                (a.out / "close-results.json").write_text(json.dumps(results, indent=2), encoding="utf-8")
                print(f"{label}: {results['cases'][label]}", flush=True)

        def baseline_no(app):
            before = app.before_pref()
            app.cdp.click("#tb-close")
            dialog = await_(app.native, "baseline custom-title X did not present native Yes/No")
            win.answer(dialog, app.proc.pid, "no")
            app.exited()
            require(app.before_pref() == before, "baseline No modified the preference")

        def baseline_yes(app):
            app.wm_close()
            win.answer(await_(app.native, "baseline WM_CLOSE did not present native Yes/No"), app.proc.pid, "yes")
            app.hidden()
            app.external_quit()

        def baseline_native_external(app):
            app.wm_close()
            await_(app.native, "baseline WM_CLOSE did not present native Yes/No")
            app.external_quit_refused()

        def themed_no(app):
            before = app.before_pref()
            app.cdp.click("#tb-close")
            app.exact_themed()
            app.cdp.escape()
            require(app.themed() and app.alive(), "Escape selected a close action")
            app.cdp.click("#window-close-quit")
            app.exited()
            require(app.before_pref() == before, "Quit Uno changed Ask")

        def title_close_quit(app):
            """Quit from the dialog the title-bar close opens, with no Escape.

            Case 03 presses Escape before choosing quit and the shell never logs
            a close at all. This case does the same thing without the Escape, so
            the pair says whether Escape is what breaks the quit or whether quit
            from this path is broken on its own.
            """
            app.cdp.click("#tb-close")
            app.exact_themed()
            app.cdp.click("#window-close-quit")
            app.exited()

        def slow_paint_quit(app):
            """Quit from the dialog when the renderer is slow to present.

            The page announces `presented` after two animation frames, and the
            shell used to stop accepting anything 1.1 seconds after it asked, so
            a slow paint left a dialog on screen whose buttons did nothing. Each
            frame is held back here, which puts the presentation past that
            deadline on purpose instead of hoping a runner is slow enough.
            """
            app.cdp.call(
                "Page.addScriptToEvaluateOnNewDocument",
                source=(
                    "(()=>{const raf=window.requestAnimationFrame.bind(window);"
                    "window.requestAnimationFrame=(cb)=>setTimeout(()=>raf(cb),900);})()"
                ),
            )
            app.cdp.call("Page.reload", ignoreCache=True)
            await_(lambda: app.cdp.js("document.readyState==='complete'"),
                   "renderer did not reload with the slow paint")
            app.cdp.click("#tb-close")
            app.exact_themed()
            # Two held frames are 1.8 seconds; the page refuses a choice until it
            # has presented, so the click has to land after them, not on them.
            time.sleep(2.6)
            app.cdp.click("#window-close-quit")
            app.exited()

        def themed_yes(app):
            app.wm_close()
            app.exact_themed()
            app.cdp.click("#window-close-keep")
            app.hidden()
            app.external_quit()
            app.restart()
            require(app.before_pref() == b"tray", "tray preference did not survive restart")
            app.wm_close()
            app.hidden()
            require(not app.themed() and not app.native(), "saved Tray prompted again")
            app.external_quit()

        def saved_quit(app):
            require(app.before_pref() == b"quit", "fixture Quit pref missing")
            app.wm_close()
            app.exited()
            require(app.before_pref() == b"quit", "saved Quit altered preference")

        def suppress_asset(app):
            app.cdp.call("Network.enable")
            app.cdp.call("Network.setBlockedURLs", urls=["*window-close.js"])
            app.cdp.call("Page.reload", ignoreCache=True)
            await_(lambda: app.cdp.js("document.readyState==='complete' && typeof window.__unoNativeClose==='undefined'"),
                   "CDP did not suppress the dedicated renderer asset")

        def fallback_no(app):
            before = app.before_pref()
            suppress_asset(app)
            app.wm_close()
            dialog = await_(app.native, "missing renderer did not show a native popup")
            time.sleep(2.4)
            require(app.alive() and app.native() == dialog, "watchdog acted before a native choice")
            win.answer(dialog, app.proc.pid, "no")
            app.exited()
            require(app.before_pref() == before, "fallback No modified Ask")

        def healthy_external(app):
            app.wm_close()
            app.exact_themed()
            app.external_quit()

        def lost_renderer_external(app):
            app.wm_close()
            app.exact_themed()
            # Retire the observed Uno document, then repeat native close.
            # The other fallback case separately measures a missed initial
            # watchdog acknowledgement. This is not a real crash test.
            app.cdp.call("Page.navigate", url="about:blank")
            await_(lambda: app.cdp.js("location.href==='about:blank' && typeof window.__unoNativeClose==='undefined'"),
                   "previous dialog document did not retire")
            app.wm_close()
            await_(app.native, "a retired dialog document did not switch to a native fallback")
            require(app.alive(), "renderer loss auto-selected a close option")
            app.external_quit()

        case("01-baseline-title-no", base, baseline_no)
        case("02-baseline-os-yes", base, baseline_yes)
        case("03-themed-title-quit", candidate, themed_no)
        case("04-themed-os-keep-and-restart", candidate, themed_yes)
        case("05-saved-quit", candidate, saved_quit, b"quit")
        case("06-missing-renderer-native-no", candidate, fallback_no)
        case("07-external-with-themed-open", candidate, healthy_external)
        case("08-external-with-native-fallback-open", candidate, lost_renderer_external)
        # Run this last: the earlier stock CI never drove --quit from native
        # MessageBoxW. If both fail, the blocking behavior predates design.
        case("09-baseline-external-with-native-open", base, baseline_native_external)
        case("10-title-close-quit-no-escape", candidate, title_close_quit)
        case("11-slow-paint-title-quit", candidate, slow_paint_quit)

    return verdict(results["cases"])


if __name__ == "__main__":
    raise SystemExit(main())
