#!/usr/bin/env python3
"""Native WebView2 call-lifecycle proof, synthetic core/devices only.
No Telegram session, actual caller/callee or physical media. Not an installer test.
"""
import argparse
import ctypes as C
import threading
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

def run_cases(app, expect_camera):
    cdp = app.cdp
    await_(lambda: js(cdp, "state.status?.self?.id === 99 && state.status?.caps?.outgoing_calls === true"),
           "synthetic core did not announce call capability", seconds=20)
    click(cdp, '#chatlist .row[data-peer="user:1"]')
    await_(lambda: js(cdp, "state.active === 'user:1' && !document.querySelector('#btn-voice-call').hidden"),
           "owned person not callable", seconds=20)
    require(js(cdp, "accountView.snapshot?.scope==='aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' && accountView.snapshot?.active==='primary'"),
            "boot never negotiated the synthetic core identity through IPC")
    print("W04 AccountBootstrap 1", flush=True)

    def fixture_state(mode, account, enabled):
        # The stub emits a real pipe event. No direct writes to the page's
        # account snapshot, state object, or shell permission ticket.
        result = cdp.call("Runtime.evaluate", expression="""(async()=>{
            const r=await api('/api/call-proof/state',{method:'POST',body:JSON.stringify({mode:%s}),deadlineMs:5000});
            return r?.ok===true;
        })()""" % json.dumps(mode),returnByValue=True,awaitPromise=True,timeout=10)
        require(result.get("result",{}).get("value") is True,"synthetic core refused its state transition")
        await_(lambda: js(cdp, f"state.status?.self?.id==={account} && state.status?.caps?.outgoing_calls==={str(enabled).lower()}"),
               "real pipe state event did not arrive",seconds=15)

    js(cdp, """(() => {
      const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      window.__nativeCallProof = {requested:0, streams:[], errors:[], hold:false, grant:null};
      const p = window.__nativeCallProof;
      navigator.mediaDevices.getUserMedia = async (constraints) => {
        p.requested++;
        let stream;
        try { stream = await original(constraints); }
        catch (error) { p.errors.push(String(error?.name || 'Error')); throw error; }
        p.streams.push(stream);
        if (p.hold) {
          p.hold = false;
          await new Promise(resolve => { p.grant = resolve; });
        }
        return stream;
      };
    })()""")
    fixture_state("held",99,False)
    js(cdp, "showOutgoingCall(false)")
    require(js(cdp, """__nativeCallProof.requested === 0 &&
      !document.querySelector('#outgoing-call').open &&
      document.querySelector('#btn-voice-call').hidden"""), "held capability admitted device or dialog")
    fixture_state("ready",99,True)

    def dial_files():
        return sorted(app.fixture.glob("call-probe-dial-*.json"))

    def open_call(video):
        # The call buttons live in the chat header, and an account change retires
        # the open conversation, so the header goes back to its list state and
        # the buttons have no box. Reopen the chat the way a person would rather
        # than assume the previous account's conversation survived - it must not
        # survive, that is the rule the page now follows.
        if js(cdp, "state.active !== 'user:1' || document.querySelector('#btn-voice-call').hidden"):
            click(cdp, '#chatlist .row[data-peer="user:1"]')
            await_(lambda: js(cdp, "state.active === 'user:1' && !document.querySelector('#btn-voice-call').hidden"),
                   "chat did not reopen after the account changed", seconds=20)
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

    def answer_camera(yes):
        arabic = app.env.get("UNO_DEV_PROBE_LANG") == "ar"
        title = "إذن الكاميرا في Uno" if arabic else "Uno camera permission"
        description = ("هل تسمح باستخدام الكاميرا لهذه المكالمة المرئية فقط؟ لن يُحفظ هذا الإذن."
                       if arabic else "Allow the camera for this video call? This permission is not saved.")
        errors = []
        def answer():
            try:
                win = app.win
                hwnd = await_(lambda: win.windows(app.proc.pid,title,dialog=True),
                              "native camera consent prompt missing",seconds=20)
                require(win.pid(hwnd)==app.proc.pid and win.text(hwnd)==title and win.text(hwnd,True)=="#32770",
                        "native camera consent belongs to another window")
                # Read only Static controls owned by this exact synthetic native dialog.
                # WM_GETTEXT is a bounded standard Win32 message, not a screenshot guess.
                texts = []
                W = close_verify.W
                win._bind(win.u, "EnumChildWindows", W.BOOL, W.HWND, win.callback, W.LPARAM)
                @win.callback
                def static_text(child, _):
                    if win.pid(child) == app.proc.pid and win.text(child, True) == "Static":
                        buf = C.create_unicode_buffer(512)
                        out = C.c_size_t()
                        if win.u.SendMessageTimeoutW(child,0x000D,len(buf),C.addressof(buf),2,1000,C.byref(out)):
                            texts.append(buf.value)
                    return True
                win.u.EnumChildWindows(hwnd, static_text, 0)
                require(any(description in text for text in texts),
                        "native camera dialog did not show fixed localized description")
                if arabic:
                    print("W09 ArabicNativeConsentCopy 1",flush=True)
                ctl = win.u.GetDlgItem(hwnd,6 if yes else 7)
                require(ctl and win.pid(ctl)==app.proc.pid,"native Yes/No control missing")
                win.u.SetForegroundWindow(hwnd)
                out = C.c_size_t()
                require(win.u.SendMessageTimeoutW(ctl,0x00F5,0,0,2,2500,C.byref(out)),
                        "native camera consent button failed")
            except Exception as e:
                errors.append(e)
        worker = threading.Thread(target=answer,daemon=True)
        worker.start()
        click(cdp,"#call-start")
        worker.join(timeout=25)
        require(not worker.is_alive() and not errors,"native camera consent could not be exercised")

    def unarmed_camera():
        # This is an owned synthetic device. Any unexpected grant is stopped
        # immediately and is a red check, never evidence of a permitted call.
        result = cdp.call("Runtime.evaluate", expression="""(async()=>{
          try { const s=await navigator.mediaDevices.getUserMedia({video:true}); s.getTracks().forEach(t=>t.stop());return 'granted'; }
          catch(e){ return String(e?.name||'Error'); }
        })()""",returnByValue=True,awaitPromise=True,timeout=20)
        require(result.get("result",{}).get("value")=="NotAllowedError","unarmed camera request was not declined")

    def refused_pipe(video, count, stream_count):
        open_call(video)
        if video and expect_camera == "allow":
            answer_camera(True)
        else:
            click(cdp, "#call-start")
        await_(lambda: len(dial_files()) >= count, "no synthetic pipe dial arrived", seconds=25)
        settle(stream_count)
        require(len(dial_files()) == count, "unexpected duplicate or late call request")
        record = json.loads(dial_files()[-1].read_text(encoding="utf-8"))
        require(record == {"valid":True,"video":video,"audioOffer":True,
                           "videoOffer":video,"noCandidates":True},
                "synthetic pipe received wrong account/person/mode or unexpected SDP shape")
        require(js(cdp, f"__nativeCallProof.streams[{stream_count-1}].getAudioTracks().length===1 && __nativeCallProof.streams[{stream_count-1}].getVideoTracks().length==={int(video)}"),
                "native capture track count changed mode")
        print("W04 Refused" + ("Video" if video else "Voice") + "Cleanup 1", flush=True)

    # Prove the actual native IPC voice path before testing the known-camera
    # hold. A denied camera must not mask whether voice itself works.
    refused_pipe(False, 1, 2)

    if expect_camera == "deny":
        open_call(True)
        click(cdp, "#call-start")
        await_(lambda: js(cdp, "__nativeCallProof.errors.length===1 && !document.querySelector('#outgoing-call').open"),
               "camera request did not resolve as a refusal", seconds=25)
        require(js(cdp, "__nativeCallProof.errors[0]==='NotAllowedError' && __nativeCallProof.requested===3"), "unexpected camera refusal")
        settle(2)
        require(len(dial_files()) == 1, "denied camera reached dial route")
        log = app.log.read_text(encoding="utf-8", errors="replace")
        # WebView2 enum Camera=2. Confirm the actual host denied it, rather
        # than mistaking no physical device or an unrelated error for policy.
        require("permission: denied kind 2 " in log, "no host camera-denial marker")
        print("W04 CameraDeniedNoDial 1", flush=True)
        return {"held_no_device":True,"cancel_late_grant":True,"voice_pipe":True,
                "camera_denied":True,"all_tracks_stopped":True}

    # Unarmed requests must not acquire a camera before or after a legitimate
    # attempt. Native No does not even ask the runtime for a device.
    unarmed_camera()
    before = js(cdp, "__nativeCallProof.requested")
    open_call(True)
    answer_camera(False)
    await_(lambda: js(cdp,"!document.querySelector('#outgoing-call').open"),"native camera decline did not close")
    require(js(cdp,"__nativeCallProof.requested")==before and len(dial_files())==1,
            "native decline reached media or dial")
    print("W04 CameraConsentNoDevice 1",flush=True)

    # Distinct real synthetic grant after account ownership changes.
    open_call(True)
    js(cdp, "__nativeCallProof.hold=true; __nativeCallProof.grant=null")
    answer_camera(True)
    await_(lambda: js(cdp, "typeof __nativeCallProof.grant==='function' && __nativeCallProof.streams.length===3"),
           "WebView2 synthetic camera grant missing", seconds=25)
    require(js(cdp, "__nativeCallProof.streams[2].getVideoTracks().some(t=>t.readyState==='live')"),
            "granted camera track not live")
    fixture_state("retired",100,True)
    js(cdp, "__nativeCallProof.grant()")
    settle(3)
    require(len(dial_files()) == 1, "retired account's grant reached synthetic dial route")
    fixture_state("ready",99,True)
    print("W04 RetiredCameraGrantNoDial 1", flush=True)
    refused_pipe(True, 2, 4)
    # Two deliberately denied unarmed requests count in the wrapper, but
    # never become a device stream or dial. Native consent is not persistent.
    unarmed_camera()
    require(js(cdp, "__nativeCallProof.requested===6 && __nativeCallProof.streams.length===4"), "unexpected device request/stream count")
    require(len(dial_files())==2,"unarmed request reached the pipe")
    print("W04 CameraNonPersistent 1",flush=True)
    return {"held_no_device":True,"cancel_late_grant":True,"retired_camera_grant":True,
            "voice_pipe":True,"video_pipe":True,"camera_decline":True,
            "unarmed_camera_denied":True,"all_tracks_stopped":True}

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--shell", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--shell-sha", required=True)
    parser.add_argument("--expect-camera", choices=("deny","allow"), required=True)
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
            results.update(run_cases(app, args.expect_camera))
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
