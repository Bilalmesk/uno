const assert=require('node:assert/strict');
const puppeteer=require('puppeteer-core');

// Proof-only apply-ready cases for #776. Use actual user entry points, not
// direct helper calls: first pending Send in an empty ordinary conversation,
// real native Start on an eligible bot, and Load older messages on an
// empty visible page with a positive authoritative cursor.
(async()=>{
  const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',
    headless:'new',defaultViewport:{width:1120,height:820},args:['--no-sandbox','--disable-gpu']});
  const page=await browser.newPage();
  page.setDefaultTimeout(12000);
  const errors=[],failures=[],posts=[],olderRequests=[];
  page.on('pageerror',e=>errors.push(e.message));
  const check=(name,ok,detail)=>{
    console.log((ok?'ok ':'FAIL ')+name+' '+JSON.stringify(detail||''));
    if(!ok) failures.push(name);
  };
  const peers=Object.fromEntries([
    ['user:12','Empty contact',false],
    ['user:7','Fresh bot',true],
    ['user:13','Older empty page',false],
  ].map(([key,title,bot])=>[key,{key,title,kind:'user',bot}]));
  const dialogs=Object.values(peers).map(peer=>({peer,dialog:{peer_key:peer.key,unread:0,read_inbox:0,top_message:0}}));
  const attempt='a'.repeat(32);
  let sendResolve,olderResolve,startResolve;
  const sendHeld=new Promise(resolve=>sendResolve=resolve);
  const olderHeld=new Promise(resolve=>olderResolve=resolve);
  const startHeld=new Promise(resolve=>startResolve=resolve);
  const message=(peer,id,text,out=false)=>({peer_key:peer,msg_id:id,text,out,ts:1700000000,sender_key:out?'user:90':peer});
  await page.setRequestInterception(true);
  page.on('request',req=>{
    const url=new URL(req.url()),peer=url.searchParams.get('peer');
    const answer=(body,status=200)=>req.respond({status,contentType:'application/json',body:JSON.stringify(body)});
    if(url.pathname==='/api/state') return answer({state:'ready',self:{id:90,first_name:'Synthetic owner'},configured:true});
    if(url.pathname==='/api/dialogs') return answer({dialogs});
    if(url.pathname==='/api/messages') {
      if(peer==='user:13'&&url.searchParams.has('before')) {
        olderRequests.push({peer,before:url.searchParams.get('before'),limit:url.searchParams.get('limit')});
        olderResolve(()=>answer({messages:[message(peer,40,'OLDER FIXTURE ROW')],peers:{[peer]:peers[peer]},next_before:0,
          read_inbox:0,read_inbox_known:true}));
        return;
      }
      return answer({messages:[],peers:peers[peer]?{[peer]:peers[peer]}:{},next_before:peer==='user:13'?50:0,
        read_inbox:0,read_inbox_known:true});
    }
    if(url.pathname==='/api/bot/intro') return answer({intro:{description:'Synthetic bot',attempt}});
    if(url.pathname==='/api/bot/start') {
      const body=JSON.parse(req.postData());posts.push(['start',body]);
      startResolve(()=>answer({message:message(body.peer,500,'/start',true)}));return;
    }
    if(url.pathname==='/api/send') {
      const body=JSON.parse(req.postData());posts.push(['send',body]);
      sendResolve(()=>answer({message:message(body.peer,501,body.text,true)}));return;
    }
    // No fixture POST leaves this local browser. Read endpoints not involved
    // in these transitions receive the local stub's ordinary response.
    if(req.method()==='POST') return answer({});
    return req.continue();
  });
  const inspect=()=>page.evaluate(()=>{
    const list=document.querySelector('#messages'),r=[...list.querySelectorAll('.msg')];
    return {
      peer:state.active,chatEmpty:state.chatEmpty,memFrom:state.memFrom,memTo:state.memTo,count:state.messages.length,
      cursor:state.historyBefore,hasMore:state.hasMore,loading:state.loadingOlder,markEmpty:list.classList.contains('hit-empty-state'),
      markBot:list.hasAttribute('data-bot-intro'),placeholder:!!list.querySelector(':scope > .hit-empty'),
      intro:!!list.querySelector('#bot-intro'),older:!document.querySelector('#history-older')?.hidden,
      composer:getComputedStyle(document.querySelector('#composer').closest('.composer')).display!=='none',
      rows:r.map(e=>({id:e.dataset.id,text:e.querySelector('.body')?.textContent||e.textContent})),
      writes:window.__markerWrites?{...window.__markerWrites}:null,
      pending:state.messages.map(m=>({id:m.msg_id,pending:!!m.pending,text:m.text})),
    };
  });
  const cleanWrites=()=>page.evaluate(()=>{
    window.__markerWrites={append:0,prepend:0,render:0};
  });
  try {
    await page.goto(process.argv[2]||'http://127.0.0.1:8901/',{waitUntil:'domcontentloaded'});
    await page.waitForSelector('#chatlist [data-peer="user:12"]');
    // Wrap existing functions only to count calls; all production guards and
    // DOM writes continue through the original implementation unchanged.
    await page.evaluate(()=>{
      window.__markerWrites={append:0,prepend:0,render:0};
      const append=appendDOM,prepend=prependWindow,render=renderMessages;
      appendDOM=(...args)=>{window.__markerWrites.append++; return append(...args);};
      prependWindow=(...args)=>{window.__markerWrites.prepend++; return prepend(...args);};
      renderMessages=(...args)=>{window.__markerWrites.render++; return render(...args);};
    });
    const open=key=>page.click('#chatlist [data-peer="'+key+'"]');

    await open('user:12');
    await page.waitForFunction(()=>state.active==='user:12'&&state.chatEmpty==='empty'&&
      !!document.querySelector('#messages > .hit-empty-empty'));
    const beforeSend=await inspect();
    check('ordinary empty presence before first send',beforeSend.markEmpty&&beforeSend.placeholder&&
      !beforeSend.markBot&&beforeSend.composer&&!beforeSend.rows.length&&!beforeSend.count&&beforeSend.memTo===0,beforeSend);
    await page.focus('#composer');await page.keyboard.type('FIRST PENDING FIXTURE');
    await cleanWrites();
    await page.keyboard.press('Enter');
    const releaseSend=await sendHeld;
    const pending=await inspect();
    check('direct pending Send uses actual append, removes placeholder and clears marker',
      pending.peer==='user:12'&&!pending.placeholder&&!pending.markEmpty&&pending.composer&&
      pending.rows.length===1&&pending.pending.length===1&&pending.pending[0].id<0&&pending.pending[0].pending&&
      pending.pending[0].text==='FIRST PENDING FIXTURE'&&pending.writes.append===1&&pending.writes.render===0&&
      posts.length===1&&posts[0][0]==='send'&&posts[0][1].peer==='user:12'&&posts[0][1].text==='FIRST PENDING FIXTURE',pending);
    await releaseSend();
    await page.waitForSelector('#messages .msg[data-id="501"]');

    // A visible Start card hides the composer. Do not fabricate a direct
    // send through hidden controls: native Start is the reachable bot path.
    await open('user:7');
    await page.waitForSelector('#bot-start',{visible:true});
    const beforeBot=await inspect();
    check('eligible bot intro presence hides composer before native Start',
      beforeBot.markBot&&beforeBot.intro&&!beforeBot.markEmpty&&!beforeBot.composer&&!beforeBot.rows.length,beforeBot);
    await page.click('#bot-start');
    const releaseStart=await startHeld;
    await releaseStart();
    await page.waitForSelector('#messages .msg[data-id="500"]');
    const afterBot=await inspect();
    check('native Start response remains positive: intro marker cleared and composer returns',
      !afterBot.markBot&&!afterBot.intro&&!afterBot.markEmpty&&afterBot.composer&&afterBot.rows.length===1&&
      posts.length===2&&posts[1][0]==='start'&&posts[1][1].peer==='user:7'&&posts[1][1].attempt===attempt,afterBot);

    await open('user:13');
    await page.waitForFunction(()=>state.active==='user:13'&&state.chatEmpty==='empty'&&state.historyBefore===50&&
      state.hasMore&&!document.querySelector('#history-older').hidden&&!!document.querySelector('#messages > .hit-empty'));
    const beforeOlder=await inspect();
    check('empty visible older page presence with positive authoritative cursor',
      beforeOlder.markEmpty&&beforeOlder.placeholder&&!beforeOlder.rows.length&&beforeOlder.count===0&&
      beforeOlder.cursor===50&&beforeOlder.hasMore&&beforeOlder.older,beforeOlder);
    await cleanWrites();
    await page.click('#history-older');
    const releaseOlder=await olderHeld;
    const waiting=await inspect();
    check('Load older issues exact held request while empty marker remains',
      waiting.loading&&waiting.markEmpty&&waiting.placeholder&&
      JSON.stringify(olderRequests)===JSON.stringify([{peer:'user:13',before:'50',limit:'50'}]),waiting);
    await releaseOlder();
    await page.waitForFunction(()=>!state.loadingOlder&&!!document.querySelector('#messages .msg[data-id="40"]'));
    const afterOlder=await inspect();
    check('real Load older uses prepend, removes placeholder and clears marker',
      afterOlder.peer==='user:13'&&!afterOlder.placeholder&&!afterOlder.markEmpty&&!afterOlder.markBot&&
      afterOlder.rows.length===1&&afterOlder.rows[0].id==='40'&&afterOlder.rows[0].text.includes('OLDER FIXTURE ROW')&&
      afterOlder.cursor===0&&!afterOlder.hasMore&&!afterOlder.older&&afterOlder.writes.prepend===1&&
      afterOlder.writes.render===0,afterOlder);
    check('no page errors',!errors.length,errors);
  } finally {await browser.close();}
  assert.deepEqual(failures,[],'message-list marker transitions');
})().catch(e=>{console.error(e.message);process.exitCode=1;});
