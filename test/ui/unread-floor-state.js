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
  const state={active:key,chatLoad:1,historyFor:1,dialogs:[],messages:[outgoing],readInbox:0,readInboxKnown:false,readOutbox:0,peers:{},historyBefore:500};
  let paints=0;
  // The helpers applyHistory reads from the page. They are stubbed here rather
  // than extracted, so the harness tests the merge and not its neighbours: a
  // quote's preview and a message hidden on this device both arrive through
  // applyHistory, and neither changes the unread floor this asserts.
  const hiddenTimedService=()=>false, hiddenEffective=()=>false,
    withHiddenFlag=(m)=>m, replyScope=()=>'scope',
    coveredReplyTargets=()=>new Set(), mergeReplyPreviews=()=>false, applyPageReplies=()=>false,
    pruneReplyPreviews=()=>{},
    updateReadOutbox=()=>{}, rememberPeers=()=>{},
    isDeletedPeer=()=>false, renderMessages=()=>{paints++}, peerOf=()=>({}), savedMessagesKey=()=>saved,
    withdrawShellToast=()=>{}, confirmChannelFinalRead=()=>{}, renderDialogs=()=>{};
  ${segment('function topicFloor(', 'function historyWindow(')}
  ${segment('function historyWindow(', 'function hasUnreadBoundary(')}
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

  // A topic's floor is the topic object's own. Zero is a real floor - a topic
  // nobody has read is read to 0 - so the line belongs above the first message;
  // a row that stated nothing gives no line at all, and the two must not be
  // conflated.
  const first = {peer_key:key, msg_id:9, out:false};
  state.topicPeer = key; state.topic = 7;
  // A zero floor is stated, but the window still has to contain the floor for
  // the line to be the real boundary: with nothing at or below 0 loaded, the
  // first unread message is somewhere older and the line would claim it here.
  state.topicList = {peer:key, load:1, asked:true, error:'', list:[{id:7, read_inbox:0}]};
  assert.equal(boundary(first), false, 'a zero floor without its boundary loaded draws nothing');
  state.topicList.list = [{id:7, read_inbox:9}];
  assert.equal(boundary(first), false, 'a message at the floor is already read');
  state.topicList.list = [{id:7, read_inbox:null}];
  assert.equal(boundary(first), false, 'an unstated floor draws nothing');
  state.topicList.list = [{id:7}];
  assert.equal(boundary(first), false, 'a row with no field draws nothing');
  // A list read for a previous visit is not this window's answer: it carries
  // the previous visit's floor, and a line drawn from it is wrong until the new
  // list arrives. So it draws nothing rather than something stale.
  state.topicList = {peer:key, load:2, asked:true, error:'', list:[{id:7, read_inbox:0}]};
  assert.equal(boundary(first), false, 'a list from another window draws nothing');
  // This window's list answers, and the window contains the floor: the line is
  // the real boundary and is drawn.
  state.messages = [{peer_key:key, msg_id:5, out:false}, first];
  state.topicList = {peer:key, load:state.chatLoad, asked:true, error:'', list:[{id:7, read_inbox:5}]};
  assert.equal(boundary(first), true, 'a list from this window draws the line');
  // A line needs evidence that something is unread, the way the peer-wide view
  // does. His own messages past the floor are not unread, and a topic that says
  // nothing is unread draws nothing even though the floor is known.
  const floorAt = (floor, unread) => ({peer:key, load:state.chatLoad, asked:true, error:'',
    list:[{id:7, read_inbox:floor, unread}]});
  const read0 = {peer_key:key, msg_id:470, out:false}, out1 = {peer_key:key, msg_id:471, out:true};
  state.messages = [read0, out1];
  state.topicList = floorAt(470, 0);
  assert.equal(boundary(out1), false, 'outgoing-only beyond the floor draws nothing');
  assert.equal(boundary(read0), false, 'a message at the floor is read');
  // With a stated count above zero there is something unread, and the line goes
  // on the first message past the floor even when that message is his own - the
  // same rule the peer-wide view keeps, where skipping his own messages put the
  // line below ones already read.
  state.topicList = floorAt(470, 2);
  assert.equal(boundary(out1), true, 'a stated count puts the line on the first message past the floor');
  state.messages = [read0, {peer_key:key, msg_id:472, out:false}];
  state.topicList = floorAt(470, null);
  assert.equal(boundary(read0), false, 'still nothing at the floor itself');
  assert.equal(boundary(state.messages[1]), true, 'an incoming message past the floor draws the line');
  // The window has to reach the floor: a newest-page window that starts above it
  // has its real boundary somewhere older, and a line at the oldest row would
  // claim a boundary nobody has seen.
  state.messages = [{peer_key:key, msg_id:510, out:false}, {peer_key:key, msg_id:559, out:false}];
  state.topicList = floorAt(470, 3);
  assert.equal(boundary(state.messages[0]), false, 'a window above the floor draws nothing');
  // But an exhausted window holds the topic's first message: when the core says
  // nothing is older, the oldest row here is the first unread one.
  state.historyBefore = 0;
  assert.equal(boundary(state.messages[0]), true, 'an exhausted window draws above its first row');
  // A held request or an arrival must not be read as exhaustion: the flag starts
  // false, so only the core's accepted cursor proves there is nothing older.
  state.historyFor = 0;
  state.hasMore = false;
  assert.equal(boundary(state.messages[0]), false, 'the load flag alone is not exhaustion');
  assert.equal(boundary(state.messages[0]), false, 'a window whose answer has not been applied draws nothing');
  state.historyFor = 1;
  // An arrival at or below the floor while the request is still out proves
  // nothing about what this window covers, so the row shortcut waits for the
  // accepted history too.
  state.messages = [{peer_key:key, msg_id:470, out:false}, {peer_key:key, msg_id:471, out:false}];
  state.topicList = {peer:key, load:state.chatLoad, asked:true, error:'', list:[{id:7, read_inbox:470, unread:2, top:471}]};
  state.historyBefore = null; state.historyFor = 0;
  assert.equal(boundary(state.messages[1]), false, 'a row at the floor before history is accepted draws nothing');
  state.historyBefore = 500; state.historyFor = state.chatLoad;
  assert.equal(boundary(state.messages[1]), true, 'the same row after the history is accepted draws the line');
  state.messages = [{peer_key:key, msg_id:510, out:false}, {peer_key:key, msg_id:559, out:false}];
  state.historyBefore = 510;
  assert.equal(boundary(state.messages[0]), false, 'a partial cursor keeps the claim off');
  state.hasMore = true;
  // A snapshot that says nothing is unread still answers for messages that
  // arrived after it: a message newer than the snapshot top is fresh evidence,
  // and the count cannot speak for it.
  state.messages = [{peer_key:key, msg_id:470, out:false}, {peer_key:key, msg_id:471, out:false}];
  state.topicList = {peer:key, load:state.chatLoad, asked:true, error:'', list:[{id:7, read_inbox:470, unread:0, top:470}]};
  assert.equal(boundary(state.messages[1]), true, 'a message newer than the snapshot is unread');
  state.topicList = {peer:key, load:state.chatLoad, asked:true, error:'', list:[{id:7, read_inbox:470, unread:0, top:471}]};
  assert.equal(boundary(state.messages[1]), false, 'a message the snapshot already counted is not fresh');
  // Overriding a stated zero needs a known top to compare against: without one
  // there is no way to tell a fresh arrival from one the snapshot counted.
  state.topicList = {peer:key, load:state.chatLoad, asked:true, error:'', list:[{id:7, read_inbox:470, unread:0}]};
  assert.equal(boundary(state.messages[1]), false, 'an unknown top cannot override a stated zero');
  state.topicPeer = ''; state.topic = 0; state.topicList = null; state.messages = [outgoing];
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
  // Worst case: a confirmed zero floor with an outgoing-only 10k-row cache.
  // One context may inspect every loaded ID, but each row must reuse the
  // computed evidence rather than rescanning the whole history.
  let inspected=0;
  state.dialogs=[];
  state.messages=Array.from({length:10000},(_,i)=>({
    peer_key:key,out:true,get msg_id(){inspected++;return i+1;}
  }));
  const emptyContext=newMsgCtx();
  assert.equal(inspected,10000,'known-zero outgoing-only suffix scanned once');
  for (const message of state.messages.slice(1000,1250))
    assert.equal(unreadBoundary(message,emptyContext),false);
  assert.equal(inspected,10000,'outgoing-only boundary does not rescan evidence per row');
  // The oldest loaded incoming row also requires a full scan. Each boundary
  // then reads at most its own ID, independent of total loaded history size.
  state.messages[0].out=false;
  inspected=0;
  const unreadContext=newMsgCtx();
  assert.equal(inspected,10000);
  for (const message of state.messages.slice(1000,1250))
    assert.equal(unreadBoundary(message,unreadContext),true);
  assert.equal(inspected,10250,'positive evidence shared across window rows');
`);
run(assert);
console.log('ok  unread floor provenance, redraw and scoped unread evidence');
