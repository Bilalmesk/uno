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
    app.win._bind(u,"SetThreadDpiAwarenessContext",C.c_void_p,C.c_void_p)
    # Measure and resize in a real per-monitor-aware caller context. Windows
    # virtualizes GetWindowRect / SetWindowPos for an unaware Python thread.
    prev=u.SetThreadDpiAwarenessContext(C.c_void_p(-4))
    v.require(bool(prev),"cannot obtain per-monitor-aware measuring context")
    try:
        v.require(app.win.pid(app.hwnd)==app.proc.pid,"owned window identity changed")
        v.require(u.SetWindowPos(app.hwnd,0,0,0,width,height,0x0044),"native resize refused")
        time.sleep(.6)
        rect,client=W.RECT(),W.RECT()
        v.require(u.GetWindowRect(app.hwnd,C.byref(rect)) and u.GetClientRect(app.hwnd,C.byref(client)),"native size unavailable")
        native={"outer":[rect.right-rect.left,rect.bottom-rect.top],"client":[client.right,client.bottom],"dpi":u.GetDpiForWindow(app.hwnd),"measuring_context":"PMv2"}
        v.require(native["outer"]==[width,height],"actual physical HWND did not accept requested size")
        return native
    finally:
        v.require(bool(u.SetThreadDpiAwarenessContext(prev)),"could not restore measuring thread context")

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

def place(cdp, position):
    click(cdp,"#btn-settings")
    v.await_(lambda: cdp.js("document.querySelector('#settings').open"),"Settings did not open")
    click(cdp,"#settings-tab-appearance")
    ok=cdp.js("""(() => {const el=document.querySelector('#folder-position');
      if(!el || !el.getClientRects().length || ![...el.options].some(o=>o.value===%s))return false;
      el.value=%s;el.dispatchEvent(new Event('change',{bubbles:true}));return true;})()""" %
      (json.dumps(position),json.dumps(position)))
    v.require(ok,"real folder position selector absent")
    v.await_(lambda:cdp.js("document.querySelector('#app').dataset.folderPosition")==position,"position did not apply")
    click(cdp,"#settings-close")
    v.await_(lambda:not cdp.js("document.querySelector('#settings').open"),"settings failed to close")

def top_geometry(cdp):
    return cdp.js("""(() => {
      const l=document.querySelector('#folders'),rows=[...l.children],slot=document.querySelector('#folder-top-slot');
      const box=e=>e.getBoundingClientRect().toJSON(), within=(a,b)=>a.left>=b.left-2&&a.right<=b.right+2&&a.top>=b.top-2&&a.bottom<=b.bottom+2;
      let errors=[],measurements=[],old=l.scrollLeft,before=rows.map(box),rtl=getComputedStyle(l).direction==='rtl';
      let viewport=box(l), vp=()=>{const r=box(l);return {left:r.left+l.clientLeft,right:r.left+l.clientLeft+l.clientWidth,top:r.top+l.clientTop,bottom:r.top+l.clientTop+l.clientHeight}};
      const overflow=rows.some(r=>!within(box(r),vp()));
      if(l.parentElement!==slot||document.querySelectorAll('#folders').length!==1)errors.push('host');
      if(before.some(r=>Math.abs(r.top-before[0].top)>1))errors.push('not-horizontal');
      if(before.some((r,i)=>i>0&&(rtl?r.left>=before[i-1].left:r.left<=before[i-1].left)))errors.push('order');
      let badges=0;
      for(const r of rows){
        r.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
        const b=box(r), view=vp(), label=r.querySelector('.folder-label'),icon=r.querySelector('.folder-icon'),badge=r.querySelector('.folder-badge');
        if(!within(b,view)||b.height<43)errors.push(r.dataset.folder+':button');
        for(const [name,e] of [['label',label],['icon',icon]]){
          const t=e&&box(e);
          if(!t||t.width<=0||t.height<=0||!within(t,b)||!r.contains(document.elementFromPoint(t.x+t.width/2,t.y+t.height/2)))errors.push(r.dataset.folder+':'+name);
        }
        if(r.dataset.unread==='1'){
          badges++;
          const t=badge&&box(badge);
          if(!t||t.width<=0||t.height<=0||!badge.textContent.trim()||!within(t,b)||!r.contains(document.elementFromPoint(t.x+t.width/2,t.y+t.height/2)))errors.push(r.dataset.folder+':badge');
        }
        measurements.push({id:r.dataset.folder,button:b,view,label:label&&box(label),badge:badge&&box(badge)});
      }
      l.scrollLeft=old;
      return {errors,measurements,badges,overflow,direction:getComputedStyle(l).direction,
        scrollWidth:l.scrollWidth,clientWidth:l.clientWidth,
        preserved:window.nativeFolderNode===l&&window.nativeFolderChildren.every((r,i)=>r===rows[i])};
    })()""")

def keyboard(cdp,key,code,vk,modifiers=0):
    for event in ("keyDown","keyUp"):
        cdp.call("Input.dispatchKeyEvent",type=event,key=key,code=code,modifiers=modifiers,windowsVirtualKeyCode=vk)

def run(app,out,lang,results):
    cdp=app.cdp
    v.await_(lambda:cdp.js("state.status?.self?.id===99 && !!document.querySelector('#folders [data-folder=\"telegram:21\"]')"),"fixture pipe folders missing",seconds=20)
    v.require(cdp.js("accountView.snapshot?.active==='primary'"),"fixture account not negotiated")
    expected_dir="rtl" if lang=="ar" else "ltr"
    v.require(cdp.js("document.documentElement.dir")==expected_dir,"locale wrong")
    for width,height in ((1366,768),(1920,1080)):
      native=native_size(app,width,height)
      v.require(native["dpi"]==120,"actual Uno HWND is not 120 DPI")
      v.await_(lambda:cdp.js("devicePixelRatio") == 1.25,"actual WebView2 DPR is not 1.25",seconds=15)
      for theme,bg,accent in (("uno-mint","#101419","#63e5cb"),("cinema","#15151d","#b7a4ff")):
        palette(cdp,theme)
        place(cdp,"side")
        if cdp.js("document.querySelector('#sidebar').dataset.width")=="compact":click(cdp,"#btn-sidebar-collapse")
        row='#folders [data-folder="telegram:21"]'
        click(cdp,row)
        v.await_(lambda:cdp.js("document.querySelector("+json.dumps(row)+").getAttribute('aria-pressed')==='true'"),"folder selection failed")
        click(cdp,'#chatlist .row[data-peer="user:1"]')
        v.await_(lambda:cdp.js("state.active==='user:1'&&!!document.querySelector('#messages .msg')"),"conversation absent",seconds=15)
        cdp.js("window.nativeFolderNode=document.querySelector('#folders');window.nativeFolderChildren=[...window.nativeFolderNode.children]")
        expanded=snapshot(cdp)
        v.require(expanded["dpr"]==1.25,"expanded DPR changed")
        v.require(all(abs(x*1.25-y)<=4 for x,y in zip(expanded["viewport"],native["client"])),"CSS viewport does not correspond to physical client at DPR 1.25")
        v.require(abs(expanded["rail"]["w"]-184)<2 and expanded["theme"]==theme and expanded["bg"]==bg and expanded["accent"]==accent and expanded["dir"]==expected_dir,"expanded theme or geometry wrong")
        v.require(not expanded["overflow"],"side root overflow")
        ids=[f["id"] for f in expanded["folders"]];selected=[f["pressed"] for f in expanded["folders"]]
        v.require(len(ids)==len(set(ids)) and len(ids)>10,"folder fixture incomplete")
        eb=folder_bounds(cdp,False);v.require(not eb["errors"] and eb["badgeCount"]>0,"expanded bounds failed")
        screenshot(cdp,out/f"{lang}-{width}-{theme}-side184.png")
        click(cdp,"#btn-sidebar-collapse")
        compact=v.await_(lambda:(s if abs((s:=snapshot(cdp))["rail"]["w"]-60)<2 else None),"compact width")
        v.require(compact["dpr"]==1.25,"compact DPR changed")
        cb=folder_bounds(cdp,True);v.require(not cb["errors"],"compact bounds failed")
        v.require([f["id"] for f in compact["folders"]]==ids and [f["pressed"] for f in compact["folders"]]==selected,"collapse changed folder identity")
        screenshot(cdp,out/f"{lang}-{width}-{theme}-side60.png")
        place(cdp,"top")
        top=snapshot(cdp)
        v.require(top["dpr"]==1.25,"top DPR changed")
        tb=top_geometry(cdp)
        log_bounds(out,lang,width,theme,"top",tb)
        v.require(abs(top["rail"]["w"]-60)<2 and not top["overflow"],"top changed sidebar or root overflow")
        v.require([f["id"] for f in top["folders"]]==ids and [f["pressed"] for f in top["folders"]]==selected,"top changed order/selection")
        v.require(not tb["errors"] and tb["badges"]>0 and tb["overflow"] and tb["preserved"],"top geometry/identity/scroll failed; inspect bounds")
        cdp.js("document.querySelector("+json.dumps(row)+").focus()")
        keyboard(cdp,"ArrowLeft" if lang=="ar" else "ArrowRight","ArrowLeft" if lang=="ar" else "ArrowRight",37 if lang=="ar" else 39)
        v.require(cdp.js("document.activeElement?.dataset.folder==='telegram:22'"),"logical horizontal keyboard failed")
        keyboard(cdp,"End","End",35)
        v.require(cdp.js("document.activeElement?.dataset.folder==='archive'"),"End failed")
        keyboard(cdp,"Home","Home",36)
        v.require(cdp.js("document.activeElement?.dataset.folder==='all'"),"Home failed")
        v.require(cdp.js("document.querySelector('#folders [aria-pressed=true]').dataset.folder==='telegram:21'"),"keyboard focus changed filter")
        # The keyboard navigation above can scroll the horizontal rail. Its
        # scroll event closes an open menu, so finish that actual scroll before
        # asking for a menu. Do not bypass any menu or focus handler.
        cdp.js("""(() => {
          window.dpiMenuEvents=[];
          const capture=e=>{if(window.dpiMenuEvents.length<80)window.dpiMenuEvents.push({
            type:e.type,trusted:e.isTrusted,key:e.key,shift:e.shiftKey,
            target:{id:e.target.id,tag:e.target.nodeName,cls:e.target.getAttribute?.('class'),
              action:e.target.closest?.('[data-folder-action]')?.dataset.folderAction,folder:e.target.closest?.('[data-folder]')?.dataset.folder},
            related:{id:e.relatedTarget?.id,tag:e.relatedTarget?.nodeName,action:e.relatedTarget?.closest?.('[data-folder-action]')?.dataset.folderAction},
            point:[e.clientX,e.clientY],active:document.activeElement?.id||document.activeElement?.dataset?.folder||document.activeElement?.dataset?.folderAction,
            scroll:document.querySelector('#folders').scrollLeft,menu:!document.querySelector('#folder-menu').hidden})};
          if(!window.dpiMenuCapture){window.dpiMenuCapture=capture;
            for(const kind of ['keydown','contextmenu','pointerdown','pointerup','mousedown','mouseup','click','focusin','focusout','scroll'])document.addEventListener(kind,capture,true);}
          const menu=document.querySelector('#folder-menu');
          window.dpiMenuOriginal=menu;
          window.dpiMenuMutation?.disconnect();
          window.dpiMenuMutation=new MutationObserver(records=>{
            for(const record of records)if(window.dpiMenuEvents.length<80)window.dpiMenuEvents.push({
              type:'mutation',attr:record.attributeName,old:record.oldValue,new:menu.getAttribute(record.attributeName),
              menuSame:document.querySelector('#folder-menu')===menu,root:folderMenuTarget?.chip?.dataset.folder,
              scroll:[scrollX,scrollY],viewport:[visualViewport.width,visualViewport.height,visualViewport.offsetLeft,visualViewport.offsetTop]
            });
          });
          window.dpiMenuMutation.observe(menu,{attributes:true,attributeOldValue:true,attributeFilter:['style','hidden']});
          const el=document.querySelector(%s);
          el.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
          el.focus({preventScroll:true});
        })()""" % json.dumps(row))
        scroll=cdp.js("document.querySelector('#folders').scrollLeft")
        time.sleep(.25)
        v.require(cdp.js("document.activeElement?.dataset.folder")== 'telegram:21',"top invoking focus lost")
        v.require(cdp.js("document.querySelector('#folders').scrollLeft")==scroll,"top invoking scroll did not settle")
        print("DPI measured menu geometry",lang,width,theme,native,top["viewport"],top["dpr"],flush=True)
        try:
            keyboard(cdp,"F10","F10",121,8)
            v.await_(lambda:cdp.js("!document.querySelector('#folder-menu').hidden"),"top context menu failed")
            # Ordinary rendered-menu interaction is a separate receipt from the
            # immediate pre-render input failure. Allow two actual frames and
            # require the visible rect to equal the final inline placement,
            # not a fixed sleep or a retry of the click.
            ready=cdp.call("Runtime.evaluate",expression="""(async()=>{
              const m=document.querySelector('#folder-menu'),target=folderMenuTarget?.chip;
              await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);
              const r=m.getBoundingClientRect(),c=getComputedStyle(m);
              return {inline:[parseFloat(m.style.left),parseFloat(m.style.top)],computed:[parseFloat(c.left),parseFloat(c.top)],rect:[r.x,r.y],same:target===folderMenuTarget?.chip,hidden:m.hidden};
            })()""",awaitPromise=True,returnByValue=True)["result"]["value"]
            v.require(ready["same"] and not ready["hidden"] and all(abs(i-c)<.1 and abs(i-r)<.1 for i,c,r in zip(ready["inline"],ready["computed"],ready["rect"])),"rendered menu placement does not equal inline target")
            print("DPI ordinary rendered menu",lang,width,theme,json.dumps(ready),flush=True)
            screenshot(cdp,out/f"{lang}-{width}-{theme}-context-rendered.png")
            # Instrument one real pointer action; before/after snapshots use
            # CSS coordinates, exactly the coordinate space of CDP Input.
            point=cdp.js("""(() => {
              const b=document.querySelector('#folder-menu [data-folder-action="settings"]');
              const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};
            })()""")
            def ptr_state():
                return cdp.js("""(() => {
                  const pt=%s,b=document.querySelector('#folder-menu [data-folder-action="settings"]'),
                  e=document.elementFromPoint(pt.x,pt.y);
                  return {point:pt,button:b?.getBoundingClientRect().toJSON(),
                    hit:{id:e?.id,tag:e?.nodeName,action:e?.closest('[data-folder-action]')?.dataset.folderAction},
                    menu:!document.querySelector('#folder-menu').hidden,active:document.activeElement?.dataset.folderAction||document.activeElement?.id,
                    inline:[document.querySelector('#folder-menu').style.left,document.querySelector('#folder-menu').style.top],
                    computed:[getComputedStyle(document.querySelector('#folder-menu')).left,getComputedStyle(document.querySelector('#folder-menu')).top],
                    menuRect:document.querySelector('#folder-menu').getBoundingClientRect().toJSON()};
                })()""" % json.dumps(point))
            print("DPI pointer before",json.dumps(ptr_state()),flush=True)
            for event in ("mousePressed","mouseReleased"):
                cdp.call("Input.dispatchMouseEvent",type=event,x=point["x"],y=point["y"],button="left",clickCount=1)
                print("DPI pointer "+event,json.dumps(ptr_state()),flush=True)
            v.await_(lambda:cdp.js("document.querySelector('#settings').open&&document.activeElement.id==='folder-position'"),"top layout focus missing",seconds=3)
        except Exception:
            print("DPI menu trace",json.dumps(cdp.js("window.dpiMenuEvents")),flush=True)
            screenshot(cdp,out/f"{lang}-{width}-{theme}-context-failed.png")
            # Keep original immediate pointer failure red. Separate actual
            # rendered-frame second-click and native keyboard activation.
            try:
                if cdp.js("!document.querySelector('#folder-menu').hidden"):
                    frames=cdp.call("Runtime.evaluate",expression="""(async()=>{
                      const m=document.querySelector('#folder-menu');
                      const s=()=>({inline:[m.style.left,m.style.top],computed:[getComputedStyle(m).left,getComputedStyle(m).top],rect:m.getBoundingClientRect().toJSON(),same:m===window.dpiMenuOriginal,target:folderMenuTarget?.chip?.dataset.folder,scroll:[scrollX,scrollY],viewport:[visualViewport.width,visualViewport.height,visualViewport.offsetLeft,visualViewport.offsetTop]});
                      const a=s();await new Promise(requestAnimationFrame);const b=s();await new Promise(requestAnimationFrame);return [a,b,s()];
                    })()""",awaitPromise=True,returnByValue=True)["result"]["value"]
                    print("DPI separate rendered frames",json.dumps(frames),flush=True)
                    click(cdp,'#folder-menu [data-folder-action="settings"]')
                    v.await_(lambda:cdp.js("document.querySelector('#settings').open&&document.activeElement.id==='folder-position'"),"independent two-frame pointer action failed",seconds=3)
                    print("DPI separate rendered pointer positive after original red",lang,width,theme,flush=True)
                    cdp.escape()
                    v.await_(lambda:cdp.js("!document.querySelector('#settings').open&&document.activeElement?.dataset.folder==='telegram:21'"),"independent pointer focus return failed")
                    keyboard(cdp,"F10","F10",121,8)
                    v.await_(lambda:cdp.js("!document.querySelector('#folder-menu').hidden"),"independent menu reopen failed")
                    keyboard(cdp,"End","End",35)
                    v.require(cdp.js("document.activeElement?.dataset.folderAction")== "settings","independent keyboard action focus failed")
                    cdp.call("Input.dispatchKeyEvent",type="keyDown",key="Enter",code="Enter",text="\r",unmodifiedText="\r",windowsVirtualKeyCode=13)
                    cdp.call("Input.dispatchKeyEvent",type="keyUp",key="Enter",code="Enter",windowsVirtualKeyCode=13)
                    v.await_(lambda:cdp.js("document.querySelector('#settings').open&&document.activeElement.id==='folder-position'"),"independent keyboard action failed",seconds=3)
                    print("DPI keyboard positive after pointer failure",lang,width,theme,flush=True)
            except Exception as diagnostic:
                print("DPI independent diagnostic red",str(diagnostic)[:160],flush=True)
            print("DPI complete menu events",json.dumps(cdp.js("window.dpiMenuEvents")),flush=True)
            raise
        cdp.escape()
        v.await_(lambda:cdp.js("!document.querySelector('#settings').open&&document.activeElement?.dataset.folder==='telegram:21'"),"top context return failed")
        screenshot(cdp,out/f"{lang}-{width}-{theme}-top60.png")
        click(cdp,"#btn-sidebar-collapse")
        topwide=v.await_(lambda:(s if abs((s:=snapshot(cdp))["rail"]["w"]-184)<2 else None),"top expanded width did not settle")
        v.require(topwide["dpr"]==1.25,"top-wide DPR changed")
        twb=top_geometry(cdp)
        log_bounds(out,lang,width,theme,"topwide",twb)
        print("W11 Topwide",lang,width,theme,"rail",topwide["rail"]["w"],"root_overflow",topwide["overflow"],"same_nodes",twb["preserved"],"errors",twb["errors"],flush=True)
        v.require(not topwide["overflow"] and not twb["errors"] and twb["preserved"],"top expanded geometry failed")
        screenshot(cdp,out/f"{lang}-{width}-{theme}-top184.png")
        place(cdp,"side")
        v.require(cdp.js("document.querySelector('#folders').parentElement.id==='sidebar'&&window.nativeFolderNode===document.querySelector('#folders')&&window.nativeFolderChildren.every((r,i)=>r===document.querySelector('#folders').children[i])"),"return side lost node identity")
        results.append({"lang":lang,"requested_outer":[width,height],"native":native,"theme":theme,"expanded":expanded,"compact":compact,"top":top,"topwide":topwide,"expanded_bounds":eb,"compact_bounds":cb,"top_bounds":tb,"topwide_bounds":twb})
        print("W11 Folder PASS",lang,width,theme,"HWND",native,"viewport",top["viewport"],"DPR",top["dpr"],"side184/60 top184/60",flush=True)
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
