// Proof-only: execute the exact renderer's reload and linked ownership functions,
// with deferred synthetic replies. No browser, Telegram account, or real requests.
'use strict';
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const src = fs.readFileSync('web/static/app.js', 'utf8');
function functionBefore(start, end) {
  const a = src.indexOf(start), b = src.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, 'exact product function boundaries');
  return src.slice(a, b);
}
const code = functionBefore('function linkedPostCurrent(view)', 'function unreadJumpCurrent(view)') +
  functionBefore('function reloadCurrentHistory()', '// A load that failed with no connection');
function fixture() {
  const calls = [], notices = [], opens = [];
  const state = {active:'channel:10', chatLoad:1, searchTarget:0};
  let account = 1, scope = 'DUMMY-scope-A';
  const c = vm.createContext({
    state, accountView:{changing:false}, linkedPostView:null,
    signedInAccount:()=>account, chatMenuScope:()=>scope,
    api:(url, opts)=>new Promise((resolve,reject)=>{
      calls.push({url,method:opts.method,peer:JSON.parse(opts.body).peer,resolve,reject});
    }),
    tn:(s,n)=>s.replace('{n}',String(n)),
    toast:(s,warning)=>notices.push({s,warning:!!warning}),
    openPeer:async(peer,post)=>{
      opens.push({peer,post}); state.active=peer; state.chatLoad++;
    },
  });
  vm.runInContext(code,c);
  const visit=(peer)=>{state.active=peer;state.chatLoad++;state.searchTarget=0;c.linkedPostView=null;};
  const switchAccount=(id)=>{account=id;scope='DUMMY-scope-'+id;visit(state.active);};
  const linked=()=>{state.searchTarget=42;const v={peer:state.active,post:42,load:state.chatLoad,account,scope,verifyAccess:true};c.linkedPostView=v;return v;};
  const begin=(view=null)=>{const p=c.reloadHistoryThen(state.active,view);assert.equal(calls.at(-1).url,'/api/history/reload');assert.equal(calls.at(-1).peer,state.active);assert.equal(calls.at(-1).method,'POST');return {p,req:calls.at(-1)};};
  return {c,state,calls,notices,opens,visit,switchAccount,linked,begin};
}
const found={ran:true,recovered:7,reached:true};
const partial={ran:true,recovered:3,reached:false};
async function expectRetired(f,q,reply=found) {
  q.req.resolve(reply); await q.p;
  console.log('retired observation', JSON.stringify({active:f.state.active,load:f.state.chatLoad,opens:f.opens,notices:f.notices}));
  assert.deepEqual({opens:f.opens,notices:f.notices},{opens:[],notices:[]},'retired refresh may not reopen or notify the new view');
}
test('positive: same current visit reopens and reports recovery', async()=>{
  const f=fixture(), q=f.begin(); q.req.resolve(found); await q.p;
  assert.deepEqual(f.opens,[{peer:'channel:10',post:undefined}]);
  assert.deepEqual(f.notices,[{s:'Recovered 7 messages.',warning:false}]);
});
test('positive: same current linked visit reopens precise post',async()=>{
  const f=fixture(), q=f.begin(f.linked()); q.req.resolve(partial); await q.p;
  assert.deepEqual(f.opens,[{peer:'channel:10',post:42}]);
  assert.equal(f.notices.length,1);assert.equal(f.notices[0].warning,true);
});
test('retired ordinary visit: A -> B -> A does not reopen same peer',async()=>{
  const f=fixture(), q=f.begin();f.visit('channel:20');f.visit('channel:10');await expectRetired(f,q);
});
test('retired same numeric peer after account switch: no notice or navigation',async()=>{
  const f=fixture(),q=f.begin();f.switchAccount(2);await expectRetired(f,q,partial);
});
test('retired linked view: existing linked guard also suppresses stale recovery toast',async()=>{
  const f=fixture(),q=f.begin(f.linked());f.visit('channel:20');await expectRetired(f,q);
});
test('retired failure: no navigation when the old request rejects',async()=>{
  const f=fixture(),q=f.begin();f.visit('channel:20');q.req.reject(new Error('DUMMY transport refusal'));await q.p;
  console.log('retired refusal observation',JSON.stringify({active:f.state.active,opens:f.opens,notices:f.notices}));
  assert.deepEqual({opens:f.opens,notices:f.notices},{opens:[],notices:[]});
});
