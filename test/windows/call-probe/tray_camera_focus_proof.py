#!/usr/bin/env python3
"""Synthetic native focus authority test; no call or device request."""
import argparse
import ctypes as C
import json
import os
from pathlib import Path
import subprocess
import tempfile
import threading
import time
import sys

from call_probe import close_verify, require, await_

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--root",type=Path,required=True)
    p.add_argument("--shell",type=Path,required=True)
    p.add_argument("--out",type=Path,required=True)
    p.add_argument("--execute",action="store_true")
    a=p.parse_args()
    require(os.name=="nt" and os.environ.get("GITHUB_ACTIONS")=="true" and a.execute,
            "owned hosted Windows proof required")
    a.out.mkdir(parents=True,exist_ok=True)
    results={"synthetic_only":True,"shell_sha256":close_verify.sha(a.shell)}
    code=0
    with tempfile.TemporaryDirectory(prefix="uno-tray-camera-focus-",ignore_cleanup_errors=True) as tmp:
        work=Path(tmp)
        stub=work/"synthetic-core.exe"
        env=os.environ.copy()
        env.update(GOPROXY="off",GOSUMDB="off",GOTOOLCHAIN="local")
        subprocess.run(["go","build","-trimpath","-o",str(stub),"./test/pipe/stub"],
                       cwd=a.root,env=env,timeout=180,check=True)
        app=close_verify.App(close_verify.Win(),work/"fixture",a.shell,stub)
        app.env.update(UNO_DEV_PROBE_MEDIA="1",UNO_STUB_CALL_PROBE="1",UNO_TRAY_CAMERA_FOCUS_PROBE="1")
        try:
            app.start(connect_timeout=15)
            win=app.win
            W=close_verify.W
            win._bind(win.u,"GetForegroundWindow",W.HWND)
            await_(lambda: app.cdp.js("state.status?.self?.id===99 && state.status?.caps?.outgoing_calls===true && accountView.snapshot?.scope==='aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'"),
                   "main document did not bootstrap",seconds=30)
            # WebView construction may block the main event loop until Ready.
            # Trigger without awaiting a renderer reply; find the native event
            # marker and foreground window themselves instead of a 5s reply.
            app.cdp.js("void api('/__shell/probe-tray-focus',{method:'POST',deadlineMs:20000,body:'{}'}).catch(()=>{})")
            await_(lambda: "W10 probe route accepted" in app.log_text(),
                   "owned on-demand tray probe route was not accepted",seconds=15)
            tray=await_(lambda: win.windows(app.proc.pid,"Uno menu"),"owned tray popup not visible",seconds=20)
            await_(lambda: win.u.GetForegroundWindow()==tray and app.cdp.js("!document.hasFocus()"),
                   "could not establish actual tray foreground and unfocused main document",seconds=10)
            print("W10 TrayForegroundMainUnfocused 1",flush=True)
            def request_intent():
                marks={"native_prompt":False,"worker_error":False}
                def observe():
                    until=time.monotonic()+10
                    while time.monotonic()<until:
                        dialog=win.windows(app.proc.pid,"Uno camera permission",dialog=True)
                        if dialog:
                            marks["native_prompt"]=True
                            try:
                                require(win.pid(dialog)==app.proc.pid,"unexpected popup owner")
                                ctl=win.u.GetDlgItem(dialog,7) # No, never grant a device
                                require(ctl and win.pid(ctl)==app.proc.pid,"native No control absent")
                                out=C.c_size_t()
                                require(win.u.SendMessageTimeoutW(ctl,0x00F5,0,0,2,2500,C.byref(out)),
                                        "native No control failed")
                            except Exception:
                                marks["worker_error"]=True
                            return
                        time.sleep(.06)
                worker=threading.Thread(target=observe,daemon=True)
                worker.start()
                response=app.cdp.call("Runtime.evaluate",expression="""(async()=>{
                  const intent={id:crypto.randomUUID(),account:'99',peer:'user:1',video:true};
                  const scope=accountView.snapshot.scope;
                  let preflight=false;
                  try {
                    const r=await api('/api/call/camera-intent',{method:'POST',deadlineMs:5000,body:JSON.stringify(intent)});
                    preflight=r?.camera_intent===true && r.id===intent.id && r.account===intent.account && r.peer===intent.peer;
                    if(!preflight)return {preflight:false,allowed:false};
                    const consent=await api('/__shell/camera-consent',{method:'POST',deadlineMs:15000,body:JSON.stringify({intent,scope,lang:'en'})});
                    return {preflight,allowed:consent?.ok===true};
                  }catch(e){return {preflight,allowed:false};}
                })()""",returnByValue=True,awaitPromise=True,timeout=20)
                worker.join(timeout=12)
                require(not worker.is_alive() and not marks["worker_error"],"native dialog observation/refusal failed")
                value=response.get("result",{}).get("value",{})
                require(value.get("preflight") is True and value.get("allowed") is False,
                        "synthetic core admission or native refusal control failed")
                return marks["native_prompt"]
            results["tray_focused_native_prompt"]=request_intent()
            print("W10 TrayFocusedNativePrompt "+str(int(results["tray_focused_native_prompt"])),flush=True)
            # Return to main via owned Win32 popup close and explicit foreground.
            if win.u.IsWindowVisible(tray):
                win.u.PostMessageW(tray,0x0010,0,0)
            win.u.SetForegroundWindow(app.hwnd)
            await_(lambda: win.u.GetForegroundWindow()==app.hwnd and app.cdp.js("document.hasFocus()"),
                   "could not establish foreground main control",seconds=12)
            require(request_intent(),"foreground main did not show native consent positive control")
            results["main_focused_native_prompt"]=True
            print("W10 MainFocusedNativePrompt 1",flush=True)
            require(not list(app.fixture.glob("call-probe-dial-*.json")),"a focus probe dialed")
            require(not results["tray_focused_native_prompt"],"tray focus incorrectly authorized main camera prompt")
            results["complete"]=True
            print("W10 Complete 1",flush=True)
        except Exception as e:
            code=1
            detail=str(e)
            if "://" in detail: detail="harness connection exception"
            results["failure"]=type(e).__name__+": "+detail[:180]
            print("W10 failed: "+results["failure"],flush=True)
        finally:
            app.cleanup()
            (a.out/"focus-proof.json").write_text(json.dumps(results,indent=2),encoding="utf-8")
    return code

if __name__=="__main__":
    sys.exit(main())
