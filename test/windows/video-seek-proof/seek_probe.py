#!/usr/bin/env python3
"""Real Windows WebView2 seek-slider provider diagnostic (fictional local media).
Requires a disposable hosted Windows desktop, not a user's installation.
This proves provider-exposed text, not an actual screen reader's utterance.
"""
import argparse
import ctypes as C
import http.server
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import threading
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "close-prompt"))
import verify as native

require, await_ = native.require, native.await_
HERE = Path(__file__).resolve().parent
CARD = '.msg[data-id="412"] .play.video'
CHAT = '#chatlist .row[data-peer="user:1"]'
SEEK = "#player-seek"


class OpenGate:
    def __init__(self):
        self.requested = threading.Event()
        self.release = threading.Event()


class ClipServer(http.server.ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, clip):
        self.clip = clip
        self.gates = {}
        self.gate_lock = threading.Lock()
        super().__init__(("127.0.0.1", 0), ClipHandler)

    @property
    def url(self):
        return f"http://127.0.0.1:{self.server_port}/clip.mp4"

    def prepare(self, generation):
        with self.gate_lock:
            require(generation not in self.gates, "duplicate fixture open generation")
            gate = self.gates[generation] = OpenGate()
            return gate

    def gate(self, generation):
        with self.gate_lock:
            return self.gates.get(generation)

    def unblock_all(self):
        with self.gate_lock:
            for gate in self.gates.values():
                gate.release.set()


class ClipHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        match = re.fullmatch(r"/clip\.mp4\?open=([1-9]\d{0,3})", self.path)
        gate = self.server.gate(int(match.group(1))) if match else None
        if gate is None:
            self.send_error(404)
            return
        # Delayed requests for a closed clip can only satisfy THEIR old gate;
        # they cannot cause the new player's held metadata check to pass.
        gate.requested.set()
        if not gate.release.wait(180):
            self.send_error(503)
            return
        data = self.server.clip
        first, last = 0, len(data) - 1
        wanted = self.headers.get("Range")
        if wanted:
            match = re.fullmatch(r"bytes=(\d*)-(\d*)", wanted)
            if not match or not any(match.groups()):
                self.send_error(416)
                return
            start, end = match.groups()
            if start:
                first, last = int(start), min(last, int(end)) if end else last
            else:
                first = max(0, len(data) - int(end))
            if first > last or first >= len(data):
                self.send_error(416)
                return
        self.send_response(206 if wanted else 200)
        self.send_header("Content-Type", "video/mp4")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(last - first + 1))
        if wanted:
            self.send_header("Content-Range", f"bytes {first}-{last}/{len(data)}")
        self.end_headers()
        try:
            self.wfile.write(data[first:last + 1])
        except (BrokenPipeError, ConnectionResetError):
            pass


def read_dom(cdp):
    return cdp.js("""(() => {
      const s=document.querySelector('#player-seek'), v=document.querySelector('#player-video');
      return {lang:document.documentElement.lang, open:document.querySelector('#player').open,
        focus:document.activeElement===s, value:Number(s.value), text:s.getAttribute('aria-valuetext'),
        duration:Number.isFinite(v.duration)?v.duration:null,
        position:v.currentTime, paused:v.paused, seeking:v.seeking,
        clockLive:document.querySelector('#player-time').getAttribute('aria-live'),
        dragging:playerView.dragging};
    })()""")


def foreground(app):
    u = app.win.u
    app.win._bind(u, "GetForegroundWindow", native.W.HWND)
    app.win._bind(u, "GetAncestor", native.W.HWND, native.W.HWND, native.W.UINT)
    require(app.win.pid(app.hwnd) == app.proc.pid, "fixture window identity changed")
    u.SetForegroundWindow(app.hwnd)
    await_(lambda: u.GetAncestor(u.GetForegroundWindow(), 2) == app.hwnd,
           "fixture window does not own foreground", seconds=5)


def click(app, selector):
    require(selector in (CHAT, CARD, "#player-close"), "unknown fixture control")
    foreground(app)
    r = await_(lambda: app.cdp.js("""(() => {
      const e=document.querySelector(%s); if(!e)return null;
      e.scrollIntoView({block:'nearest'});
      const r=e.getBoundingClientRect(), x=r.x+r.width/2,y=r.y+r.height/2;
      return r.width&&r.height&&e.contains(document.elementFromPoint(x,y))?{x,y}:null;
    })()""" % json.dumps(selector)), "fixture control not hit-testable", seconds=15)
    for kind in ("mousePressed", "mouseReleased"):
        app.cdp.call("Input.dispatchMouseEvent", type=kind, x=r["x"], y=r["y"],
                     button="left", clickCount=1)


def focus_seek(app):
    foreground(app)
    # Trusted keyboard events reach the real focused WebView; no focus spoof.
    for _ in range(48):
        if read_dom(app.cdp)["focus"]:
            return
        for kind in ("keyDown", "keyUp"):
            app.cdp.call("Input.dispatchKeyEvent", type=kind, key="Tab",
                         code="Tab", windowsVirtualKeyCode=9)
    raise AssertionError("Tab did not reach the actual player seek input")


def native_snapshot(app, label):
    # Read the OS provider in another process, not the renderer/CDP AX tree.
    # UTF-8 arguments and output are preserved via an environment value, not
    # shell interpolation. Only fixed fictional labels/values are emitted.
    env = os.environ.copy()
    env["UNO_FIXTURE_SEEK_LABEL"] = label
    proc = subprocess.run([native.system_powershell(), "-NoProfile", "-NonInteractive",
                           "-File", str(HERE / "read-slider.ps1"),
                           "-Hwnd", str(app.hwnd), "-PidExpected", str(app.proc.pid)],
                          capture_output=True, timeout=20, env=env)
    require(proc.returncode == 0, "OS accessibility helper execution failed (UNVERIFIED)")
    return json.loads(proc.stdout.decode("utf-8-sig"))


UIA_FIELDS = ("uiaValue", "uiaLegacyValue")
UIA_READABLE = ("present", "unsupported")


def matching_fields(snapshot, text):
    # AriaProperties, DOM, numeric RangeValue, CDP and MSAA are not UIA text.
    return [field for field in UIA_FIELDS if snapshot.get(field+"Status") == "present"
            and isinstance(snapshot.get(field), str) and snapshot[field] == text]


def provider_verdict(snapshot, text, *, negative_fields=None):
    if not snapshot.get("focusedOwnedSlider") or snapshot.get("finalFocusStatus") != "same-focused-owned-slider":
        return False, "unverified-final-focus", []
    matched = matching_fields(snapshot, text)
    if negative_fields is not None:
        # Only the very UIA path(s) that exposed text before removal can prove
        # that it vanished. An unregistered property/helper error is no negative.
        if not negative_fields or any(snapshot.get(f+"Status") not in UIA_READABLE
                                      for f in negative_fields):
            return False, "unverified-negative-helper-limitation", matched
        return not matched, "negative-cleared" if not matched else "negative-still-exposed", matched
    if matched:
        return True, "uia-proven-text", matched
    if all(snapshot.get(f+"Status") in UIA_READABLE for f in UIA_FIELDS):
        return False, "uia-text-not-observed", matched
    return False, "unverified-helper-limitation", matched


def measure(app, results, name, text, *, expected_source, negative_fields=None):
    negative = negative_fields is not None
    source_matches = lambda: app.cdp.js("document.querySelector('#player-video').currentSrc === "
                                         + json.dumps(expected_source))
    require(source_matches(), "fixture source changed before provider measurement")
    dom = read_dom(app.cdp)
    require(dom["focus"] and dom["open"] and dom["clockLive"] == "off",
            "expected focused real seek input and non-live visual clock")
    require(dom["text"] == (None if negative else text), "fixture DOM value is not the planned control")
    record = {}
    # Bound retries when the OS provider events lag the already-painted DOM.
    # Report the final observed native value; never infer success from DOM.
    def sample():
        nonlocal record
        record = native_snapshot(app, results["label"])
        return record if record.get("focusedOwnedSlider") and record.get("finalFocusStatus")=="same-focused-owned-slider" else None
    try:
        await_(sample, "OS provider did not expose the focused owned slider", seconds=35)
        for _ in range(2):
            if provider_verdict(record, text, negative_fields=negative_fields)[0]:
                break
            time.sleep(0.3)
            await_(sample, "OS provider lost focused owned slider", seconds=35)
    except Exception:
        results.setdefault("providerDiagnostics", []).append(
            {"case":name, "status":"unverified-helper-or-focus", "lastOS":record})
        raise
    after = read_dom(app.cdp)
    require(source_matches() and after["focus"] and after["text"] == dom["text"] and
            after["duration"] == dom["duration"], "DOM/source changed during OS provider measurement")
    passed, verdict, matched = provider_verdict(record, text, negative_fields=negative_fields)
    results["checks"].append({"name":name, "expected":text, "negative":negative,
                              "matchedUIAFields":matched, "msaaMatches":record.get("msaaValue") == text,
                              "negativeFields":negative_fields, "providerVerdict":verdict,
                              "pass":passed, "dom":after, "os":record})
    print(f"{results['lang']} {name}: {'PASS' if passed else 'RED'} ({verdict})", flush=True)
    return matched


def run_cases(app, server, lang, results):
    cdp = app.cdp
    version = cdp.call("Browser.getVersion")
    results["engine"] = {k:version.get(k) for k in ("product","protocolVersion","jsVersion")}
    await_(lambda: cdp.js("document.documentElement.lang === " + json.dumps(lang)
        + " && state.status?.self?.id === 99 && accountView.snapshot?.scope === 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'"),
        "fictional account or locale not ready", seconds=25)
    click(app, CHAT)
    await_(lambda: cdp.js("state.active === 'user:1' && !!document.querySelector(" + json.dumps(CARD) + ")"),
           "fixture video row absent", seconds=20)
    def opened(generation):
        gate = server.prepare(generation)
        click(app, CARD)
        require(gate.requested.wait(20), "current generation did not request fixture clip")
        wanted = server.url + "?open=" + str(generation)
        await_(lambda: cdp.js("document.querySelector('#player-video').currentSrc === "
                             + json.dumps(wanted)), "current video source did not match generation", seconds=15)
        focus_seek(app)
        require(cdp.js("document.querySelector('#player-video').currentSrc === " + json.dumps(wanted))
                and read_dom(cdp)["duration"] is None and not gate.release.is_set(), "metadata/source was not held")
        results.setdefault("opens", []).append(generation)
        return gate
    unknown = "مدة الفيديو غير معروفة" if lang == "ar" else "Video duration unknown"
    join = " من " if lang == "ar" else " of "
    gate = opened(1)
    first_source = server.url + "?open=1"
    measure(app, results, "before metadata", unknown, expected_source=first_source)
    gate.release.set()
    await_(lambda: cdp.js("document.querySelector('#player-video').readyState >= 2"),
           "actual video never decoded", seconds=25)
    # Keep the real decoded clip still during provider sampling.
    cdp.js("document.querySelector('#player-video').pause(); document.querySelector('#player-video').currentTime=0")
    await_(lambda: not read_dom(cdp)["seeking"] and read_dom(cdp)["position"] < 0.1,
           "actual pause/rewind did not settle")
    focus_seek(app)
    require(1.5 <= read_dom(cdp)["duration"] < 3 and read_dom(cdp)["paused"], "unexpected clip metadata")
    measure(app, results, "paused start", "0:00"+join+"0:02", expected_source=first_source)

    # Exercise the native HTML range's trusted pointer path. Hold its actual
    # thumb around 75%, so flooring produces 0:01 irrespective of subpixel
    # rounding. RTL direction is read from the actual focused element.
    foreground(app)
    point = cdp.js("""(() => {
      const s=document.querySelector('#player-seek'),r=s.getBoundingClientRect();
      const x=r.x+r.width*(getComputedStyle(s).direction==='rtl'?0.25:0.75),y=r.y+r.height/2;
      return s===document.elementFromPoint(x,y)?{x,y}:null;
    })()""")
    require(point is not None, "slider is not hit-testable")
    cdp.call("Input.dispatchMouseEvent", type="mousePressed", button="left", buttons=1,
             clickCount=1, **point)
    try:
        await_(lambda: (lambda d:d["dragging"] and d["focus"] and 1 <= d["value"] < 2
                       and d["position"] < 0.1)(read_dom(cdp)), "held real thumb did not preview")
        measure(app, results, "held scrub", "0:01"+join+"0:02", expected_source=first_source)
    finally:
        cdp.call("Input.dispatchMouseEvent", type="mouseReleased", button="left", buttons=0,
                 clickCount=1, **point)
    await_(lambda: (lambda d:not d["dragging"] and not d["seeking"] and d["paused"]
                   and 1 <= d["position"] < 2)(read_dom(cdp)), "real seek did not commit")
    committed_fields = measure(app, results, "committed paused seek", "0:01"+join+"0:02", expected_source=first_source)

    # Isolated negative: remove only the accessibility attribute from the
    # exact paused slider. No product file or visual clock is changed.
    saved = read_dom(cdp)["text"]
    cdp.js("document.querySelector('#player-seek').removeAttribute('aria-valuetext')")
    try:
        measure(app, results, "attribute removal negative", saved, expected_source=first_source, negative_fields=committed_fields)
    finally:
        # Restore by exercising the product's paint path.
        cdp.js("paintPlayer()")
    measure(app, results, "provider recovers after negative", saved, expected_source=first_source)
    click(app, "#player-close")
    await_(lambda: not read_dom(cdp)["open"], "player did not close")
    next_gate = opened(2)
    measure(app, results, "reopen unknown", unknown, expected_source=server.url + "?open=2")
    next_gate.release.set()
    click(app, "#player-close")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", required=True, type=Path)
    parser.add_argument("--shell", required=True, type=Path)
    parser.add_argument("--shell-sha", required=True)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--execute", action="store_true")
    parser.add_argument("--confirm-disposable-windows-vm", action="store_true")
    args = parser.parse_args()
    require(sys.platform == "win32" and args.execute and native.isolated(os.environ, args.confirm_disposable_windows_vm),
            "refusing without explicit isolated Windows execution")
    require(native.BUILD.fullmatch(args.shell_sha), "full candidate source SHA required")
    args.shell = args.shell.resolve(strict=True)
    require(args.shell.name.lower() == "uno-shell.exe", "expected probe shell executable")
    other = subprocess.run([native.system_powershell(), "-NoProfile", "-NonInteractive", "-Command",
                "if(Get-Process -Name uno,uno-shell -ErrorAction SilentlyContinue){exit 19};exit 0"],
                timeout=30, capture_output=True)
    require(other.returncode == 0, "existing Uno or unavailable process check: refusing")
    win = native.Win()
    win.require_clean_namespace()
    clip_path = args.root / "test/ui/clip.mp4"
    clip = clip_path.read_bytes()
    require(len(clip) == 18754, "not the expected fictional clip")
    args.out.mkdir(parents=True, exist_ok=True)
    evidence = {"source":args.shell_sha, "shellSha256":native.sha(args.shell),
                "windows":repr(sys.getwindowsversion()), "clipSha256":native.sha(clip_path), "syntheticOnly":True,
                "locales":[], "complete":False}
    code = 0
    with tempfile.TemporaryDirectory(prefix="uno-video-seek-proof-", ignore_cleanup_errors=True) as tmp:
        work = Path(tmp)
        stub = work / "synthetic-core.exe"
        env = os.environ.copy()
        env.update(GOPROXY="off", GOSUMDB="off", GOTOOLCHAIN="local")
        subprocess.run(["go","build","-trimpath","-o",str(stub),"./test/pipe/stub"],
                       cwd=args.root, env=env, timeout=180, check=True)
        evidence["stubSha256"] = native.sha(stub)
        for lang, label in (("en","Seek in the video"),("ar","التقدّم داخل الفيديو")):
            result = {"lang":lang, "label":label, "checks":[]}
            evidence["locales"].append(result)
            server = ClipServer(clip)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            app = native.App(win, work / lang, args.shell, stub)
            # No call/device probe, no real account, no external media.
            for flag in ("UNO_STUB_CALL_PROBE", "UNO_DEV_PROBE_MEDIA"):
                app.env.pop(flag, None)
            app.env.update(UNO_STUB_SEEK_PROOF_URL=server.url, UNO_DEV_PROBE_LANG=lang)
            try:
                app.start()
                run_cases(app, server, lang, result)
                result["complete"] = True
            except Exception as exc:
                # Avoid exposing process arguments/debug URL in failure evidence.
                detail = str(exc)
                result["failure"] = type(exc).__name__
                result["detail"] = ("connection exception" if "://" in detail else detail[:240])
                code = 1
            finally:
                server.unblock_all()
                try:
                    app.cleanup()
                finally:
                    server.shutdown()
                    server.server_close()
                    thread.join(timeout=3)
        evidence["complete"] = all(x.get("complete") and x.get("opens")==[1,2] and len(x["checks"])==7
                                   and all(c["pass"] for c in x["checks"]) for x in evidence["locales"])
        (args.out/"seek-provider-proof.json").write_text(json.dumps(evidence,indent=2,ensure_ascii=False),encoding="utf-8")
    return 0 if evidence["complete"] and not code else 1


if __name__ == "__main__":
    sys.exit(main())
