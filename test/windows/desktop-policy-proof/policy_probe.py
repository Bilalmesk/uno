#!/usr/bin/env python3
"""Native accelerator proof only, runs on isolated GitHub Windows runner."""
import argparse
import ctypes as C
from ctypes import wintypes as W
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"close-prompt"))
import verify
require=verify.require
await_=verify.await_

def bind_key_api(app):
    u=app.win.u
    app.win._bind(u,"GetForegroundWindow",W.HWND)
    app.win._bind(u,"keybd_event",None,C.c_ubyte,C.c_ubyte,W.DWORD,C.c_size_t)
    return u

def dispatch(app,keys):
    # No keystroke may leave the owned process: check its actual HWND before
    # issuing any keys, and release all pressed modifiers in a finally block.
    u=bind_key_api(app)
    require(app.win.pid(app.hwnd)==app.proc.pid,"fixture window owner changed")
    u.SetForegroundWindow(app.hwnd)
    await_(lambda:u.GetForegroundWindow()==app.hwnd,"fixture is not foreground",seconds=5)
    down=[]
    try:
        for key in keys:
            require(u.GetForegroundWindow()==app.hwnd,"foreground changed before key")
            u.keybd_event(key,0,0,0)
            down.append(key)
            time.sleep(0.06)
    finally:
        for key in reversed(down):
            u.keybd_event(key,0,2,0)
    time.sleep(0.2)

def live_js(app,expr):
    if app.proc.poll() is not None: raise RuntimeError("fixture exited")
    try:
        return app.cdp.js(expr)
    except Exception:
        return None

def ready(app):
    await_(lambda:live_js(app,"document.readyState==='complete' && state.status?.self?.id===99"),
           "synthetic page did not bootstrap",seconds=30)

def arm(app):
    ready(app)
    # Focus real page via a trusted CDP click, not a synthetic keyboard event;
    # the actual accelerator under test comes from Win32 keyboard input.
    p=app.cdp.js("""(() => { const r=document.querySelector('#search').getBoundingClientRect();
       return {x:r.x+r.width/2,y:r.y+r.height/2}; })()""")
    for kind in ("mousePressed","mouseReleased"):
        app.cdp.call("Input.dispatchMouseEvent",type=kind,x=p["x"],y=p["y"],button="left",clickCount=1)
    app.cdp.js("""(() => {window.__w07Probe=1;window.__w07Keys=0;
      document.addEventListener('keydown', e=>{if(e.isTrusted&&e.ctrlKey&&e.key.toLowerCase()==='r')window.__w07Keys++;});
      return document.hasFocus();})()""")
    require(app.cdp.js("document.hasFocus()"),"native document did not have input focus")

def assert_order(app, mutant):
    lines=app.log.read_text(encoding="utf-8",errors="replace").splitlines()
    policy=[i for i,l in enumerate(lines) if "desktop: browser context menu off: true, browser keys off: true" in l]
    first=[i for i,l in enumerate(lines) if "page: first request /index.html" in l]
    # Mutant changes the call argument but the boolean in the shell's log is
    # just a setter-success diagnostic, not a readback; actual native input
    # is the real positive control for the test.
    require(policy and first,"policy setter or first custom-protocol page missing")
    # This candidate deliberately restores Wry builder navigation and creates
    # the window hidden until the policy is set. The first byte can precede
    # the setter, but both must exist before the first observed interactive
    # window. Report ordering, do not pretend a first-byte guarantee.
    print("W07 "+("Mutant" if mutant else "Normal")+"PolicyBeforeFirstPage "+str(int(policy[0]<first[0])),flush=True)
    print("W07 "+("Mutant" if mutant else "Normal")+"PolicyAndPageBeforeInput 1",flush=True)

def selection_in_shipped_engine(app,results):
    # The one question a Chrome harness cannot answer. In Chrome a dialog in the
    # top layer computes user-select: text even when the window sets none, which
    # is why the release notes could not be proved broken there; Uno ships
    # WebView2, so the same two surfaces are read here, in the engine a person
    # actually has. Closed first, then open, because the open state is the one
    # somebody copies from and the top-layer override is what is in question.
    read=app.cdp.js("""(() => {
      const notes=document.querySelector('#update-details-notes');
      const notesDialog=document.querySelector('#update-details');
      const caption=document.querySelector('#story-viewer-caption-text');
      const storyDialog=document.querySelector('#story-viewer');
      const control=document.querySelector('#chat-title');
      if(!notes||!notesDialog||!caption||!storyDialog||!control) return null;
      const state=(el)=>getComputedStyle(el).userSelect;
      // A positive control: the conversation title is chrome and the rule names
      // it, so it must read none. Without it the probe could not tell an engine
      // that honours the rule from one that reports the same value everywhere.
      const controlValue=state(control);
      const closed=state(notes);
      const storyClosed=state(caption);
      if(!notesDialog.open) notesDialog.showModal();
      const open=state(notes);
      if(notesDialog.open) notesDialog.close();
      if(!storyDialog.open) storyDialog.showModal();
      const storyOpen=state(caption);
      if(storyDialog.open) storyDialog.close();
      return {control:controlValue,closed,open,storyClosed,storyOpen};
    })()""")
    require(read is not None,"the release notes or the story caption is missing from the page")
    # The values are read first and printed raw, and every flag below is derived
    # from the value itself. A flag derived from a MISSING key is the defect this
    # probe had: `None != "none"` is true, so "Selectable 1" could be printed
    # without a single value having been read, and the job would go green on a
    # blob where the page never answered. "The key is absent" and "the value is
    # none" are different facts, and only one of them is evidence.
    KEYS=("control","closed","open","storyClosed","storyOpen")
    raw={k:read.get(k) for k in KEYS}
    print("W07 RawValues "+" ".join(k+"="+repr(raw[k]) for k in KEYS),flush=True)
    missing=[k for k in KEYS if not isinstance(raw[k],str) or not raw[k]]
    require(not missing,
            "the probe did not read a value for "+", ".join(missing)+"; an absent value is not a selectable surface")
    results["chrome_control"]=raw["control"]
    results["notes_closed"]=raw["closed"]
    results["notes_open"]=raw["open"]
    results["caption_closed"]=raw["storyClosed"]
    results["caption_open"]=raw["storyOpen"]
    # The engine's own values for user-select, and nothing else counts as a
    # selectable surface: "none" is unselectable and an unknown word is a value
    # this probe does not understand, not a pass.
    SELECTABLE={"auto","text","all","contain"}
    selectable=lambda v: v in SELECTABLE
    # The control first: a probe that reads none everywhere proves nothing about
    # the two surfaces, so the job fails before it reports on them.
    print("W07 ChromeControlNone "+str(int(raw["control"]=="none")),flush=True)
    require(raw["control"]=="none",
            "the chrome control reads "+repr(raw["control"])+", so this probe cannot tell selectable from unselectable here")
    for name,key in (("ReleaseNotes","open"),("StoryCaption","storyOpen")):
        print("W07 "+name+"Selectable "+str(int(selectable(raw[key]))),flush=True)
        require(selectable(raw[key]),
                name+" reads "+repr(raw[key])+" with its dialog open, which is not one of "+", ".join(sorted(SELECTABLE)))
    print("W07 SelectionProbeNotesClosed "+str(raw["closed"])+" CaptionClosed "+str(raw["storyClosed"]),flush=True)
    # Printed, not required: whether a closed surface is unselectable is the
    # app's business, and the negative control this probe needs is the chrome
    # one above, which must read none for any of this to mean anything.
    print("W07 ClosedNotSelectable "+str(int(not selectable(raw["closed"]) and not selectable(raw["storyClosed"]))),flush=True)

def normal(app,results):
    assert_order(app,False)
    selection_in_shipped_engine(app,results)
    for stage in ("First","Reloaded"):
        arm(app)
        dispatch(app,[0x11,0x52]) # actual Ctrl+R; no synthetic JS key
        time.sleep(1.7)
        same=app.cdp.js("window.__w07Probe===1")
        delivered=app.cdp.js("window.__w07Keys>0")
        results[stage+"_no_reload"]=bool(same)
        results[stage+"_trusted_key"]=bool(delivered)
        print("W07 "+stage+"NoReload "+str(int(bool(same))),flush=True)
        print("W07 "+stage+"TrustedR "+str(int(bool(delivered))),flush=True)
        require(same,"browser accelerator reloaded normal build")
        # Uno's actual keyboard shortcut and normal text input must survive.
        dispatch(app,[0x11,0x4b])
        await_(lambda:live_js(app,"!document.querySelector('#overlay').hidden && document.activeElement?.id==='palette-input'"),
               "Uno Ctrl+K did not focus search",seconds=8)
        dispatch(app,[0x41])
        await_(lambda:live_js(app,"document.querySelector('#palette-input').value.toLowerCase()==='a'"),
               "ordinary native typing did not reach Uno",seconds=8)
        results[stage+"_uno_keys"]=True
        print("W07 "+stage+"UnoShortcutAndTyping 1",flush=True)
        dispatch(app,[0x1b])
        await_(lambda:live_js(app,"document.querySelector('#overlay').hidden"),"search did not close",seconds=8)
        if stage=="First":
            # Controlled CDP reload, not the accelerator under test.
            app.cdp.call("Page.reload")
            await_(lambda:live_js(app,"typeof window.__w07Probe==='undefined' && state.status?.self?.id===99"),
                   "explicit reload never re-bootstrapped",seconds=30)
    return all(results.get(stage+k) for stage in ("First","Reloaded") for k in ("_no_reload","_uno_keys"))

def mutation(app,results):
    assert_order(app,True)
    arm(app)
    dispatch(app,[0x11,0x52])
    await_(lambda:live_js(app,"typeof window.__w07Probe==='undefined' && state.status?.self?.id===99"),
           "enabled-accelerator negative control failed to reload",seconds=15)
    results["mutant_reloaded"]=True
    print("W07 EnabledAcceleratorReloaded 1",flush=True)
    return True

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--root",type=Path,required=True)
    p.add_argument("--normal",type=Path,required=True)
    p.add_argument("--mutant",type=Path,required=True)
    p.add_argument("--out",type=Path,required=True)
    p.add_argument("--execute",action="store_true")
    a=p.parse_args()
    require(a.execute and os.environ.get("GITHUB_ACTIONS")=="true","disposable hosted fixture required")
    a.out.mkdir(parents=True,exist_ok=True)
    results={"synthetic_only":True,"normal_sha256":verify.sha(a.normal),"mutant_sha256":verify.sha(a.mutant)}
    require(results["normal_sha256"]!=results["mutant_sha256"],"mutant did not change binary")
    with tempfile.TemporaryDirectory(prefix="uno-native-policy-proof-",ignore_cleanup_errors=True) as tmp:
        work=Path(tmp)
        stub=work/"synthetic-core.exe"
        env=os.environ.copy()
        env.update(GOPROXY="off",GOSUMDB="off",GOTOOLCHAIN="local")
        subprocess.run(["go","build","-trimpath","-o",str(stub),"./test/windows/desktop-policy-proof/stub.go"],
                       cwd=a.root,env=env,timeout=180,check=True)
        try:
            for name,shell,exercise in (("normal",a.normal,normal),("mutant",a.mutant,mutation)):
                app=verify.App(verify.Win(),work/name,shell,stub)
                try:
                    app.start()
                    results[name]=exercise(app,results)
                finally:
                    app.cleanup()
            results["complete"]=bool(results["normal"] and results["mutant"])
        except Exception as e:
            results["failure"]=str(e)[:150] if "://" not in str(e) else "harness connection error"
            results["complete"]=False
            print("W07 fixture failed: "+results["failure"],flush=True)
        finally:
            (a.out/"policy-proof.json").write_text(json.dumps(results,indent=2),encoding="utf-8")
    print("W07 Complete "+str(int(results["complete"])),flush=True)
    return 0 if results["complete"] else 1

if __name__=="__main__":
    raise SystemExit(main())
