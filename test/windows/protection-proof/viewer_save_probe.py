#!/usr/bin/env python3
"""Synthetic native viewer file-effect proof; disposable hosted runner only."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time

from clipboard_probe import close_verify, require, await_, mouse, point, pixels_ok

def file_pixels(path):
    # Decode the actual downloaded file with GDI+, not a browser blob spy.
    env = os.environ.copy()
    env["UNO_FIXTURE_FILE"] = str(path)
    ps = """Add-Type -AssemblyName System.Drawing
    $b=[Drawing.Bitmap]::new($env:UNO_FIXTURE_FILE)
    try {
      $a=$b.GetPixel([int]($b.Width/8),[int]($b.Height/3)); $c=$b.GetPixel([int]($b.Width*7/8),[int]($b.Height/3))
      @{image=$true;width=$b.Width;height=$b.Height;left=@($a.R,$a.G,$a.B);right=@($c.R,$c.G,$c.B)} | ConvertTo-Json -Compress
    } finally {$b.Dispose()}
    """
    p=subprocess.run(["powershell.exe","-NoProfile","-NonInteractive","-Command",ps],
                     env=env,capture_output=True,text=True,timeout=12)
    require(p.returncode==0,"native download image could not be decoded")
    return json.loads(p.stdout.strip())

def snapshot(root):
    return {p.name:p.read_bytes() for p in root.iterdir() if p.is_file()}

def run(app, results):
    cdp=app.cdp
    dest=app.fixture/"owned-downloads"
    dest.mkdir()
    (dest/"owned-sentinel.txt").write_bytes(b"unchanged fixture")
    # Fail closed before any Save action if the native target refuses the
    # controlled directory. Never download into the runner's normal folder.
    cdp.call("Page.setDownloadBehavior", behavior="allow", downloadPath=str(dest))
    print("W06 OwnedDownloadDirectory 1",flush=True)
    await_(lambda:cdp.js("accountView.snapshot?.scope==='aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' && state.status?.self?.id===99"),
           "fixture account bootstrap missing",seconds=25)
    mouse(cdp,'#chatlist .row[data-peer="user:1"]')
    await_(lambda:cdp.js("state.active==='user:1' && state.messages.length===4"),
           "fixture chat missing",seconds=25)
    for msg, verdict, ext in ((501,"allowed","png"),(502,"allowed","jpg"),(503,"protected","png"),(504,"unknown","png")):
        img='#messages .msg[data-id="%d"] .shot img'%msg
        await_(lambda:cdp.js("!!document.querySelector("+json.dumps(img)+")"),"fixture row missing",seconds=15)
        mouse(cdp,img)
        await_(lambda:cdp.js("document.querySelector('#viewer').open && document.querySelector('#viewer').dataset.state==='ready' && document.querySelector('#viewer-img').naturalWidth===96"),
               "viewer did not render full original",seconds=25)
        before=snapshot(dest)
        p=await_(lambda:point(cdp,"#viewer-img"),"viewer image not hit-testable",seconds=15)
        for kind in ("mousePressed","mouseReleased"):
            cdp.call("Input.dispatchMouseEvent",type=kind,x=p["x"],y=p["y"],button="right",clickCount=1)
        item='#viewer-menu [data-viewer-action="save"]'
        await_(lambda:cdp.js("!document.querySelector('#viewer-menu').hidden && !!document.querySelector("+json.dumps(item)+")"),
               "viewer Save action missing",seconds=12)
        # Observe trusted native pointer delivery; no direct JS invocation or
        # state mutation. Wait for the menu's positioning/animation to settle.
        cdp.js("""(() => {
          window.__w06Events = [];
          for (const name of ['pointerdown','mousedown','pointerup','mouseup','click']) {
            document.addEventListener(name,e => {
              const save=e.target instanceof Element && !!e.target.closest('#viewer-menu [data-viewer-action="save"]');
              window.__w06Events.push({type:name,save,trust:e.isTrusted});
            }, {capture:true});
          }
        })()""")
        time.sleep(0.4)
        before_intent=cdp.js("exportIntent")
        ready=cdp.js("!!viewerMenuTarget && viewerMenuCurrent(viewerMenuTarget) && viewerMenuModel()?.actions.includes('save')")
        print("W06 MenuCurrent "+str(int(bool(ready))),flush=True)
        require(ready,"viewer Save target was already retired")
        p=await_(lambda:point(cdp,item),"Save button not hit-testable",seconds=15)
        cdp.call("Input.dispatchMouseEvent",type="mouseMoved",x=p["x"],y=p["y"])
        time.sleep(0.15)
        p=await_(lambda:point(cdp,item),"Save moved off the hit target",seconds=15)
        cdp.call("Input.dispatchMouseEvent",type="mousePressed",x=p["x"],y=p["y"],button="left",buttons=1,clickCount=1)
        cdp.call("Input.dispatchMouseEvent",type="mouseReleased",x=p["x"],y=p["y"],button="left",buttons=0,clickCount=1)
        time.sleep(0.4)
        events=cdp.js("window.__w06Events||[]")
        print("W06 Events "+json.dumps(events,separators=(",",":")),flush=True)
        print("W06 IntentAdvanced "+str(int(cdp.js("exportIntent")>before_intent)),flush=True)
        print("W06 BridgeRequest "+str(int((app.fixture/"protection-request").exists())),flush=True)
        marker=app.fixture/("verdict-"+str(msg))
        await_(marker.exists,"viewer did not ask scoped core for protection",seconds=15)
        require(marker.read_text()==verdict,"fixture verdict changed")
        if verdict=="allowed":
            def finished():
                new=[p for p in dest.iterdir() if p.is_file() and p.name not in before and not p.name.endswith(".crdownload")]
                return new if len(new)==1 and new[0].stat().st_size>0 else None
            new=await_(finished,"actual native download did not arrive",seconds=25)
            path=new[0]
            # Check raw encoding as well as decoded dimensions and pixels.
            raw=path.read_bytes()
            magic=raw.startswith(b"\x89PNG\r\n\x1a\n") if ext=="png" else raw.startswith(b"\xff\xd8")
            good=pixels_ok(file_pixels(path)) and magic
            name=path.name=="uno-photo-%d.%s"%(msg,ext)
            results[ext+"_original"]=bool(good)
            results[ext+"_filename"]=name
            print("W06 "+ext.upper()+"Original "+str(int(good)),flush=True)
            print("W06 "+ext.upper()+"Filename "+str(int(name)),flush=True)
        else:
            time.sleep(2)
            no_write=snapshot(dest)==before
            results[verdict+"_no_file"]=no_write
            print("W06 "+verdict.capitalize()+"NoFile "+str(int(no_write)),flush=True)
        # The viewer must stay usable even after refusing the export.
        mouse(cdp,"#viewer-close")
        await_(lambda:cdp.js("!document.querySelector('#viewer').open"),"viewer did not close",seconds=15)
    keys=("png_original","png_filename","jpg_original","jpg_filename","protected_no_file","unknown_no_file")
    results["sentinel_unchanged"]=(dest/"owned-sentinel.txt").read_bytes()==b"unchanged fixture"
    return all(results.get(k) for k in keys) and results["sentinel_unchanged"]

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root",type=Path,required=True)
    parser.add_argument("--shell",type=Path,required=True)
    parser.add_argument("--out",type=Path,required=True)
    parser.add_argument("--shell-sha",required=True)
    parser.add_argument("--execute",action="store_true")
    args=parser.parse_args()
    require(args.execute and os.environ.get("GITHUB_ACTIONS")=="true","disposable hosted fixture required")
    args.out.mkdir(parents=True,exist_ok=True)
    results={"source":args.shell_sha,"shell_sha256":close_verify.sha(args.shell),"synthetic_only":True}
    code=1
    with tempfile.TemporaryDirectory(prefix="uno-native-viewer-save-",ignore_cleanup_errors=True) as tmp:
        work=Path(tmp)
        stub=work/"synthetic-core.exe"
        env=os.environ.copy()
        env.update(GOPROXY="off",GOSUMDB="off",GOTOOLCHAIN="local")
        subprocess.run(["go","build","-trimpath","-o",str(stub),"./test/windows/protection-save-proof/stub.go"],
                       cwd=args.root,env=env,timeout=180,check=True)
        app=close_verify.App(close_verify.Win(),work/"save",args.shell,stub)
        app.env.pop("UNO_PROTECTION_PROBE",None)
        try:
            app.start()
            results["complete"]=run(app,results)
            code=0 if results["complete"] else 1
            print("W06 Complete "+str(int(results["complete"])),flush=True)
        except Exception as e:
            results["failure"]=str(e)[:160] if "://" not in str(e) else "harness connection error"
            print("W06 fixture failed: "+results["failure"],flush=True)
        finally:
            app.cleanup()
            (args.out/"viewer-save-proof.json").write_text(json.dumps(results,indent=2),encoding="utf-8")
    return code

if __name__=="__main__":
    raise SystemExit(main())
