const assert=require('node:assert/strict');
const puppeteer=require('puppeteer-core');
const pause=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-gpu'],defaultViewport:{width:1280,height:900}});
 const peer='user:1';
 let seq=700000;
 async function run(which){
  const page=await browser.newPage(), asks=[], errors=[], hides=[];
  const id=++seq, rid=id+100, text='DUMMY-SOURCE-'+which;
  const row=(msg_id,body,reply_to=0)=>({peer_key:peer,msg_id,sender_key:peer,ts:1700000000+msg_id%1000,text:body,out:false,reply_to,media_kind:'',media_json:''});
  const reply=(req,status,body)=>req.respond({status,contentType:'application/json',body:JSON.stringify(body)});
  const preview={name:'Synthetic Sender',text};
  page.on('pageerror',e=>errors.push(e.message));await page.setRequestInterception(true);
  page.on('request',req=>{
   const u=new URL(req.url());
   if(u.pathname==='/api/messages'&&u.searchParams.get('peer')===peer)return reply(req,200,{messages:[row(rid,'ordinary reply',id)],peers:{},replies:{},read_inbox:rid,read_inbox_known:true,next_before:0});
   if(u.pathname==='/api/reply-source'&&u.searchParams.get('peer')===peer&&u.searchParams.get('id')===String(id)){asks.push(req);return;}
   if(u.pathname==='/api/message/hide'&&req.method()==='POST'){hides.push(JSON.parse(req.postData()));return reply(req,200,{hidden_count:1});}
   return req.continue();
  });
  const snap=()=>page.evaluate((id,rid)=>{
   const quote=document.querySelector('.msg[data-id="'+rid+'"] .quote');
   return {peer:state.active,load:state.chatLoad,scope:chatMenuScope(),account:signedInAccount(),pending:quote?.dataset.preview||'',text:quote?.querySelector('.quote-text')?.textContent||'',cache:state.replies[replyScope('user:1')]?.[id]?.text||'',hidden:state.hiddenIDs?.[replyScope('user:1')]?.has(id)||false,source:!!document.querySelector('.msg[data-id="'+id+'"]')};
  },id,rid);
  const waitAsk=async n=>{for(let i=0;i<100&&asks.length<n;i++)await pause(50);assert.equal(asks.length,n);};
  const revisit=async()=>{
   await page.click('#chatlist .row[data-peer="user:2"]');
   await page.waitForFunction(()=>state.active==='user:2'&&!state.pendingHistory);
   await page.click('#chatlist .row[data-peer="user:1"]');
   await page.waitForFunction(rid=>state.active==='user:1'&&document.querySelector('.msg[data-id="'+rid+'"] .quote')&&!state.pendingHistory,{},rid);
  };
  try{
   await page.goto('http://127.0.0.1:8901/#peer=user:1',{waitUntil:'domcontentloaded'});
   await waitAsk(1);await page.waitForFunction(()=>!state.pendingHistory);
   let before=await snap();assert.equal(before.pending,'pending');assert.equal(before.text,'');
   if(which==='hide'){
    // Source becomes available while automatic request is held, then the
    // actual hide operation is completed through the normal renderer/API.
    await page.evaluate(source=>handleEvent('message',{peer_key:'user:1',message:source}),row(id,text));
    await page.waitForFunction(id=>state.messages.some(m=>m.msg_id===id),{},id);
    await page.evaluate(id=>hideMessage(state.messages.find(m=>m.msg_id===id),true),id);
    before=await snap();assert.equal(before.hidden,true);assert.equal(before.source,false);assert.equal(before.text,'');assert.equal(hides.length,1);
   }else if(which==='edit'){
    await page.evaluate(source=>handleEvent('message',{peer_key:'user:1',message:source}),row(id,'DUMMY-CURRENT-EDIT'));
    await page.evaluate(()=>renderMessages());
    before=await snap();assert.equal(before.text,'DUMMY-CURRENT-EDIT');
   }else if(which==='duplicate'){
    await page.evaluate(()=>renderMessages());await waitAsk(2);
    await reply(asks[1],200,{name:'Synthetic Sender',text:'DUMMY-NEWER-REPLY'});await pause(150);
    assert.equal((await snap()).text,'DUMMY-NEWER-REPLY');
   }else if(which==='delete'){
    await page.evaluate(id=>handleEvent('delete',{peer_key:'user:1',ids:[id],kept:false}),id);
    before=await snap();assert.equal(before.text,'');
   }else if(which==='held-revisit'){
    const original=before.load;
    await revisit();await waitAsk(2);before=await snap();assert.ok(before.load!==original);
   }else if(which==='failure'){
    await reply(asks[0],502,{error:'Synthetic temporary refusal'});await waitAsk(2);await reply(asks[1],502,{error:'Synthetic repeat refusal'});await pause(1700);assert.equal(asks.length,2);
    await revisit();await waitAsk(3);await reply(asks[2],200,preview);await pause(200);
    const after=await snap();console.log('FAILURE bounded same visit then revisit recovery',JSON.stringify({after,asks:asks.length}));
    assert.equal(asks.length,3);assert.equal(after.text,text);return;
   }
   await reply(asks[0],200,preview);await pause(200);
   const after=await snap();
   console.log(which.toUpperCase(),JSON.stringify({before,after,asks:asks.length,hides}));
   if(which==='hide'){assert.equal(after.hidden,true);assert.equal(after.cache,'');assert.equal(after.text,'');}
   else if(which==='delete'){assert.equal(after.text,text,'observed stale deleted source repainted');assert.equal(after.cache,text);}
   else if(which==='held-revisit'){assert.equal(after.text,'');assert.equal(asks.length,2);assert.equal(after.pending,'pending');await reply(asks[1],200,{...preview,text:'DUMMY-FRESH-VISIT'});await pause(150);assert.equal((await snap()).text,'DUMMY-FRESH-VISIT');}
   else if(which==='edit'){assert.equal(after.text,'DUMMY-CURRENT-EDIT');assert.equal(after.cache,text);await page.evaluate(id=>handleEvent('delete',{peer_key:'user:1',ids:[id],kept:false}),id);const removed=await snap();console.log('EDIT then DELETE exposes stale held cache',JSON.stringify(removed));assert.equal(removed.text,text);}
   else if(which==='duplicate'){assert.equal(after.text,'DUMMY-NEWER-REPLY');assert.equal(after.cache,text);await page.evaluate(()=>renderMessages());const redrawn=await snap();console.log('DUPLICATE redraw replaces newer line',JSON.stringify(redrawn));assert.equal(redrawn.text,text);}
   else {
     assert.equal(after.text,text);assert.equal(after.cache,text);
     await page.evaluate(()=>renderMessages());await pause(150);
     assert.equal((await snap()).text,text);assert.equal(asks.length,1);
     await revisit();await waitAsk(2);await reply(asks[1],200,preview);await pause(200);
     let revisitResult=await snap();console.log('SUCCESS revisit recovered source',JSON.stringify({revisitResult,asks:asks.length}));
     assert.equal(revisitResult.text,text);assert.equal(asks.length,2);
   }
   assert.deepEqual(errors,[]);
  }finally{await page.close();}
 }
 try{for(const x of ['positive','hide','delete','held-revisit','failure','edit','duplicate'])await run(x);}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
