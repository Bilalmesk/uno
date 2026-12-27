const assert=require('assert/strict'),puppeteer=require('puppeteer-core'),fs=require('fs'),os=require('os'),path=require('path');
const base=process.argv[2]||'http://127.0.0.1:8971/';
const forum='channel:901',ordinary='user:1',now=Math.floor(Date.now()/1000);
const settle=()=>new Promise(r=>setTimeout(r,400));
const peers={[forum]:{key:forum,kind:'channel',id:901,title:'DUMMY Forum',forum:true,group:true,broadcast_post:true},[ordinary]:{key:ordinary,kind:'user',id:1,title:'DUMMY Ordinary'}};
const msg=(peer,id,text,extra={})=>({peer_key:peer,msg_id:id,sender_key:peer,ts:now+id,text,media_kind:'',media_json:'',out:false,...extra});
async function run(browser,mode){
 const context=await browser.createBrowserContext(),page=await context.newPage(),requests=[],errors=[];
 let phase='boot',unread=0;page.on('pageerror',e=>errors.push(e.message));
 await page.setViewport({width:1200,height:800});
 await page.setRequestInterception(true);
 page.on('request',r=>{
  const u=new URL(r.url()),p=u.pathname,key=u.searchParams.get('peer'),topic=u.searchParams.get('topic');
  if(u.origin!==new URL(base).origin)return r.abort();
  if(p==='/api/messages'||p==='/api/topics'||['/api/read','/api/read-partial','/api/send','/api/upload','/api/react'].includes(p))requests.push({phase,path:p,query:Object.fromEntries(u.searchParams),method:r.method(),body:p==='/api/upload'?'dummy-filename-only':r.postData()||''});
  const reply=(data,status=200)=>r.respond({status,contentType:'application/json',body:JSON.stringify(data)});
  if(p==='/api/dialogs')return reply({dialogs:[{peer:peers[forum],dialog:{peer_key:forum,folder:0,order_ts:now,top_message:475,read_inbox:470,unread},last:msg(forum,475,'DUMMY newest')},{peer:peers[ordinary],dialog:{peer_key:ordinary,folder:0,order_ts:now-1,top_message:300,read_inbox:300,unread:0},last:msg(ordinary,300,'DUMMY ordinary')}]});
  if(p==='/api/topics')return reply({topics:[{id:1,title:'General',top:474},{id:7,title:'DUMMY topic seven',top:475,unread:0}],total:2,complete:true});
  if(p==='/api/messages'){
    if(key===forum){
      const rows=[msg(forum,471,'DUMMY topic first',{reply_to_top:7,forum_topic:1}),msg(forum,475,'DUMMY topic newest',{reply_to_top:7,forum_topic:1,reactions:JSON.stringify([{emoji:'👍',count:1,chosen:false}])})];
      if(topic==='7'&&mode==='read-only')rows.push(msg(forum,-10,'DUMMY synthetic failed row',{reply_to_top:7,forum_topic:1,out:true,failed:true}));
      return reply({messages:rows,peers,read_inbox:470,read_inbox_known:true,read_outbox:0,history_before:0});
    }
    return reply({messages:[msg(ordinary,300,'DUMMY ordinary',{reactions:JSON.stringify([{emoji:'👍',count:1,chosen:false}])})],peers,read_inbox:300,read_inbox_known:true,read_outbox:0,history_before:0});
  }
  if(p==='/api/read'||p==='/api/read-partial')return reply({});
  if(p==='/api/send'||p==='/api/upload'||p==='/api/react')return reply({error:'DUMMY refused by fixture'},403);
  if(p==='/api/ghost')return reply({}); // no ghost preference requested
  return r.continue();
 });
 try{
  await page.goto(base,{waitUntil:'networkidle2'});
  await page.waitForSelector('#chatlist [data-peer="'+forum+'"]',{visible:true});
  await page.click('#chatlist [data-peer="'+forum+'"]');
  await page.waitForSelector('#messages .msg');
  await page.waitForFunction(()=>state.topicList?.list?.some(x=>x.id===7));
  await settle();
  if(mode==='unread'){
    unread=5;
    await page.evaluate(()=>handleEvent('dialog_meta',{peer_key:'channel:901',unread:5,read_inbox:470,top_message:475}));
    assert.equal(await page.evaluate(()=>state.dialogs.find(d=>d.peer.key==='channel:901').dialog.unread),5);
  }
  phase='topic-click';
  await page.click('#topic-bar-open');
  await page.click('#topic-menu [data-topic-id="7"]');
  await page.waitForFunction(()=>state.topic===7&&state.pendingHistory===null);
  await page.waitForSelector('#messages .msg');
  await settle();
  const snap=()=>page.evaluate(()=>({topic:state.topic,selected:state.topicsByPeer.get('channel:901')||0,searchTarget:state.searchTarget,composerDisabled:document.querySelector('#composer').disabled,sendDisabled:document.querySelector('#btn-send').disabled,plusDisabled:document.querySelector('#btn-plus').disabled,bar:document.querySelector('#topic-bar-name').textContent,rows:[...document.querySelectorAll('#messages .msg')].map(e=>e.dataset.id)}));
  const topicState=await snap(), topicRequests=requests.filter(x=>x.phase==='topic-click');
  console.log('TOPIC',mode,JSON.stringify({topicState,topicRequests}));
  assert.equal(topicState.topic,7,'trusted selection opened specified topic');
  assert.equal(topicState.searchTarget,0,'topic must open newest');
  assert.ok(topicRequests.some(x=>x.path==='/api/messages'&&x.query.topic==='7'&&!x.query.around&&!x.query.refill),'newest scoped request');
  assert.ok(!topicRequests.some(x=>x.path==='/api/read'||x.path==='/api/read-partial'||x.query.around||x.query.refill),'no peer-wide landing or read');
  if(mode==='retire'){
    const self=await page.evaluate(()=>structuredClone(state.status));
    phase='retire';
    await page.evaluate(()=>handleEvent('state',{state:'need_phone'}));
    await page.waitForFunction(()=>state.status.state==='need_phone');
    await page.evaluate(self=>handleEvent('state',self),self);
    await page.waitForSelector('#chatlist [data-peer="'+forum+'"]',{visible:true});
    await page.waitForFunction(()=>state.status.state==='ready'&&state.dialogs.some(d=>d.peer.key==='channel:901'));
    phase='reopen';
    await page.click('#chatlist [data-peer="'+forum+'"]');
    await page.waitForSelector('#messages .msg');
    await settle();
    const after=await snap(), reopen=requests.filter(x=>x.phase==='reopen');
    console.log('SESSION_RETIREMENT',JSON.stringify({before:topicState,after,requests:reopen}));
    assert.equal(after.topic,0);assert.equal(after.selected,0);assert.ok(!reopen.some(x=>x.query.topic),'same-ID retirement must discard selection');
  }
  if(mode==='read-only'){
    phase='retry';
    const retry=await page.$('#messages .msg[data-id="-10"] .retry');
    if(retry){await retry.click();await settle();}
    console.log('RETRY',JSON.stringify({rendered:!!retry,requests:requests.filter(x=>x.phase==='retry')}));
    assert.ok(!requests.some(x=>x.phase==='retry'&&x.path==='/api/send'),'trusted Retry blocked');
    assert.equal(topicState.composerDisabled,true);assert.equal(topicState.sendDisabled,true);
    phase='attachment';
    const directory=fs.mkdtempSync(path.join(os.tmpdir(),'uno-topic-dummy-')),file=path.join(directory,'dummy.txt');fs.writeFileSync(file,'DUMMY synthetic file');
    try{
      await page.click('#btn-plus');
      const menu=await page.$eval('#attach-menu',e=>!e.hidden);
      if(menu){
        const [chooser]=await Promise.all([page.waitForFileChooser({timeout:5000}),page.click('#btn-attach-file')]);
        await chooser.accept([file]);
        await page.waitForSelector('#attachment-review[open]',{timeout:5000});
        await page.click('#attachment-send');
        await settle();
      }
      console.log('ATTACHMENT',JSON.stringify({menu,requests:requests.filter(x=>x.phase==='attachment')}));
      if(await page.$('#attachment-review[open]'))await page.keyboard.press('Escape');
    }catch(e){console.log('ATTACHMENT_CONTROL',String(e).slice(0,180))}finally{fs.rmSync(directory,{recursive:true,force:true})}
    assert.equal(topicState.plusDisabled,true);assert.ok(!requests.some(x=>x.phase==='attachment'&&x.path==='/api/upload'));

  }
  phase='ordinary';
  await page.click('#chatlist [data-peer="'+ordinary+'"]');
  await page.waitForFunction(()=>state.active==='user:1'&&!!document.querySelector('#messages .msg'));
  await settle();
  const ordinaryState=await snap();console.log('ORDINARY',mode,JSON.stringify({ordinaryState,requests:requests.filter(x=>x.phase==='ordinary')}));
  assert.equal(ordinaryState.topic,0);assert.equal(ordinaryState.composerDisabled,false);
  assert.equal(ordinaryState.plusDisabled,false,'ordinary Plus restored');
  assert.equal(ordinaryState.sendDisabled,true,'empty ordinary Send remains disabled');
  await page.type('#composer','DUMMY ordinary positive');await page.click('#btn-send');await settle();
  const sent=requests.filter(x=>x.phase==='ordinary'&&x.path==='/api/send');console.log('ORDINARY_SEND',JSON.stringify(sent));
  assert.ok(sent.some(x=>JSON.parse(x.body).peer==='user:1'),'ordinary send positive');
  if(mode==='read-only'){
    phase='ordinary-reaction';
    const pill='#messages .msg[data-id="300"] button.reaction';
    await page.waitForSelector(pill,{visible:true});await page.click(pill);await settle();
    const ordinaryReact=requests.filter(x=>x.phase==='ordinary-reaction'&&x.path==='/api/react');
    console.log('ORDINARY_REACTION',JSON.stringify(ordinaryReact));
    assert.ok(ordinaryReact.some(x=>{const b=JSON.parse(x.body);return b.peer==='user:1'&&b.msg_id===300&&b.emoji==='👍'}),'ordinary exact-message reaction positive');
    await page.click('#messages .msg[data-id="300"] .bubble',{button:'right'});
    await page.waitForSelector('#message-menu [data-message-menu-action="select"]',{visible:true});
    await page.click('#message-menu [data-message-menu-action="select"]');
    await page.waitForSelector('#sel-bar:not([hidden])');
    const ordinaryBulk=await page.$eval('#sel-delete',el=>({hidden:el.hidden,disabled:el.querySelector('summary').getAttribute('aria-disabled'),tabIndex:el.querySelector('summary').tabIndex}));
    console.log('ORDINARY_SELECTION',JSON.stringify(ordinaryBulk));assert.equal(ordinaryBulk.hidden,false);assert.equal(ordinaryBulk.disabled,'false');
    await page.click('#sel-bar [data-sel="cancel"]');
  }
  if(mode==='read-only'){
    phase='return-topic';await page.click('#chatlist [data-peer="'+forum+'"]');
    await page.waitForFunction(()=>state.active==='channel:901'&&state.topic===7&&state.pendingHistory===null);
    await page.waitForSelector('#messages .msg[data-id="475"]');
    phase='reaction';const reaction=await page.$('#messages .msg[data-id="475"] button.reaction');
    if(reaction){await reaction.click();await settle();}
    const reactionRequests=requests.filter(x=>x.phase==='reaction');
    console.log('REACTION_ALTERNATE',JSON.stringify({visible:!!reaction,requests:reactionRequests}));
    assert.ok(!reactionRequests.some(x=>x.path==='/api/react'),'read-only topic reaction must not issue write');
    phase='topic-selection';await page.click('#messages .msg[data-id="475"] .bubble',{button:'right'});
    await page.waitForSelector('#message-menu [data-message-menu-action="select"]',{visible:true});
    await page.click('#message-menu [data-message-menu-action="select"]');
    await page.waitForSelector('#sel-bar:not([hidden])');
    const bulk=await page.$eval('#sel-delete',el=>({hidden:el.hidden,disabled:el.querySelector('summary').getAttribute('aria-disabled'),tabIndex:el.querySelector('summary').tabIndex,buttons:[...el.querySelectorAll('button')].map(b=>b.disabled)}));
    console.log('TOPIC_SELECTION',JSON.stringify(bulk));assert.equal(bulk.hidden,true);assert.equal(bulk.disabled,'true');assert.equal(bulk.tabIndex,-1);assert.ok(bulk.buttons.every(Boolean));
    await page.click('#sel-bar [data-sel="cancel"]');
  }
  console.log('ERRORS',JSON.stringify(errors));assert.deepEqual(errors,[]);
 }finally{await context.close()}
}
(async()=>{const b=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-gpu']});try{for(const mode of ['unread','retire','read-only'])await run(b,mode)}finally{await b.close()}})().catch(e=>{console.error(e);process.exitCode=1});
