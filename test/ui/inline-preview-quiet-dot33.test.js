// Isolated production queue scheduling proof: fake timers/RAF/observer and
// fixture cards only. No network, real media or native rendering.
'use strict';
const {test}=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm');
const src=fs.readFileSync('web/static/app.js','utf8');
const a=src.indexOf('const inlinePreviewQueue'), b=src.indexOf('// A preview\'s picture is a band inside a card',a);
assert.ok(a>=0&&b>a,'exact production scheduler bounds');
function fixture(){
  let now=0,id=0,observeCallback; const timers=new Map(),frames=[],started=[],observed=[];
  const list={getBoundingClientRect:()=>({top:100,bottom:500}),addEventListener:()=>{}};
  const c=vm.createContext({
    document:{getElementById:()=>list},
    IntersectionObserver:class {constructor(cb){observeCallback=cb;} observe(card){observed.push(card.id);} unobserve(){}},
    clearTimeout:(n)=>timers.delete(n),
    setTimeout:(fn,ms)=>{const n=++id;timers.set(n,{fn,due:now+ms});return n;},
    requestAnimationFrame:(fn)=>{const n=++id;frames.push({n,fn});return n;},
    cancelAnimationFrame:(n)=>{const at=frames.findIndex(f=>f.n===n);if(at>=0)frames.splice(at,1);},
    showInlineImage:async(card)=>{started.push(card.id);},
  });
  vm.runInContext(src.slice(a,b),c);
  const card=(id,top=200,connected=true)=>({id,isConnected:connected,getBoundingClientRect:()=>({top,bottom:top+40})});
  const entries=(cards)=>observeCallback(cards.map(target=>({target,isIntersecting:true})), {unobserve(){}});
  const scroll=()=>c.noteMessagesScroll();
  const advance=(ms)=>{
    const end=now+ms;
    for(;;){const next=[...timers].filter(([,v])=>v.due<=end).sort((a,b)=>a[1].due-b[1].due)[0];
      if(!next)break;now=next[1].due;timers.delete(next[0]);next[1].fn();}
    now=end;
  };
  const frame=()=>{const pending=frames.splice(0);for(const {fn} of pending)fn();};
  return {card,entries,scroll,advance,frame,started,observed,frames};
}
test('stationary card begins immediately',()=>{
  const f=fixture();f.entries([f.card(1)]);assert.deepEqual(f.started,[1]);
});
test('quiet window re-arms and begins at most three per frame',()=>{
  const f=fixture();f.scroll();f.entries([1,2,3,4,5].map(i=>f.card(i)));
  f.advance(110);f.scroll();f.advance(119);assert.deepEqual(f.started,[]);
  f.advance(1);assert.deepEqual(f.started,[1,2,3]);f.frame();assert.deepEqual(f.started,[1,2,3,4,5]);
});
test('offscreen cards are handed back and disconnected cards not started',()=>{
  const f=fixture();f.scroll();f.entries([f.card(1),f.card(2,900),f.card(3,220,false)]);
  f.advance(120);assert.deepEqual(f.started,[1]);assert.deepEqual(f.observed,[2]);
});
test('renewed scroll retires a previous RAF flush until the new quiet window',()=>{
  const f=fixture();f.scroll();f.entries([1,2,3,4,5,6,7].map(i=>f.card(i)));
  f.advance(120);assert.deepEqual(f.started,[1,2,3]);assert.equal(f.frames.length,1);
  f.scroll();f.advance(10);f.frame();
  console.log('renewed scroll started before quiet',JSON.stringify(f.started));
  assert.deepEqual(f.started,[1,2,3],'no additional fetch start during renewed scroll');
  f.advance(110);f.frame();f.frame();
  assert.deepEqual(f.started,[1,2,3,4,5,6,7],'all still-visible cards eventually start exactly once');
});

test('even a delivered stale frame cannot start more cards',()=>{
  const f=fixture();f.scroll();f.entries([1,2,3,4,5,6,7].map(i=>f.card(i)));
  f.advance(120);const stale=f.frames[0].fn;f.scroll();
  assert.equal(f.frames.length,0,'pending frame cancelled');f.advance(10);stale();
  assert.deepEqual(f.started,[1,2,3]);f.advance(110);f.frame();
  assert.deepEqual(f.started,[1,2,3,4,5,6,7]);
});
