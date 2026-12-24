#!/usr/bin/env python3
"""Owned same-profile restart and old-denial upgrade of synthetic camera lifecycle."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

from call_probe import run_cases, require, await_, close_verify

def profile_has_data(app):
    path = Path(app.env["WEBVIEW2_USER_DATA_FOLDER"])
    return path.is_dir() and any(p.is_file() for p in path.rglob("*"))

def retire(app):
    app.external_quit()
    app.cleanup()
    require(profile_has_data(app), "WebView2 owned profile is missing after clean exit")

def fresh_receipts(app):
    files = list(app.fixture.glob("call-probe-dial-*.json"))
    require(len(files) == 2, "unexpected number of synthetic dial receipts")
    for f in files:
        # Only our synthetic receipts, never the browser profile.
        f.unlink()

def camera_state(app, label):
    response = app.cdp.call("Runtime.evaluate", expression="""(async()=>{
      try {const p=await navigator.permissions.query({name:'camera'});return p.state;}
      catch(e){return 'unavailable';}
    })()""", returnByValue=True, awaitPromise=True, timeout=10)
    value = response.get("result",{}).get("value")
    if value not in ("prompt","denied","granted","unavailable"):
        value = "unavailable"
    print("W09 CameraState " + label + " " + value, flush=True)
    return value

def owned_saved_camera_states(app):
    root = Path(app.env["WEBVIEW2_USER_DATA_FOLDER"])
    found = []
    # Owned fixture only. Read no other contents or permission records into logs.
    for path in list(root.rglob("Preferences"))[:16]:
        try:
            if path.stat().st_size > 12 * 1024 * 1024:
                continue
            data = json.loads(path.read_text(encoding="utf-8"))
            entries = data.get("profile",{}).get("content_settings",{}).get("exceptions",{}).get("media_stream_camera",{})
            for key, item in entries.items():
                if key.split(",",1)[0] in ("http://uno.localhost", "http://uno.localhost:80", "https://uno.localhost", "https://uno.localhost:443"):
                    state = item.get("setting")
                    if type(state) is int and state in (0,1,2,3):
                        found.append(state)
        except (OSError, ValueError, TypeError, AttributeError):
            continue
    print("W09 OwnedSavedCameraSettings " + json.dumps(found),flush=True)
    return found

def old_unarmed_denial(app):
    result = app.cdp.call("Runtime.evaluate", expression="""(async()=>{
       try {const s=await navigator.mediaDevices.getUserMedia({video:true});s.getTracks().forEach(t=>t.stop());return 'granted';}
       catch(e){return String(e?.name||'Error');}
    })()""", returnByValue=True, awaitPromise=True, timeout=20)
    require(result.get("result",{}).get("value") == "NotAllowedError",
            "old unarmed camera did not return the expected denial")
    await_(lambda: "permission: denied kind 2 " in app.log_text(),
           "old shell did not report native camera denial", seconds=12)
    require(not list(app.fixture.glob("call-probe-dial-*.json")), "old denial dialed")
    print("W09 OldProfileCameraDenied 1", flush=True)

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--root", type=Path, required=True)
    p.add_argument("--shell", type=Path, required=True)
    p.add_argument("--old-shell", type=Path, required=True)
    p.add_argument("--candidate", required=True)
    p.add_argument("--old-source", required=True)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--execute", action="store_true")
    a = p.parse_args()
    require(os.name == "nt" and os.environ.get("GITHUB_ACTIONS") == "true" and a.execute,
            "refused outside explicitly owned hosted Windows lab")
    require(re.fullmatch(r"[0-9a-f]{40}", a.candidate) and
            a.old_source == "37491dde7129aea8c9289ad254f0a5886085a18c", "source revisions not pinned")
    require(close_verify.sha(a.shell) != close_verify.sha(a.old_shell), "old and candidate shells identical")
    a.out.mkdir(parents=True, exist_ok=True)
    results = {"synthetic_only":True,"candidate":a.candidate,"old_source":a.old_source,
               "candidate_sha256":close_verify.sha(a.shell),"old_sha256":close_verify.sha(a.old_shell)}
    code = 0
    with tempfile.TemporaryDirectory(prefix="uno-camera-profile-proof-", ignore_cleanup_errors=True) as tmp:
        work = Path(tmp)
        stub = work / "synthetic-core.exe"
        env = os.environ.copy()
        env.update(GOPROXY="off", GOSUMDB="off", GOTOOLCHAIN="local")
        subprocess.run(["go","build","-trimpath","-o",str(stub),"./test/pipe/stub"],
                       cwd=a.root, env=env, timeout=180, check=True)
        app = None
        try:
            # Same app, same WebView2 path; no browser data is erased.
            app = close_verify.App(close_verify.Win(),work/"restart",a.shell,stub)
            app.env.update(UNO_DEV_PROBE_MEDIA="1", UNO_STUB_CALL_PROBE="1")
            app.start()
            run_cases(app,"allow")
            retire(app)
            fresh_receipts(app)
            app.env["UNO_DEV_PROBE_LANG"] = "ar"
            app.start()
            await_(lambda: app.cdp.js("document.documentElement.lang==='ar'"), "Arabic app choice not active")
            run_cases(app,"allow")
            retire(app)
            results["same_profile_restart"] = True
            results["arabic_native_consent"] = True
            print("W09 SameProfileRestart 1",flush=True)

            # Separate owned profile: actually condition it with previous shell's
            # camera-denial handler, quit, then replace only the shell executable.
            app = close_verify.App(close_verify.Win(),work/"upgrade",a.old_shell,stub,baseline=True)
            app.env.update(UNO_DEV_PROBE_MEDIA="1", UNO_STUB_CALL_PROBE="1")
            app.start()
            camera_state(app, "old_before")
            old_unarmed_denial(app)
            results["old_after_deny_state"] = camera_state(app, "old_after_deny")
            retire(app)
            results["old_saved_camera_settings"] = owned_saved_camera_states(app)
            shutil.copyfile(a.shell,app.exe)
            require(close_verify.sha(app.exe)==results["candidate_sha256"],"replacement shell digest mismatch")
            app.baseline=False
            app.start()
            results["upgrade_before_consent_state"] = camera_state(app, "upgrade_before_consent")
            # This includes unarmed denial, explicit native Yes and same-mode
            # actual synthetic stream and pipe-offer cleanup in reused profile.
            run_cases(app,"allow")
            require("camera profile: exact origin default restored" in app.log_text(), "profile reset completion not observed")
            retire(app)
            results["new_saved_camera_settings"] = owned_saved_camera_states(app)
            require(1 not in results["new_saved_camera_settings"], "camera ALLOW persisted after explicit one-use consent")
            results["old_denial_conditioned_upgrade"] = True
            print("W09 OldDenialUpgrade 1",flush=True)
            results["complete"] = True
            print("W09 Complete 1",flush=True)
        except Exception as exc:
            code = 1
            details = re.sub(r"([?&]t=)[0-9a-fA-F]+",r"\1<masked>",str(exc))
            if "://" in details:
                details = "harness connection exception"
            results["failure"] = type(exc).__name__ + ": " + details[:240]
            print("W09 failed: " + results["failure"],flush=True)
            if app is not None:
                # Fixed numeric checks only; no page URL, tokens, SDP or raw log.
                results["owned_camera_denial_events"] = app.log_text().count("permission: denied kind 2 ")
                results["owned_camera_allow_events"] = app.log_text().count("permission: allowed kind 2 ")
                print("W09 CameraEventCounts denied=%d allowed=%d" % (results["owned_camera_denial_events"],results["owned_camera_allow_events"]),flush=True)
        finally:
            if app is not None:
                app.cleanup()
            (a.out/"profile-proof.json").write_text(json.dumps(results,indent=2),encoding="utf-8")
    return code

if __name__=="__main__":
    sys.exit(main())
