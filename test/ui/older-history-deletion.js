const assert=require('node:assert/strict');
const puppeteer=require('puppeteer-core');
(async()=>{
 const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH || '/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
 try {
  const page=await browser.newPage();
  await page.goto(process.argv[2],{waitUntil:'networkidle2'});
  await page.evaluate(()=>{
   window.readAttempts=[]; window.olderAttempts=0;
   window.olderResolves=[];
   const prev=window.fetch;
   const msg=(id)=>({msg_id:id,peer_key:'user:1',sender_key:'user:1',ts:1765858000+id,text:'Synthetic older marker '+id});
   window.makeOlderReply=(ids,refresh_failed)=>Response.json({messages:ids.map(msg),refresh_failed,peers:{}});
   window.fetch=(url,init)=>{
    const u=new URL(url,location.href);
    if(u.pathname==='/api/messages' && u.searchParams.get('peer')==='user:1'){
     if(u.searchParams.has('before')) {
      window.olderAttempts++;
      return new Promise(resolve=>window.olderResolves.push(resolve));
     }
     return Promise.resolve(window.makeOlderReply(u.searchParams.has('cached')?[]:Array.from({length:50},(_,i)=>1000+i),false));
    }
    if(u.pathname==='/api/read'){
      window.readAttempts.push(JSON.parse(init.body));
      return Promise.resolve(Response.json({ok:true}));
    }
    return prev(url,init);
   };
  });
  await page.click('#chatlist .row[data-peer="user:1"]');
  await page.waitForFunction(()=>window.readAttempts.length===1 && state.active==='user:1' && state.hasMore);
  await page.evaluate(()=>{window.readAttempts.length=0; void loadOlder();});
  await page.waitForFunction(()=>window.olderResolves.length===1);
  await page.evaluate(()=>{
    handleEvent('delete',{peer_key:'user:1',ids:[50]});
    handleEvent('delete',{peer_key:'channel:1',ids:[51]});
    handleEvent('delete',{peer_key:'user:1',ids:[52],kept:true});
    window.olderResolves.shift()(window.makeOlderReply([50,51,52],true));
  });
  await page.waitForFunction(()=>!state.loadingOlder && state.messages.some(m=>m.msg_id===51));
  const report=await page.evaluate(()=>({deleted:state.messages.some(m=>m.msg_id===50)||!!document.querySelector('.msg[data-id="50"]'),
    kept:state.messages.find(m=>m.msg_id===52)?.deleted===true,other:state.messages.some(m=>m.msg_id===51),reads:window.readAttempts}));
  assert.equal(report.deleted,false,'older HTTP page reinserted an exact confirmed deletion delivered while it was pending');
  assert.equal(report.kept,true,'ordinary opt-in marker was not folded into the held page');
  assert.equal(report.other,true);
  assert.deepEqual(report.reads,[]);
  await page.evaluate(()=>void loadOlder());
  await page.waitForFunction(()=>window.olderResolves.length===1);
  await page.evaluate(()=>window.olderResolves.shift()(window.makeOlderReply([],true)));
  await page.waitForFunction(()=>!state.loadingOlder);
  assert.equal(await page.evaluate(()=>state.hasMore),true,'incomplete empty refill incorrectly stopped pagination');
  await page.evaluate(()=>void loadOlder());
  await page.waitForFunction(()=>window.olderResolves.length===1);
  await page.evaluate(()=>window.olderResolves.shift()(window.makeOlderReply([],false)));
  await page.waitForFunction(()=>!state.loadingOlder);
  assert.equal(await page.evaluate(()=>state.hasMore),false,'actual exhausted complete refill did not stop pagination');
  assert.deepEqual(await page.evaluate(()=>window.readAttempts),[]);

  await page.evaluate(()=>{state.hasMore=true; void loadOlder();});
  await page.waitForFunction(()=>window.olderResolves.length===1);
  await page.evaluate(()=>{
    handleEvent('delete',{peer_key:'user:1',ids:Array.from({length:257},(_,i)=>100+i)});
    window.olderResolves.shift()(window.makeOlderReply([100,231],false));
  });
  await page.waitForFunction(()=>!state.loadingOlder);
  assert.equal(await page.evaluate(()=>state.hasMore && !state.messages.some(m=>m.msg_id===100 || m.msg_id===231)),true,
    'overflow should discard the page and permit a later retry');
  await page.evaluate(()=>void loadOlder());
  await page.waitForFunction(()=>window.olderResolves.length===1);
  await page.evaluate(()=>{
    accountView.snapshot={...accountView.snapshot,active:'other-synthetic',scope:'z'.repeat(32)};
    window.olderResolves.shift()(window.makeOlderReply([91],false));
  });
  await page.waitForFunction(()=>!state.loadingOlder);
  assert.equal(await page.evaluate(()=>state.messages.some(m=>m.msg_id===91)),false,'old account accepted a held page');
  assert.deepEqual(await page.evaluate(()=>window.readAttempts),[]);
  console.log('PASS held older response, exact delete, unrelated same ID, opt-in kept marker, incomplete retry, true end, bounded overflow, retired scope and no read request');
 } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
