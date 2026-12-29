// Exact production scheduler extracted into deterministic, dummy DOM fixtures.
// Counts inspection work, not elapsed frame time or real media/network activity.
'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const src=fs.readFileSync('web/static/app.js','utf8');
const a=src.indexOf('const inlinePreviewQueue'),b=src.indexOf("// A preview's picture is a band inside a card",a);
assert.ok(a>=0&&b>a);
function fixture(){
 let now=0,id=0,callback,bounds={top:100,bottom:500},inspected=0,geometry=0,listReads=0;
 const timers=new Map(),frames=[],started=[],observed=[];
 const list={getBoundingClientRect:()=>{listReads++;return {...bounds}},addEventListener(){}};
 const ctx=vm.createContext({
  document:{getElementById:()=>list},
  IntersectionObserver:class{constructor(cb){callback=cb;}observe(card){observed.push(card.id);}unobserve(){}},
  clearTimeout:n=>timers.delete(n),setTimeout:(fn,ms)=>{const n=++id;timers.set(n,{fn,due:now+ms});return n;},
  requestAnimationFrame:fn=>{const n=++id;frames.push({n,fn});return n;},
  cancelAnimationFrame:n=>{const at=frames.findIndex(f=>f.n===n);if(at>=0)frames.splice(at,1);},
  showInlineImage:async card=>started.push(card.id)
 });
 vm.runInContext(src.slice(a,b),ctx);
 const card=(id,top,connected=true)=>({id,get isConnected(){inspected++;return connected;},getBoundingClientRect(){geometry++;return {top,bottom:top+40};}});
 const advance=ms=>{const end=now+ms;for(;;){const next=[...timers].filter(([,v])=>v.due<=end).sort((a,b)=>a[1].due-b[1].due)[0];if(!next)break;now=next[1].due;timers.delete(next[0]);next[1].fn();}now=end;};
 return {card,advance,frames,started,observed,scroll:()=>ctx.noteMessagesScroll(),
   entries:cards=>callback(cards.map(target=>({target,isIntersecting:true})),{unobserve(){}}),
   frame:()=>{for(const {fn} of frames.splice(0))fn();},
   bounds:v=>bounds=v,reset:()=>{inspected=0;geometry=0;listReads=0;},
   receipt:()=>({inspected,geometry,listReads,started:[...started],observed:observed.length,frames:frames.length})};
}
test('positive: small stationary drain preserves visible order and reobserves offscreen',()=>{
 const f=fixture();f.scroll();f.entries([f.card(1,220),f.card(2,240),f.card(3,900)]);
 f.advance(120);assert.deepEqual(f.started,[1,2]);assert.deepEqual(f.observed,[3]);
});
test('large skipped queue yields after bounded inspection and eventually drains',()=>{
 const f=fixture();f.scroll();
 const cards=Array.from({length:600},(_,i)=>f.card(i+1,900,i%2===0));
 f.entries(cards);f.reset();f.advance(120);const first=f.receipt();
 // 64 is a generous proof budget relative to 3 media starts: only a
 // measured bounded inspection count is required; no CPU-time claim.
 console.log('first drain turn',JSON.stringify(first));
 assert.ok(first.inspected<=64&&first.geometry<=64,'skipped cards may not consume the entire queue in one turn');
 assert.equal(first.started.length,0);
 let turns=0;while(f.frames.length&&turns++<600){f.reset();f.frame();const r=f.receipt();assert.ok(r.inspected<=64&&r.geometry<=64);}
 assert.equal(f.frames.length,0);assert.equal(f.observed.length,300);
});
test('later frame uses current list geometry, not a stale snapshot',()=>{
 const f=fixture();f.scroll();f.entries([f.card(1,200),f.card(2,220),f.card(3,240),f.card(4,260),f.card(5,1000)]);
 f.reset();f.advance(120);assert.deepEqual(f.started,[1,2,3]);assert.ok(f.frames.length);
 // A list relocation/resize between frames without another scroll event.
 f.bounds({top:900,bottom:1200});f.reset();f.frame();const r=f.receipt();
 console.log('relocated list second frame',JSON.stringify(r));
 assert.ok(r.listReads>=1,'refresh current list bounds each frame');
 assert.deepEqual(f.started,[1,2,3,5]);assert.deepEqual(f.observed,[4]);
});
