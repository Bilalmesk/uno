#!/usr/bin/env python3
"""Native WebView2 call-lifecycle proof, synthetic core/devices only.
No Telegram session, actual caller/callee or physical media. Not an installer test.
"""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "close-prompt"))
import verify as close_verify

require = close_verify.require
await_ = close_verify.await_

SELECTORS = {
    '#chatlist .row[data-peer="user:1"]',
    "#btn-voice-call", "#btn-video-call", "#call-start", "#call-end",
}

def click(cdp, selector):
    require(selector in SELECTORS, "unrecognized fixture selector")
    def point():
        return cdp.js("""(() => {
          const e = document.querySelector(%s);
          if (!e || e.hidden) return null;
          e.scrollIntoView({block:'nearest'});
          const r = e.getBoundingClientRect();
          const x = r.x + r.width/2, y = r.y + r.height/2;
          return r.width && r.height && e.contains(document.elementFromPoint(x,y)) ? {x,y} : null;
        })()""" % json.dumps(selector))
    rect = await_(point, "control not visible/hit-testable: " + selector, seconds=15)
    for kind in ("mousePressed", "mouseReleased"):
        cdp.call("Input.dispatchMouseEvent", type=kind, x=rect["x"], y=rect["y"], button="left", clickCount=1)

def js(cdp, code):
    return cdp.js(code)

def run_cases(app):
    cdp = app.cdp
    await_(lambda: js(cdp, "state.status?.self?.id === 99 && state.status?.caps?.outgoing_calls === true"),
           "synthetic core did not announce call capability", seconds=20)
    click(cdp, '#chatlist .row[data-peer="user:1"]')
    await_(lambda: js(cdp, "state.active === 'user:1' && !document.querySelector('#btn-voice-call').hidden"),
           "owned person not callable", seconds=20)
    js(cdp, """(() => {
      const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      window.__nativeCallProof = {requested:0, streams:[], hold:false, grant:null};
      const p = window.__nativeCallProof;
      navigator.mediaDevices.getUserMedia = async (constraints) => {
        p.requested++;
        const stream = await original(constraints);
        p.streams.push(stream);
        if (p.hold) {
          p.hold = false;
          await new Promise(resolve => { p.grant = resolve; });
        }
        return stream;
      };
      window.__nativeCallStatus = state.status;
      handleEvent('state', {...state.status, caps:{outgoing_calls:false}});
      showOutgoingCall(false);
    })()""")
    require(js(cdp, """__nativeCallProof.requested === 0 &&
      !document.querySelector('#outgoing-call').open &&
      document.querySelector('#btn-voice-call').hidden"""), "held capability admitted device or dialog")
    js(cdp, "handleEvent('state', __nativeCallStatus)")

    def dial_files():
        return sorted(app.fixture.glob("call-probe-dial-*.json"))

    def open_call(video):
        click(cdp, "#btn-video-call" if video else "#btn-voice-call")
        await_(lambda: js(cdp, "document.querySelector('#outgoing-call').open"),
               "call confirmation never opened", seconds=15)

    def settle(n):
        await_(lambda: js(cdp, f"""__nativeCallProof.streams.length === {n} &&
          __nativeCallProof.streams.every(s=>s.getTracks().length>0 &&
             s.getTracks().every(t=>t.readyState==='ended')) &&
          !document.querySelector('#outgoing-call').open"""), "late/refused media did not stop", seconds=25)

    # Real synthetic microphone grant held after the native permission handler
    # gives it to the page, then trusted user cancellation before dial.
    open_call(False)
    require(js(cdp, "__nativeCallProof.requested === 0"), "media requested without confirmation")
    js(cdp, "__nativeCallProof.hold=true; __nativeCallProof.grant=null")
    click(cdp, "#call-start")
    await_(lambda: js(cdp, "typeof __nativeCallProof.grant==='function' && __nativeCallProof.streams.length===1"),
           "WebView2 synthetic microphone grant missing", seconds=25)
    require(js(cdp, "__nativeCallProof.streams[0].getAudioTracks().some(t=>t.readyState==='live')"),
            "granted audio track not live")
    click(cdp, "#call-end")
    js(cdp, "__nativeCallProof.grant()")
    settle(1)
    require(not dial_files(), "cancelled permission grant reached synthetic dial route")
    print("W04 CancelLateGrantNoDial 1", flush=True)

    # A distinct synthetic camera grant arrives after account ownership changes.
    open_call(True)
    js(cdp, "__nativeCallProof.hold=true; __nativeCallProof.grant=null")
    click(cdp, "#call-start")
    await_(lambda: js(cdp, "typeof __nativeCallProof.grant==='function' && __nativeCallProof.streams.length===2"),
           "WebView2 synthetic camera grant missing", seconds=25)
    require(js(cdp, "__nativeCallProof.streams[1].getVideoTracks().some(t=>t.readyState==='live')"),
            "granted camera track not live")
    js(cdp, "handleEvent('state', {...state.status, self:{...state.status.self,id:100}})")
    js(cdp, "__nativeCallProof.grant()")
    settle(2)
    require(not dial_files(), "retired account's grant reached synthetic dial route")
    js(cdp, "handleEvent('state', __nativeCallStatus)")
    print("W04 RetiredCameraGrantNoDial 1", flush=True)

    # Both modes now use the actual page -> native IPC -> synthetic core; the
    # core refuses each request and the page must retire its devices.
    for i, video in enumerate((False, True), 1):
        open_call(video)
        click(cdp, "#call-start")
        await_(lambda: len(dial_files()) >= i, "no synthetic pipe dial arrived", seconds=25)
        settle(2+i)
        require(len(dial_files()) == i, "unexpected duplicate or late call request")
        record = json.loads(dial_files()[-1].read_text(encoding="utf-8"))
        require(record == {"valid":True,"video":video,"audioOffer":True,
                           "videoOffer":video,"noCandidates":True},
                "synthetic pipe received wrong account/person/mode or unexpected SDP shape")
        require(js(cdp, f"__nativeCallProof.streams[{i+1}].getAudioTracks().length===1 && __nativeCallProof.streams[{i+1}].getVideoTracks().length==={int(video)}"),
                "native capture track count changed mode")
        print("W04 Refused" + ("Video" if video else "Voice") + "Cleanup 1", flush=True)
    require(js(cdp, "__nativeCallProof.requested===4"), "unexpected extra device request")
    return {"held_no_device":True,"cancel_late_grant":True,"retired_camera_grant":True,
            "voice_pipe":True,"video_pipe":True,"all_tracks_stopped":True}

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--shell", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--shell-sha", required=True)
    parser.add_argument("--execute", action="store_true")
    args = parser.parse_args()
    require(args.execute, "refusing to run without explicit proof execution")
    results = {"source":args.shell_sha,"shell_sha256":close_verify.sha(args.shell),"synthetic_only":True}
    code = 0
    args.out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="uno-native-call-proof-", ignore_cleanup_errors=True) as tmp:
        work = Path(tmp)
        stub = work / "synthetic-core.exe"
        env = os.environ.copy()
        env.update(GOPROXY="off", GOSUMDB="off", GOTOOLCHAIN="local")
        subprocess.run(["go","build","-trimpath","-o",str(stub),"./test/pipe/stub"],
                       cwd=args.root, env=env, timeout=180, check=True)
        app = close_verify.App(close_verify.Win(), work / "calls", args.shell, stub)
        app.env.update(UNO_DEV_PROBE_MEDIA="1", UNO_STUB_CALL_PROBE="1")
        try:
            app.start()
            results.update(run_cases(app))
            results["complete"] = True
            print("W04 Complete 1", flush=True)
        except Exception as exc:
            results["failure_type"] = type(exc).__name__
            # Report fixed fixture errors while masking any ephemeral pipe token
            # in a harness connection exception. Do not print page SDP or URLs.
            detail = re.sub(r"([?&]t=)[0-9a-fA-F]+", r"\1<masked>", str(exc))
            if "://" in detail:
                detail = "harness connection exception"
            results["failure_detail"] = detail[:240]
            print("Native call proof failed: " + type(exc).__name__ + ": " + detail[:240], flush=True)
            code = 1
        finally:
            app.cleanup()
            (args.out/"call-proof.json").write_text(json.dumps(results,indent=2),encoding="utf-8")
    return code

if __name__ == "__main__":
    sys.exit(main())
