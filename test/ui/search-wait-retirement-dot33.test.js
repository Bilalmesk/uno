// Proof-only: run production search continuations with a fake clock and
// synthetic deferred API errors. No network calls, real users, or query text.
'use strict';
const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict');
const {test}=require('node:test');
const src=fs.readFileSync('web/static/app.js','utf8');
function between(a,b){const i=src.indexOf(a),j=src.indexOf(b,i+a.length);assert.ok(i>=0&&j>i);return src.slice(i,j);}
const code=between('function worldSnapshotCurrent(view)','function setSearchScope(scope)')+
  between('function beginWorldSearch(query)','// Each sentence is a t() literal so the Arabic table can see it.')+
  between('function everywhereSnapshotCurrent(view)','// Each sentence is a t() literal so the Arabic table can see it.');
function fixture(kind){
  const state={searchScope:kind==='world'?'public':'everywhere',worldRequest:0,everywhereRequest:0,worldWaitUntil:0,everywhereWaitUntil:0,worldWaitTimer:null};
  let account=1; const req=[], paints=[];
  const c=vm.createContext({state,accountView:{changing:false},signedInAccount:()=>account,chatMenuScope:()=>String(account),
    $:()=>({hidden:false}), Date:{now:()=>100000}, URLSearchParams,
    setTimeout:()=>1,clearTimeout:()=>{}, renderWorldResults:()=>paints.push(state.worldSnapshot?.phase),
    renderEverywhereResults:()=>paints.push(state.everywhereSnapshot?.phase),
    api:(path)=>new Promise((resolve,reject)=>req.push({path,resolve,reject}))});
  vm.runInContext(code,c);
  const begin=kind==='world'?c.beginWorldSearch:c.beginEverywhereSearch;
  const run=kind==='world'?c.runWorldSearch:c.runEverywhereSearch;
  const wait=()=>state[kind==='world'?'worldWaitUntil':'everywhereWaitUntil'];
  return {state,req,paints,begin,run,wait,switchAccount:()=>{account=2;state.worldWaitUntil=state.everywhereWaitUntil=0;begin('DUMMY-new-account');}};
}
const refusal={status:429,retryAfter:30,code:'search_flood'};
for(const kind of ['world','everywhere']){
 test(kind+' current wait is respected',async()=>{
   const f=fixture(kind);f.begin('DUMMY-first');const q=f.run();f.req[0].reject(refusal);await q;
   assert.equal(f.wait(),130000);f.begin('DUMMY-second');await f.run();assert.equal(f.req.length,1);
 });
 test(kind+' late same-account wait survives a query replacement before next dispatch',async()=>{
   const f=fixture(kind);f.begin('DUMMY-first');const q=f.run();
   f.begin('DUMMY-second');f.req[0].reject(refusal);await q;
   const next=f.run();const count=f.req.length; if(count>1)f.req[1].resolve(kind==='world'?{results:[]}:{hits:[]});await next;
   console.log(kind,'same account late wait',JSON.stringify({deadline:f.wait(),requests:count}));
   assert.equal(count,1,'no further API request during a known account wait');
   assert.equal(f.wait(),130000);
 });
 test(kind+' retired account wait cannot throttle the new account',async()=>{
   const f=fixture(kind);f.begin('DUMMY-first');const q=f.run();f.switchAccount();
   f.req[0].reject(refusal);await q; assert.equal(f.wait(),0);
   const next=f.run();assert.equal(f.req.length,2);f.req[1].resolve(kind==='world'?{results:[]}:{hits:[]});await next;
 });
}
