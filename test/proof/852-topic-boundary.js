const assert=require('node:assert/strict');
const puppeteer=require('puppeteer-core');

const target='http://127.0.0.1:8971/#peer=channel:901';
const peer={key:'channel:901',kind:'channel',title:'Synthetic forum',group:true,forum:true};
const mk=(id,out=false)=>({peer_key:peer.key,msg_id:id,sender_key:out?'user:99':'user:2',
  ts:1700000000+id,text:'DUMMY '+id,media_kind:'',media_json:'',out,reply_to:0,reply_to_top:7,forum_topic:1,forum_topic_root:7});
const cases=[
  {name:'positive-topic-not-peer-or-sibling',floor:470,unread:2,peerFloor:480,rows:[mk(469),mk(470),mk(471),mk(472)],want:471},
  {name:'zero-count-outgoing-only',floor:470,unread:0,peerFloor:480,rows:[mk(470),mk(471,true),mk(472,true)],want:null},
  {name:'explicit-zero',floor:0,unread:2,peerFloor:480,rows:[mk(471),mk(472)],want:471,wantFloor:0},
  {name:'omitted-unknown',unread:2,peerFloor:480,rows:[mk(471),mk(472)],want:null,wantFloor:null},
  {name:'explicit-null-unknown',floor:null,unread:2,peerFloor:480,rows:[mk(471),mk(472)],want:null,wantFloor:null},
  {name:'partial-newest-gap',floor:470,unread:8,peerFloor:480,rows:Array.from({length:50},(_,i)=>mk(510+i)),next:510,want:null},
  {name:'exhausted-positive-floor-before-oldest',floor:470,unread:2,peerFloor:480,rows:[mk(510),mk(511)],next:0,want:510},
  {name:'count-zero-then-live-incoming',floor:470,unread:0,top:470,peerFloor:480,rows:[mk(470)],next:0,live:mk(471),want:471},
  {name:'count-zero-top-already-471',floor:470,unread:0,top:471,peerFloor:480,rows:[mk(470)],next:0,live:mk(471),want:null},
  {name:'count-zero-top-omitted',floor:470,unread:0,omitTop:true,peerFloor:480,rows:[mk(470)],next:0,live:mk(471),want:null},
  {name:'count-zero-top-malformed',floor:470,unread:0,top:'470',peerFloor:480,rows:[mk(470)],next:0,live:mk(471),want:null},
  {name:'transient-prehistory-then-partial',floor:470,unread:8,peerFloor:480,rows:Array.from({length:50},(_,i)=>mk(510+i)),next:510,holdHistory:true,want:null},
  {name:'unaccepted-two-events-then-full',floor:470,unread:1,peerFloor:480,rows:[mk(470),mk(471)],next:0,holdHistory:true,preRows:[mk(470),mk(471)],want:471},
  {name:'malformed-negative',floor:-470,unread:2,peerFloor:480,rows:[mk(471),mk(472)],want:null,wantFloor:null},
  {name:'malformed-numeric-string',floor:'470',unread:2,peerFloor:480,rows:[mk(470),mk(471)],want:null,wantFloor:null},
  {name:'current-topic-refresh',floor:470,refresh:471,unread:2,peerFloor:480,rows:[mk(470),mk(471),mk(472)],want:472},
];
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

(async()=>{
 const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-gpu','--force-prefers-reduced-motion']});
 const mismatches=[];
 try{
  for(const c of cases){
   const context=await browser.createBrowserContext(),page=await context.newPage();
   await page.setViewport({width:1100,height:760});
   const requests=[],reads=[],errors=[];
   let listCalls=0,release=null,releaseHistory=null;
   page.on('pageerror',e=>errors.push(e.message));
   await page.setRequestInterception(true);
   page.on('request',r=>{
    const u=new URL(r.url()),p=u.pathname,key=u.searchParams.get('peer');
    const answer=(obj,status=200)=>r.respond({status,contentType:'application/json',body:JSON.stringify(obj)});
    if(p==='/api/read'||p==='/api/read-partial'){
     reads.push({p,body:r.postData()});return answer({ok:true});
    }
    if(p==='/api/topics'&&key===peer.key){
     listCalls++;
     const row={id:7,title:'Off topic',unread:c.unread};
     if(!c.omitTop)row.top=Object.hasOwn(c,'top')?c.top:c.rows.at(-1).msg_id;
     if(Object.hasOwn(c,'floor'))row.read_inbox=c.floor;
     const response={topics:[{id:11,title:'Sibling',top:999,unread:1,read_inbox:999},row],total:2,complete:true};
     if(c.refresh!==undefined&&listCalls>1){
      row.read_inbox=c.refresh;
      release=()=>answer(response);
      return;
     }
     return answer(response);
    }
    if(p==='/api/messages'&&key===peer.key){
     const topic=u.searchParams.get('topic');
     requests.push({topic,around:u.searchParams.get('around'),before:u.searchParams.get('before'),refill:u.searchParams.get('refill')});
     if(topic==='7'){
      const before=u.searchParams.get('before');
      const rows=before?[]:c.rows;
      const result={messages:rows,peers:{[peer.key]:peer},read_inbox:c.peerFloor,read_outbox:c.peerFloor,next_before:before?0:(c.next||0),hidden_count:0};
      if(c.holdHistory&&!before){releaseHistory=()=>answer(result);return;}
      return answer(result);
     }
     // Peer-wide ordinary control: a genuine incoming row just beyond its
     // own marker, independent of the topic's floor. Hold/read interception
     // prevents any fixture mutation.
     return answer({messages:[mk(449),mk(450),mk(451)],peers:{[peer.key]:peer},read_inbox:450,read_outbox:450,next_before:0,hidden_count:0});
    }
    return r.continue();
   });
   await page.goto(target,{waitUntil:'domcontentloaded'});
   await page.waitForFunction(()=>state.active==='channel:901'&&!!document.querySelector('.msg[data-id="451"]')&&Array.isArray(state.topicList?.list));
   // Let ordinary automatic read attempts drain before counting selected-topic
   // requests; all intercepted even when they belong to the ordinary view.
   await sleep(300);
   const ordinary=await page.evaluate(()=>{
    const nodes=[...document.querySelector('#messages').children];
    const i=nodes.findIndex(n=>n.matches('.divider.unread'));
    return {floor:state.readInbox,known:state.readInboxKnown,next:i<0?null:Number(nodes.slice(i+1).find(n=>n.matches('.msg'))?.dataset.id),topic:state.topic};
   });
   const beforeReads=reads.length, beforeRequests=requests.length;
   await page.click('#topic-bar-open');
   await page.waitForSelector('#topic-menu [data-topic-id="7"]',{visible:true});
   await page.click('#topic-menu [data-topic-id="7"]');
   const snapshot=()=>page.evaluate(()=>{
    const nodes=[...document.querySelector('#messages').children];
    const ds=nodes.map((n,i)=>n.matches('.divider.unread')?{
      text:n.textContent.trim(),next:Number(nodes.slice(i+1).find(x=>x.matches('.msg'))?.dataset.id)
    }:null).filter(Boolean);
    return {topic:state.topic,floor:topicFloor(),peerFloor:state.readInbox,peerKnown:state.readInboxKnown,
      listLoad:state.topicList.load,chatLoad:state.chatLoad,listFloor:state.topicList.list?.find(t=>t.id===7)?.read_inbox,listTop:state.topicList.list?.find(t=>t.id===7)?.top,
      rows:nodes.filter(n=>n.matches('.msg')).map(n=>Number(n.dataset.id)),hasMore:state.hasMore,historyBefore:state.historyBefore,
      lines:ds,bar:document.querySelector('#topic-bar-name').textContent.trim(),note:document.querySelector('#topic-bar-state').textContent.trim(),
      composerDisabled:document.querySelector('#composer').disabled,
      focus:document.activeElement?.id||document.activeElement?.tagName,scrollTop:document.querySelector('#messages').scrollTop,scrollMax:Math.max(0,document.querySelector('#messages').scrollHeight-document.querySelector('#messages').clientHeight)};
   });
   let prehistory=null;
   if(c.holdHistory){
    const stop=Date.now()+3000;
    while(!releaseHistory&&Date.now()<stop)await sleep(20);
    assert.ok(releaseHistory,'authoritative scoped history request actually pending');
    const pendingRows=c.preRows||[c.rows.at(-1)];
    for(const message of pendingRows) await page.evaluate(message=>handleEvent('message',{peer_key:message.peer_key,message}),message);
    const message=pendingRows.at(-1);
    await page.waitForFunction(ids=>state.topic===7&&ids.every(id=>state.messages.some(m=>m.msg_id===id)),{},pendingRows.map(m=>m.msg_id));
    // The normal event appends into the pending window, which need not request
    // the list until the next full paint. Exercise the real renderer on that
    // event-provided state; no direct message, list or cursor assignment.
    await page.evaluate(()=>renderMessages());
    await page.waitForFunction(last=>state.topic===7&&!!document.querySelector('.msg[data-id="'+last+'"]')&&state.topicList.load===state.chatLoad&&Array.isArray(state.topicList.list),{},message.msg_id);
    prehistory=await snapshot();
    await releaseHistory();
    await page.waitForFunction(({cursor,first})=>state.historyBefore===cursor&&state.hasMore===(cursor>0)&&!!document.querySelector('.msg[data-id="'+first+'"]'),{}, {cursor:c.next||0,first:c.rows[0].msg_id});
   }
   await page.waitForFunction(last=>state.topic===7&&!!document.querySelector('.msg[data-id="'+last+'"]'),{},c.rows.at(-1).msg_id);
   let held=null;
   if(c.refresh!==undefined){
    const end=Date.now()+3000;
    while(!release&&Date.now()<end)await sleep(20);
    assert.ok(release,'second current topic list actually held');
    held=await snapshot();
    await release();
    await page.waitForFunction(()=>state.topicList.load===state.chatLoad&&state.topicList.list?.find(t=>t.id===7)?.read_inbox===471);
   }else await page.waitForFunction(()=>Array.isArray(state.topicList?.list)&&state.topicList.load===state.chatLoad);
   const settled=await snapshot();
   let live=null;
   if(c.live){
    // The topic count came from the completed current-list snapshot. Deliver
    // an actual scoped message through the app's event entry after that,
    // not by assigning state.messages or inventing a new topic count.
    assert.equal(settled.lines.length,0);
    await page.evaluate(message=>handleEvent('message',{peer_key:message.peer_key,message}),c.live);
    await page.waitForSelector('.msg[data-id="471"]');
    const appended=await snapshot();
    await page.evaluate(()=>renderMessages());
    live={appended,redrawn:await snapshot()};
   }
   // Exercise the scroll read guard with a real wheel, then wait for handler
   // debounce; nothing reaches Telegram because this is a loopback fixture.
   const messages=await page.$('#messages');
   const rect=await messages.boundingBox();
   await page.mouse.move(rect.x+rect.width/2,rect.y+Math.min(150,rect.height/2));
   await page.mouse.wheel({deltaY:600});
   await sleep(350);
   const actual=await snapshot();
   const scoped=requests.slice(beforeRequests);
   const selectedReads=reads.slice(beforeReads);
   console.log('CASE '+c.name+' '+JSON.stringify({ordinary,actual,settled,held,live,prehistory,scoped,selectedReads,errors}));
   assert.equal(actual.topic,7);
   assert.equal(actual.composerDisabled,true);
   assert.ok(scoped.some(q=>q.topic==='7'&&!q.around&&!q.refill),'scoped newest GET');
   assert.equal(selectedReads.length,0,'selected topic emitted peer-wide read');
   assert.deepEqual(errors,[]);
   if(c.name==='positive-topic-not-peer-or-sibling'){
    assert.equal(ordinary.floor,450);
    assert.equal(ordinary.topic,0);
    assert.equal(ordinary.next,451,'ordinary peer-wide divider follows peer floor');
   }
   if(Object.hasOwn(c,'wantFloor')&&actual.floor!==c.wantFloor)mismatches.push({name:c.name+' provenance',want:c.wantFloor,got:actual.floor});
   if(c.refresh!==undefined&&(held.floor!==null||held.lines.length!==0))mismatches.push({name:'held current-list must draw no stale divider',held});
   if(prehistory&&(prehistory.historyBefore!==null||prehistory.lines.length!==0))mismatches.push({name:'unaccepted history must not invent exhaustion',prehistory});
   if(live&&Object.hasOwn(c,'want')){
    const got=live.appended.lines.length===1?live.appended.lines[0].next:live.appended.lines.length===0?null:'multiple';
    if(got!==c.want)mismatches.push({name:c.name+' immediate append',want:c.want,got});
   }
   if(Object.hasOwn(c,'want')){
    const measured=c.refresh!==undefined?settled:live?live.redrawn:actual;
    const got=measured.lines.length===1?measured.lines[0].next:measured.lines.length===0?null:'multiple';
    if(got!==c.want)mismatches.push({name:c.name,want:c.want,got});
   }
   await context.close();
  }
 } finally {await browser.close();}
 console.log('EXACT MISMATCHES '+JSON.stringify(mismatches));
 if(mismatches.length)process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1;});
