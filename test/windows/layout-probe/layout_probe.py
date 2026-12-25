#!/usr/bin/env python3
"""Actual Windows WebView2 fixture-only design evidence; never installed/release evidence."""
import argparse
import base64
import ctypes as C
from ctypes import wintypes as W
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "close-prompt"))
import verify as v

def click(cdp, selector):
    def point():
        return cdp.js("""(() => {
          const e=document.querySelector(%s);
          if(!e || e.hidden) return null;
          e.scrollIntoView({block:'nearest'});
          const r=e.getBoundingClientRect(), x=r.x+r.width/2,y=r.y+r.height/2;
          return r.width&&r.height&&e.contains(document.elementFromPoint(x,y))?{x,y}:null;
        })()""" % json.dumps(selector))
    p=v.await_(point, "fixture target is not visible: "+selector, seconds=12)
    for event in ("mousePressed","mouseReleased"):
        cdp.call("Input.dispatchMouseEvent",type=event,x=p["x"],y=p["y"],button="left",clickCount=1)

def native_size(app, width, height):
    u=app.win.u
    app.win._bind(u,"SetWindowPos",W.BOOL,W.HWND,W.HWND,C.c_int,C.c_int,C.c_int,C.c_int,W.UINT)
    app.win._bind(u,"GetWindowRect",W.BOOL,W.HWND,C.POINTER(W.RECT))
    app.win._bind(u,"GetClientRect",W.BOOL,W.HWND,C.POINTER(W.RECT))
    app.win._bind(u,"GetDpiForWindow",W.UINT,W.HWND)
    v.require(app.win.pid(app.hwnd)==app.proc.pid,"owned window identity changed")
    v.require(u.SetWindowPos(app.hwnd,0,0,0,width,height,0x0044),"native resize refused")
    time.sleep(.6)
    rect,client=W.RECT(),W.RECT()
    v.require(u.GetWindowRect(app.hwnd,C.byref(rect)) and u.GetClientRect(app.hwnd,C.byref(client)),"native size unavailable")
    return {"outer":[rect.right-rect.left,rect.bottom-rect.top],"client":[client.right,client.bottom],"dpi":u.GetDpiForWindow(app.hwnd)}

def snapshot(cdp):
    return cdp.js("""(() => {
      const g=(s)=>{const e=document.querySelector(s),r=e?.getBoundingClientRect();return r?{x:r.x,y:r.y,w:r.width,h:r.height}:null};
      const root=document.documentElement,cs=getComputedStyle(root);
      return {viewport:[innerWidth,innerHeight],dpr:devicePixelRatio,dir:root.dir,theme:root.dataset.theme,
        bg:cs.getPropertyValue('--bg').trim().toLowerCase(),accent:cs.getPropertyValue('--accent').trim().toLowerCase(),
        send:cs.getPropertyValue('--composer-send').trim().toLowerCase(),
        rail:g('#sidebar'),list:g('#chat-list-pane'),chat:g('#chat'),composer:g('#composer'),
        folders:[...document.querySelectorAll('#folders [data-folder]')].map(e=>({
          id:e.dataset.folder,pressed:e.getAttribute('aria-pressed'),icon:!!e.querySelector('.folder-icon'),
          label:!!e.querySelector('.folder-label'),focus:document.activeElement===e})),
        overflow:document.documentElement.scrollWidth>innerWidth+2,
        horizontalOption:!!document.querySelector('#folder-position,[name="folder-position"]'),
        drawer:g('#shared-media')};
    })()""")

def folder_bounds(cdp, compact, mutation=None):
    # Deliberately measure both physical sides: root scrollWidth does not
    # detect content clipped at the RTL start edge inside a scrolling list.
    return cdp.js("""(() => {
      const list=document.querySelector('#folders'), rail=document.querySelector('#sidebar');
      const mutation=%s, target=mutation&&document.querySelector(mutation.selector);
      const oldStyle=target?.getAttribute('style'), beforeWidth=document.documentElement.scrollWidth;
      const beforeTarget=target?.getBoundingClientRect().toJSON();
      if(target){for(const [name,value] of mutation.styles)target.style.setProperty(name,value,'important');}
      const afterTarget=target?.getBoundingClientRect().toJSON();
      const computed=target?{position:getComputedStyle(target).position,left:getComputedStyle(target).left,display:getComputedStyle(target).display}:null;
      try {
      const rows=[...list.querySelectorAll('[data-folder]')], errors=[], measurements=[];
      const box=e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,w:r.width,h:r.height}};
      const scrollBox=e=>{const r=box(e);return {left:r.left+e.clientLeft,right:r.left+e.clientLeft+e.clientWidth,top:r.top+e.clientTop,bottom:r.top+e.clientTop+e.clientHeight}};
      const within=(a,b,t=2)=>a.left>=b.left-t&&a.right<=b.right+t&&a.top>=b.top-t&&a.bottom<=b.bottom+t;
      const visible=e=>{if(!e)return false;const s=getComputedStyle(e),r=box(e);return s.display!=='none'&&s.visibility==='visible'&&Number(s.opacity)>0&&r.w>0&&r.h>0};
      const hit=(e,owner)=>{const r=box(e);return owner.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2))};
      const old=list.scrollTop, initial=scrollBox(list), initiallyOffscreen=rows.some(r=>box(r).bottom>initial.bottom+2);
      let reachedOffscreen=false,badgeCount=0;
      for(const row of rows){
        const pre=box(row), lb=scrollBox(list);
        row.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
        const b=box(row), viewport=scrollBox(list), railBox=box(rail), id=row.dataset.folder;
        const icon=row.querySelector('.folder-icon'), label=row.querySelector('.folder-label'), badge=row.querySelector('.folder-badge');
        if(!within(b,viewport)||!within(b,railBox))errors.push(id+':row');
        if(pre.bottom>lb.bottom+2&&within(b,viewport))reachedOffscreen=true;
        if(!visible(icon)||!within(box(icon),b)||!within(box(icon),viewport)||!hit(icon,row))errors.push(id+':icon');
        const svg=icon?.querySelector('svg');
        if(svg&&(!visible(svg)||!within(box(svg),box(icon))))errors.push(id+':glyph');
        if(!%s){
          // The label's visible box must fit in its own row; text is allowed
          // to ellipsize at either reading end, not move the whole box.
          if(!visible(label)||!within(box(label),b)||!hit(label,row))errors.push(id+':label');
          if(row.dataset.unread==='1'){
            if(!badge){errors.push(id+':badge-missing');continue;}
            badgeCount++;
            const range=document.createRange();range.selectNodeContents(badge);
            if(!visible(badge)||!badge.textContent.trim()||!within(box(badge),b)||!hit(badge,row)||
              [...range.getClientRects()].some(r=>!within(r,box(badge))))errors.push(id+':badge');
          } else if(badge&&visible(badge)){errors.push(id+':zero-badge-visible');}
        }
        measurements.push({id,button:b,list:viewport,rail:railBox,client:[list.clientWidth,list.clientHeight,list.clientLeft,list.clientTop],icon:icon?box(icon):null,label:!%s&&label?box(label):null,
          badge:!%s&&badge&&row.dataset.unread==='1'?box(badge):null});
      }
      list.scrollTop=old;
      return {errors,initiallyOffscreen,reachedOffscreen,badgeCount,measurements,
        rootWidth:document.documentElement.scrollWidth,gutter:list.offsetWidth-list.clientWidth,beforeWidth,beforeTarget,afterTarget,computed,listHeight:list.clientHeight,listScrollHeight:list.scrollHeight};
      } finally {if(target){if(oldStyle===null)target.removeAttribute('style');else target.setAttribute('style',oldStyle);}}
    })()""" % (json.dumps(mutation), *[json.dumps(compact) for _ in range(3)]))

def negative_geometry(cdp, compact, selector, styles, wanted):
    result=folder_bounds(cdp,compact,{"selector":selector,"styles":styles})
    print("W11 Geometry mutation",wanted,"observed",result["beforeTarget"],result["afterTarget"],result["computed"],"errors",result["errors"],flush=True)
    v.require(wanted in result["errors"],"mutation escaped detector: "+wanted)
    v.require(result["rootWidth"]==result["beforeWidth"],"mutation changed root width; negative not discriminating")
    print("W11 Geometry negative detected",wanted,"root unchanged",result["beforeWidth"],flush=True)
    return {"caught":wanted,"root_width_unchanged":True}

def log_bounds(out,lang,width,theme,mode,bounds):
    (out/f"{lang}-{width}-{theme}-{mode}-bounds.json").write_text(json.dumps(bounds,indent=2),encoding="utf-8")
    if bounds["errors"]:
        bad={e.rsplit(':',1)[0] for e in bounds["errors"]}
        print("W11 Geometry errors",lang,width,theme,mode,bounds["errors"],"examples",
              json.dumps([m for m in bounds["measurements"] if m["id"] in bad][:2]),flush=True)

def screenshot(cdp,dest):
    raw=cdp.call("Page.captureScreenshot", format="png", captureBeyondViewport=False, timeout=20)["data"]
    dest.write_bytes(base64.b64decode(raw))

def palette(cdp, theme):
    click(cdp,"#btn-settings")
    v.await_(lambda: cdp.js("document.querySelector('#settings').open"),"Settings did not open")
    click(cdp,"#settings-tab-appearance")
    # Select through the visible real DOM control and dispatch the same event;
    # this proves the actual renderer handler, not a direct theme-state write.
    ok=cdp.js("""(() => {
       const e=document.querySelector('#theme');
       if(!e || !e.getBoundingClientRect().width || ![...e.options].some(o=>o.value===%s))return false;
       e.value=%s;e.dispatchEvent(new Event('change',{bubbles:true}));return true;
    })()""" % (json.dumps(theme),json.dumps(theme)))
    v.require(ok,"selectable palette missing")
    v.await_(lambda: cdp.js("document.documentElement.dataset.theme")==theme,"palette did not apply")
    click(cdp,"#settings-close")
    v.await_(lambda:not cdp.js("document.querySelector('#settings').open"),"Settings stayed open")

def run(app, out, lang, results):
    cdp=app.cdp
    v.await_(lambda:cdp.js("state.status?.self?.id===99 && !!document.querySelector('#folders [data-folder=\"telegram:21\"]')"),"synthetic pipe folders missing",seconds=20)
    v.require(cdp.js("accountView.snapshot?.active==='primary'"),"fixture account scope not negotiated")
    expected_dir="rtl" if lang=="ar" else "ltr"
    v.require(cdp.js("document.documentElement.dir")==expected_dir,"locale did not apply")
    for width,height in ((1366,768),(1920,1080)):
        native=native_size(app,width,height)
        # Do not infer desktop resolution, DPI scaling or installed proof from
        # what was only a requested native outer window size.
        for theme,bg,accent in (("uno-mint","#101419","#63e5cb"),("cinema","#15151d","#b7a4ff")):
            palette(cdp,theme)
            row='#folders [data-folder="telegram:21"]'
            click(cdp,row)
            v.await_(lambda:cdp.js("document.querySelector("+json.dumps(row)+").getAttribute('aria-pressed')==='true'"),"folder selection failed")
            click(cdp,'#chatlist .row[data-peer="user:1"]')
            v.await_(lambda:cdp.js("state.active==='user:1' && !!document.querySelector('#messages .msg')"),"conversation did not open",seconds=15)
            if cdp.js("document.querySelector('#sidebar').dataset.width")== "compact":
                click(cdp,"#btn-sidebar-collapse")
            expanded=v.await_(lambda:(s if abs((s:=snapshot(cdp))["rail"]["w"]-184)<2 else None),"expanded rail is not 184px")
            v.require(expanded["bg"]==bg and expanded["accent"]==accent and expanded["dir"]==expected_dir,"theme or language changed")
            v.require(not expanded["overflow"] and expanded["composer"]["w"]>0,"conversation or window overflow")
            if theme=="cinema":
                v.require(expanded["send"]=="#ffa477","Cinema send token not apricot")
            ids=[f["id"] for f in expanded["folders"]]
            v.require(len(ids)==len(set(ids)) and "telegram:21" in ids and "telegram:22" in ids,"duplicate or missing folder")
            expanded_bounds=folder_bounds(cdp,False)
            log_bounds(out,lang,width,theme,"expanded",expanded_bounds)
            v.require(expanded_bounds["badgeCount"]>0,"numeric badge fixture absent")
            mutations=[]
            if lang=="ar" and width==1366 and theme=="uno-mint":
                mutations.append(negative_geometry(cdp,False,row+" .folder-label",[("position","relative"),("left","300px")],"telegram:21:label"))
                v.require(not folder_bounds(cdp,False)["errors"],"expanded geometry after mutation")
            screenshot(cdp,out/f"{lang}-{width}-{theme}-expanded.png")
            click(cdp,"#btn-sidebar-collapse")
            compact=v.await_(lambda:(s if abs((s:=snapshot(cdp))["rail"]["w"]-60)<2 else None),"compact rail is not 60px")
            v.require([f["id"] for f in compact["folders"]]==ids,"folder list changed across collapse")
            v.require([f["pressed"] for f in compact["folders"]]==[f["pressed"] for f in expanded["folders"]],"selected folder changed across collapse")
            v.require(all(f["icon"] for f in compact["folders"]),"folder icon missing")
            compact_bounds=folder_bounds(cdp,True)
            log_bounds(out,lang,width,theme,"compact",compact_bounds)
            if lang=="ar" and width==1366 and theme=="uno-mint":
                mutations.append(negative_geometry(cdp,True,row+" .folder-icon",[("display","none")],"telegram:21:icon"))
                v.require(folder_bounds(cdp,True)["errors"]==compact_bounds["errors"],"compact geometry changed after mutation")
            screenshot(cdp,out/f"{lang}-{width}-{theme}-compact.png")
            v.require(not expanded_bounds["errors"] and not compact_bounds["errors"],"visible geometry failed; inspect saved bounds")
            if width==1366:
                v.require(compact_bounds["gutter"]>=8,"classic scrollbar not observed")
                v.require(compact_bounds["initiallyOffscreen"] and compact_bounds["reachedOffscreen"],"offscreen compact fixture not reached")
            # Trusted CDP keyboard events, app context-menu focus and Escape.
            cdp.js("document.querySelector("+json.dumps(row)+").focus()")
            for event in ("keyDown","keyUp"):
                cdp.call("Input.dispatchKeyEvent",type=event,key="F10",code="F10",modifiers=8,windowsVirtualKeyCode=121)
            v.await_(lambda:cdp.js("!document.querySelector('#folder-menu').hidden"),"keyboard folder menu did not open")
            menu=cdp.js("""(() => {const r=document.querySelector('#folder-menu').getBoundingClientRect();
              return {inside:r.left>=-1&&r.top>=-1&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1};})()""")
            v.require(menu["inside"],"menu clipped")
            screenshot(cdp,out/f"{lang}-{width}-{theme}-menu.png")
            cdp.escape()
            v.await_(lambda:cdp.js("document.querySelector('#folder-menu').hidden && document.activeElement?.dataset.folder==='telegram:21'"),"Escape focus not restored")
            click(cdp,"#btn-shared-media")
            v.await_(lambda:cdp.js("!document.querySelector('#shared-media').hidden"),"shared media drawer did not open")
            v.require(cdp.js("document.querySelectorAll('#shared-media [role=tab]').length===3"),"three media tabs missing")
            screenshot(cdp,out/f"{lang}-{width}-{theme}-drawer.png")
            click(cdp,"#shared-media-close")
            v.await_(lambda:cdp.js("document.querySelector('#shared-media').hidden"),"shared drawer did not close")
            results.append({"lang":lang,"requested_outer":[width,height],"native":native,
                            "theme":theme,"expanded":expanded,"compact":compact,"expanded_bounds":expanded_bounds,"compact_bounds":compact_bounds,"geometry_mutations":mutations,"menu_in_view":True,"drawer_three_tabs":True})
            print("W11 Layout",lang,width,theme,"native",native,"viewport",expanded["viewport"],"rail",expanded["rail"]["w"],compact["rail"]["w"],flush=True)
            click(cdp,"#btn-sidebar-collapse")
def main():
    p=argparse.ArgumentParser()
    p.add_argument("--root",type=Path,required=True)
    p.add_argument("--shell",type=Path,required=True)
    p.add_argument("--sha",required=True)
    p.add_argument("--out",type=Path,required=True)
    args=p.parse_args()
    args.out.mkdir(parents=True,exist_ok=True)
    data={"source":args.sha,"shell_sha256":v.sha(args.shell),"synthetic_only":True,"installed":False,"observations":[]}
    code=0
    with tempfile.TemporaryDirectory(prefix="uno-layout-proof-",ignore_cleanup_errors=True) as tmp:
        work=Path(tmp); stub=work/"core.exe"
        env=os.environ.copy();env.update(GOPROXY="off",GOSUMDB="off",GOTOOLCHAIN="local")
        subprocess.run(["go","build","-trimpath","-o",str(stub),"./test/pipe/stub"],cwd=args.root,env=env,check=True,timeout=180)
        for lang in ("en","ar"):
            app=v.App(v.Win(),work/lang,args.shell,stub)
            app.env.update(UNO_STUB_CALL_PROBE="1",UNO_STUB_LAYOUT_PROBE="1",UNO_DEV_PROBE_LANG=lang)
            try:
                app.start()
                run(app,args.out,lang,data["observations"])
            except Exception as exc:
                detail=str(exc)
                if "://" in detail:detail="fixture connection failure"
                data.setdefault("failures",[]).append({"lang":lang,"type":type(exc).__name__,"detail":detail[:180]})
                print("W11 Failed",lang,type(exc).__name__,detail[:180],flush=True)
                code=1
            finally:
                app.cleanup()
    data["complete"]=code==0 and len(data["observations"])==8
    (args.out/"layout-proof.json").write_text(json.dumps(data,indent=2),encoding="utf-8")
    return 0 if data["complete"] else 1
if __name__=="__main__":
    sys.exit(main())
