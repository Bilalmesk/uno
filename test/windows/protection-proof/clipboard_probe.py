#!/usr/bin/env python3
"""Synthetic native clipboard proof, instrumented WebView2 + fixture core only.
Never run on a person's desktop: clipboard replaced on disposable CI runner.
No login, no network calls to Telegram, no send, no real data.
"""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"close-prompt"))
import verify as close_verify
require=close_verify.require
await_=close_verify.await_

def point(cdp, selector):
    return cdp.js("""(() => {
      const e=document.querySelector(%s);
      if (!e || e.hidden) return null;
      e.scrollIntoView({block:'nearest'});
      const r=e.getBoundingClientRect(), x=r.x+r.width/2, y=r.y+r.height/2;
      return r.width && r.height && e.contains(document.elementFromPoint(x,y)) ? {x,y}:null;
    })()""" % json.dumps(selector))

def mouse(cdp,selector,click=True):
    rect=await_(lambda:point(cdp,selector),"fixture control not visible: "+selector,seconds=15)
    cdp.call("Input.dispatchMouseEvent",type="mouseMoved",x=rect["x"],y=rect["y"])
    if click:
        for kind in ("mousePressed","mouseReleased"):
            cdp.call("Input.dispatchMouseEvent",type=kind,x=rect["x"],y=rect["y"],button="left",clickCount=1)

def clipboard(fixture, reset=False):
    # A different Windows process reads native clipboard pixels; no JS spy,
    # no ClipboardItem or clipboard stub. Never print arbitrary clipboard data.
    command = "Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; "
    if reset:
        command += "[Windows.Forms.Clipboard]::SetText('uno-proof-owned-sentinel'); 'reset'"
    else:
        command += """
        if ([Windows.Forms.Clipboard]::ContainsImage()) {
          $i=[Windows.Forms.Clipboard]::GetImage(); $b=[Drawing.Bitmap]::new($i)
          try {
            $a=$b.GetPixel([int]($b.Width/8),[int]($b.Height/3)); $c=$b.GetPixel([int]($b.Width*7/8),[int]($b.Height/3))
            @{image=$true;width=$b.Width;height=$b.Height;left=@($a.R,$a.G,$a.B);right=@($c.R,$c.G,$c.B)} | ConvertTo-Json -Compress
          } finally {$b.Dispose();$i.Dispose()}
        } else {
          @{image=$false;sentinel=([Windows.Forms.Clipboard]::ContainsText() -and ([Windows.Forms.Clipboard]::GetText() -eq 'uno-proof-owned-sentinel'))} | ConvertTo-Json -Compress
        }
        """
    p=subprocess.run(["powershell.exe","-NoProfile","-NonInteractive","-STA","-Command",command],
                     cwd=fixture,capture_output=True,text=True,timeout=12)
    require(p.returncode==0,"native clipboard helper failed")
    return True if reset else json.loads(p.stdout.strip())

def pixels_ok(v, thumb=False):
    expected = [90,130,230,230,190,30] if thumb else [200,40,70,40,180,200]
    return v.get("image") and v.get("width")== (48 if thumb else 96) and v.get("height")== (32 if thumb else 64) and all(
        abs(a-b)<=12 for a,b in zip(v.get("left",[])+v.get("right",[]),expected)
    ) and len(v.get("left",[]))==3 and len(v.get("right",[]))==3

def run(app,results):
    cdp=app.cdp
    await_(lambda:cdp.js("accountView.snapshot?.scope==='aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' && state.status?.self?.id===99"),
           "native fixture account bootstrap missing",seconds=25)
    mouse(cdp,'#chatlist .row[data-peer="user:1"]')
    await_(lambda:cdp.js("state.active==='user:1' && state.messages.length===3"),
           "native fixture chat missing",seconds=25)
    print("W05 AccountBootstrap 1",flush=True)
    for msg,mime in ((501,"png"),(502,"jpeg"),(503,"png")):
        row='#messages .msg[data-id="%d"]'%msg
        image=row+" .shot img"
        await_(lambda:cdp.js("""(() => {const e=document.querySelector(%s);return !!e && e.complete && e.naturalWidth===48 && e.naturalHeight===32 && e.src.startsWith('data:image/%s;');})()"""%(json.dumps(image),mime)),
               "fixture photo did not arrive in expected MIME",seconds=20)
        clipboard(app.fixture,True)
        require(clipboard(app.fixture).get("sentinel"),"owned clipboard sentinel was not set")
        mouse(cdp,row+" .bubble",False)
        mouse(cdp,row+" .msg-more[data-act=menu]")
        item='#message-menu [data-message-menu-action="copy_image"]'
        await_(lambda:cdp.js("!document.querySelector('#message-menu').hidden && !!document.querySelector("+json.dumps(item)+")"),
               "copy image action missing",seconds=12)
        mouse(cdp,item)
        marker=app.fixture/("verdict-"+str(msg))
        await_(marker.exists,"copy did not dispatch scoped protection IPC",seconds=15)
        require(marker.read_text()=="protected" if msg==503 else marker.read_text()=="allowed",
                "fixture verdict differs")
        time.sleep(1)
        v=clipboard(app.fixture)
        if msg==503:
            results["protected_no_write"]=bool(v.get("sentinel") and not v.get("image"))
            print("W05 ProtectedNoWrite "+str(int(results["protected_no_write"])),flush=True)
        else:
            name=mime+"_pixels"
            results[name]=bool(pixels_ok(v) and (app.fixture/("media-"+str(msg)+"-full")).exists())
            results[mime+"_thumbnail_pixels"]=bool(pixels_ok(v,thumb=True))
            results[mime+"_full_requested"]=(app.fixture/("media-"+str(msg)+"-full")).exists()
            print("W05 "+mime.upper()+"FullPixels "+str(int(results[name])),flush=True)
            print("W05 "+mime.upper()+"ThumbnailPixels "+str(int(results[mime+"_thumbnail_pixels"])),flush=True)
            print("W05 "+mime.upper()+"FullRequested "+str(int(results[mime+"_full_requested"])),flush=True)
        # No write result is a real negative for a positive operation, not a
        # reason to stop before checking the protected control.
    return all(results.get(k) for k in ("png_pixels","jpeg_pixels","protected_no_write"))

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root",type=Path,required=True)
    parser.add_argument("--shell",type=Path,required=True)
    parser.add_argument("--out",type=Path,required=True)
    parser.add_argument("--shell-sha",required=True)
    parser.add_argument("--execute",action="store_true")
    args=parser.parse_args()
    require(args.execute and os.environ.get("GITHUB_ACTIONS")=="true","only disposable hosted fixture is permitted")
    args.out.mkdir(parents=True,exist_ok=True)
    results={"source":args.shell_sha,"shell_sha256":close_verify.sha(args.shell),"synthetic_only":True}
    code=1
    with tempfile.TemporaryDirectory(prefix="uno-native-clipboard-proof-",ignore_cleanup_errors=True) as tmp:
        work=Path(tmp)
        stub=work/"synthetic-core.exe"
        env=os.environ.copy()
        env.update(GOPROXY="off",GOSUMDB="off",GOTOOLCHAIN="local")
        subprocess.run(["go","build","-trimpath","-o",str(stub),"./test/windows/protection-proof/stub.go"],
                       cwd=args.root,env=env,timeout=180,check=True)
        app=close_verify.App(close_verify.Win(),work/"clipboard",args.shell,stub)
        app.env.pop("UNO_PROTECTION_PROBE",None)
        try:
            app.start()
            results["complete"]=run(app,results)
            code=0 if results["complete"] else 1
            print("W05 Complete "+str(int(results["complete"])),flush=True)
        except Exception as e:
            detail=re.sub(r"([?&]t=)[0-9a-fA-F]+",r"\1<masked>",str(e))
            results["failure"]=detail[:180] if "://" not in detail else "harness connection error"
            print("Native clipboard proof failed: "+results["failure"],flush=True)
        finally:
            app.cleanup()
            (args.out/"clipboard-proof.json").write_text(json.dumps(results,indent=2),encoding="utf-8")
    return code
if __name__=="__main__":
    sys.exit(main())
