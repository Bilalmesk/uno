#!/usr/bin/env python3
"""Proof-only real WebView2 and OS clipboard for synthetic Uno Shot.
Runs in a disposable Windows runner; never use on a user's active PC.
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
import verify as native

require = native.require
await_ = native.await_
SENTINEL = "UNO-SHOT-PROOF-SENTINEL"
SELECTORS = {
    '#chatlist .row[data-peer="user:1"]', '.msg[data-id="10"] .bubble',
    '#message-menu [data-message-menu-action="shot"]', '#message-shot-copy',
}

def ps(script):
    result = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-STA", "-Command", script],
                            capture_output=True, text=True, timeout=20, check=True)
    return result.stdout.strip()

def set_sentinel():
    ps("Add-Type -AssemblyName System.Windows.Forms; [Windows.Forms.Clipboard]::SetText('" + SENTINEL + "')")
    require(ps("Add-Type -AssemblyName System.Windows.Forms; [Windows.Forms.Clipboard]::GetText()") == SENTINEL,
            "synthetic clipboard sentinel did not land")

def clipboard_picture(points):
    coords = ",".join(f"@({p[0]},{p[1]})" for p in points)
    script = """Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$img = [Windows.Forms.Clipboard]::GetImage()
if ($null -eq $img) { '{"image":false}'; exit }
try {
  $bitmap = [System.Drawing.Bitmap]::new($img)
  try {
    $pixels = @()
    $points = @(%s)
    foreach($pt in $points) {
      $x = [int]$pt[0]; $y = [int]$pt[1]
      if($x -ge $bitmap.Width -or $y -ge $bitmap.Height) { '{"image":false}'; exit }
      $c = $bitmap.GetPixel($x,$y)
      $pixels += ,@([int]$c.R,[int]$c.G,[int]$c.B)
    }
    @{image=$true;width=$bitmap.Width;height=$bitmap.Height;pixels=$pixels} | ConvertTo-Json -Compress -Depth 4
  } finally { $bitmap.Dispose() }
} finally { $img.Dispose() }
""" % coords
    try:
        result = json.loads(ps(script))
        return result if result.get("image") else None
    except (subprocess.SubprocessError, ValueError):
        return None

def click(cdp, selector, button="left"):
    require(selector in SELECTORS, "unrecognized fixture selector")
    def point():
        return cdp.js("""(() => {
          const e = document.querySelector(%s);
          if (!e || e.hidden || e.disabled) return null;
          e.scrollIntoView({block:'nearest'});
          const r = e.getBoundingClientRect();
          const x = r.x + r.width/2, y = r.y + r.height/2;
          return r.width && r.height && e.contains(document.elementFromPoint(x,y)) ? {x,y} : null;
        })()""" % json.dumps(selector))
    rect = await_(point, "control not visible/hit-testable: " + selector, seconds=15)
    for kind in ("mousePressed", "mouseReleased"):
        cdp.call("Input.dispatchMouseEvent", type=kind, x=rect["x"], y=rect["y"], button=button, clickCount=1)

def run_cases(app):
    cdp = app.cdp
    await_(lambda: cdp.js("state.status?.self?.id === 99 && accountView.snapshot?.scope === 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'"),
           "synthetic account bootstrap missing", seconds=20)
    app.win.u.SetForegroundWindow(app.hwnd)
    click(cdp, '#chatlist .row[data-peer="user:1"]')
    await_(lambda: cdp.js("state.active==='user:1' && !!document.querySelector('.msg[data-id=\"10\"]')"),
           "dummy message did not arrive over the native pipe", seconds=20)
    require(cdp.js("window.isSecureContext && typeof ClipboardItem==='function' && typeof navigator.clipboard?.write==='function'"),
            "native renderer has no secure clipboard API")
    cdp.js("""(() => {
      const actual = navigator.clipboard.write.bind(navigator.clipboard);
      window.__nativeShot = {calls:0, outcomes:[], active:[]};
      navigator.clipboard.write = (...args) => {
        const p = window.__nativeShot;
        p.calls++;
        p.active.push(navigator.userActivation.isActive);
        return actual(...args).then(v => {p.outcomes.push('written');return v;},
          e => {p.outcomes.push(String(e?.name || 'Error'));throw e;});
      };
    })()""")
    def proofs():
        f = app.fixture / "shot-proof-count.txt"
        return int(f.read_text().strip()) if f.exists() else 0
    def open_shot():
        click(cdp, '.msg[data-id="10"] .bubble', "right")
        click(cdp, '#message-menu [data-message-menu-action="shot"]')
        await_(lambda: cdp.js("!document.querySelector('#message-shot').hidden && !document.querySelector('#message-shot-copy').disabled"),
               "verified native preview did not become ready", seconds=20)
    set_sentinel()
    app.win.u.SetForegroundWindow(app.hwnd)
    open_shot()
    expected = cdp.js("""(() => {
      const c=document.querySelector('#message-shot-canvas'),ctx=c.getContext('2d');
      const points=[[2,2],[Math.floor(c.width/2),Math.floor(c.height/2)],
        [30,Math.floor(c.height*0.6)],[c.width-3,c.height-3]];
      return {width:c.width,height:c.height,points,pixels:points.map(([x,y])=>Array.from(ctx.getImageData(x,y,1,1).data).slice(0,3))};
    })()""")
    before = proofs()
    click(cdp, "#message-shot-copy")
    await_(lambda: cdp.js("__nativeShot.outcomes.length===1"), "native ClipboardItem write did not settle", seconds=20)
    outcome = cdp.js("__nativeShot.outcomes[0]")
    require(outcome == "written", "actual native clipboard promise rejected: " + str(outcome))
    require(cdp.js("__nativeShot.active[0]===true"), "clipboard request lacked trusted user activation")
    require(proofs() == before + 1, "Copy did not execute fresh native pipe proof")
    got = await_(lambda: clipboard_picture(expected["points"]), "OS clipboard did not contain a PNG/image", seconds=20)
    require(got["width"] == expected["width"] and got["height"] == expected["height"] and got["pixels"] == expected["pixels"],
            "native clipboard image dimensions or sampled RGB differ from current preview")
    print("NativeMessageShot ActualClipboardImage 1", flush=True)
    # Change permission while the current still-visible preview is open.
    reply = cdp.call("Runtime.evaluate", expression="""(async()=>{
      const r=await api('/api/shot-probe/state',{method:'POST',body:JSON.stringify({deny:true})});
      return r.ok===true;
    })()""", returnByValue=True, awaitPromise=True, timeout=10)
    require(reply.get("result",{}).get("value") is True, "native synthetic proof could not be revoked")
    set_sentinel()
    before = proofs()
    app.win.u.SetForegroundWindow(app.hwnd)
    click(cdp, "#message-shot-copy")
    await_(lambda: cdp.js("__nativeShot.outcomes.length===2 && document.querySelector('#message-shot').hidden"),
           "revoked native copy did not settle and clear preview", seconds=20)
    require(cdp.js("__nativeShot.outcomes[1]!=='written'"), "revoked clipboard write claimed success")
    require(proofs() == before + 1, "revoked copy did not ask for fresh proof")
    require(ps("Add-Type -AssemblyName System.Windows.Forms; [Windows.Forms.Clipboard]::GetText()") == SENTINEL,
            "revoked copy modified the previous synthetic clipboard")
    print("NativeMessageShot RevokedClipboardUnchanged 1", flush=True)
    return {"actual_image":True,"exact_preview_dimensions":True,"sampled_rgb":True,
            "trusted_activation":True,"fresh_proof":True,"revoked_unchanged":True}

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--shell", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--source", required=True)
    parser.add_argument("--execute", action="store_true")
    args = parser.parse_args()
    require(args.execute, "refusing to run without explicit proof execution")
    result = {"source":args.source,"shell_sha256":native.sha(args.shell),"synthetic_only":True}
    args.out.mkdir(parents=True, exist_ok=True)
    code = 1
    with tempfile.TemporaryDirectory(prefix="uno-native-shot-proof-", ignore_cleanup_errors=True) as tmp:
        work = Path(tmp)
        stub = work / "synthetic-core.exe"
        env = os.environ.copy()
        env.update(GOPROXY="off", GOSUMDB="off", GOTOOLCHAIN="local")
        subprocess.run(["go","build","-trimpath","-o",str(stub),"./test/pipe/stub"], cwd=args.root,
                       env=env, timeout=180, check=True)
        app = native.App(native.Win(), work / "shot", args.shell, stub)
        app.env.update(UNO_STUB_CALL_PROBE="1", UNO_STUB_SHOT_PROBE="1")
        try:
            app.start(connect_timeout=20)
            result.update(run_cases(app))
            result["complete"] = True
            code = 0
        except Exception as exc:
            detail = re.sub(r"([?&]t=)[0-9a-fA-F]+", r"\1<masked>", str(exc))
            if "://" in detail:
                detail = "fixture connection error"
            result["failure_detail"] = detail[:200]
            print("Native shot proof failed: " + detail[:200], flush=True)
        finally:
            app.cleanup()
            (args.out/"shot-proof.json").write_text(json.dumps(result,indent=2),encoding="utf-8")
    return code

if __name__ == "__main__":
    sys.exit(main())
