const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Isolated page-state regression: execute the actual production functions,
// with rendering observed rather than mocked business logic. The browser
// unread-landing fixture separately exercises the real DOM.
const app = fs.readFileSync(process.argv[2] || path.join(__dirname, '../../web/static/app.js'), 'utf8');
const segment = (from, to) => {
  const a = app.indexOf(from), b = app.indexOf(to, a + 1);
  assert.ok(a >= 0 && b > a, 'production source boundaries');
  return app.slice(a, b);
};
const from = app.includes('function hasUnreadBoundary()') ? 'function hasUnreadBoundary()' : 'function newMsgCtx()';
const run = new Function('assert', `
  const key = 'channel:90', other = 'channel:91', saved = 'user:1';
  const incoming = {peer_key:key,msg_id:7,out:false}, outgoing = {peer_key:key,msg_id:5,out:true};
  const state={active:key,dialogs:[],messages:[outgoing],readInbox:0,readInboxKnown:false,readOutbox:0,peers:{}};
  let paints=0;
  const hiddenTimedService=()=>false, updateReadOutbox=()=>{}, rememberPeers=()=>{},
    isDeletedPeer=()=>false, renderMessages=()=>{paints++}, peerOf=()=>({}), savedMessagesKey=()=>saved,
    withdrawShellToast=()=>{}, confirmChannelFinalRead=()=>{}, renderDialogs=()=>{};
  ${segment(from, '// stepCtx')}
  ${segment('function telegramCursor(', 'function touchDialog(')}
  ${segment('function applyHistory(', '\nasync function openPeer(')}
  ${segment('function applyDialogMeta(', '\nfunction applyDialogMessage(')}
  const boundary=m=>unreadBoundary(m,newMsgCtx());
  // Identical messages and numeric floor: only the knowledge changes.
  const reply={messages:[outgoing],read_inbox:0,read_outbox:0,peers:{},read_inbox_known:false};
  applyHistory(key,reply,[]);
  assert.equal(state.readInboxKnown,false,'missing dialog default zero is unknown');
  assert.equal(boundary(outgoing),false,'unknown cannot draw the divider');
  assert.equal(paints,0,'identical unknown snapshot needs no redraw');
  applyHistory(key,{...reply,read_inbox_known:true},[]);
  assert.equal(state.readInboxKnown,true,'confirmed zero is known');
  assert.equal(paints,1,'knowledge-only transition redraws the messages');
  assert.equal(boundary(outgoing),false,'known zero plus outgoing only is not unread');
  state.dialogs=[{peer:{key},dialog:{unread:1}}];
  assert.equal(boundary(outgoing),true,'positive unread evidence admits outgoing boundary');
  state.dialogs=[];
  state.messages=[outgoing,incoming];
  assert.equal(boundary(outgoing),true,'actual later unread incoming row can admit outgoing boundary');
  state.messages=[outgoing,{...incoming,deleted:true}];
  assert.equal(boundary(outgoing),false,'deleted incoming row is not evidence');
  state.messages=[outgoing,{...incoming,peer_key:other}];
  assert.equal(boundary(outgoing),false,'wrong peer is not evidence');
  state.messages=[outgoing,incoming];
  assert.equal(boundary({...outgoing,msg_id:2147483648}),false,'local placeholder cannot be boundary');
  state.active=saved;
  state.messages=[{...incoming,peer_key:saved}];
  assert.equal(boundary(state.messages[0]),false,'Saved Messages never gets divider');
  state.active=key;
  applyHistory(key,{...reply,read_inbox_known:false},[]);
  assert.equal(state.readInboxKnown,false,'known to unknown is honest');
  const prior=paints;
  applyHistory(key,{...reply,read_inbox_known:false},[]);
  assert.equal(paints,prior,'no repeated redraw for same unknown state');
  applyHistory(key,{...reply,read_inbox:7,read_inbox_known:undefined},[]);
  assert.equal(state.readInboxKnown,true,'legacy positive cursor remains usable');
  applyHistory(key,{...reply,read_inbox:999999999999,read_inbox_known:true},[]);
  assert.equal(state.readInboxKnown,false,'invalid cursor never becomes known zero');
  applyHistory(key,reply,[]);
  state.dialogs=[{peer:{key},dialog:{read_inbox:0,unread:1}}];
  const beforeMeta=paints;
  applyDialogMeta({peer_key:key,read_inbox:0,unread:1});
  assert.equal(state.readInboxKnown,true,'a confirmed zero read event proves the floor');
  assert.equal(paints,beforeMeta+1,'zero confirmation with unchanged number redraws');
  assert.equal(boundary(outgoing),true,'the actual unread boundary is visible');
  const beforeCleared=paints;
  applyDialogMeta({peer_key:key,unread:0});
  assert.equal(boundary(outgoing),false,'zero unread removes outgoing-only boundary');
  assert.equal(paints,beforeCleared+1,'unread evidence-only transition redraws');
`);
run(assert);
console.log('ok  unread floor provenance, redraw and scoped unread evidence');
