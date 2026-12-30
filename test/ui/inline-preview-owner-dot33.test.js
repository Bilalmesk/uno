// Real Chromium app + repository's synthetic photo placeholder HTTP stub.
// The observer delivery is deliberately controlled to hold admitted photo work.
'use strict';
const assert=require('node:assert/strict'),puppeteer=require('puppeteer-core');
const url=process.argv[2]||'http://127.0.0.1:8912/#peer=user:1';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox'],defaultViewport:{width:1100,height:760}});
 const failures=[];
 const check=(name,ok,detail)=>{console.log((ok?'PASS ':'FAIL ')+name+' '+JSON.stringify(detail));if(!ok)failures.push(name);};
 async function run(lang,scenario){
  const page=await browser.newPage();const errors=[];
  page.on('pageerror',e=>errors.push(String(e)));
  try{
   await page.evaluateOnNewDocument(lang=>{
    localStorage.setItem('uno-lang',lang);
    const map=new WeakMap(),Original=window.IntersectionObserver;
    window.fixtureInlineObservers=map;window.fixturePhotoRequests=[];
    window.IntersectionObserver=class extends Original{
     constructor(cb,opts){super(cb,opts);this.fixtureCallback=cb;}
     observe(target){if(target.matches('.inline-preview')){map.set(target,this);return;}super.observe(target);}
     unobserve(target){super.unobserve(target);}
    };
    const fetchOriginal=window.fetch.bind(window);
    window.fetch=(input,options)=>{
     const u=new URL(typeof input==='string'?input:input.url,location.origin);
     if(u.pathname==='/api/media-b64')window.fixturePhotoRequests.push({path:u.pathname+u.search,account:typeof signedInAccount==='function'?signedInAccount():'',scope:typeof chatMenuScope==='function'?chatMenuScope():''});
     return fetchOriginal(input,options);
    };
   },lang);
   await page.goto(url,{waitUntil:'networkidle2'});
   await page.waitForFunction(()=>{const c=document.querySelector('#messages .msg[data-id="512"] .inline-preview');return !!c&&window.fixtureInlineObservers.has(c)&&signedInAccount();});
   if(scenario==='held-pointer'){
    const xy=await page.evaluate(()=>{const card=document.querySelector('#messages .msg[data-id="512"] .inline-preview');
      card.scrollIntoView({block:'center'});const b=card.getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2};});
    await page.evaluate(()=>{window.fixturePress=null;document.addEventListener('pointerdown',e=>{window.fixturePress={trusted:e.isTrusted,inHistory:document.getElementById('messages').contains(e.target)}},{capture:true,once:true});});
    await sleep(180);
    await page.mouse.move(xy.x,xy.y);await page.mouse.down();
    assert.deepEqual(await page.evaluate(()=>window.fixturePress),{trusted:true,inHistory:true},'real pointerdown in history');
   }
   const admitted=await page.evaluate(scenario=>{
    const card=document.querySelector('#messages .msg[data-id="512"] .inline-preview');
    window.oldFixtureCard=card;
    const observer=window.fixtureInlineObservers.get(card);
    const old=signedInAccount(),scope=chatMenuScope(),priorStatus={...state.status,self:{...state.status.self}};
    card.scrollIntoView({block:'center'});
    if(scenario==='late-ready-account-change'){
     handleEvent('state',{...state.status,state:'ready',self:{...state.status.self,id:5012346678,first_name:'Dummy new owner'}});
    }
    if(scenario==='null-admission')handleEvent('state',{state:'need_phone',configured:true});
    noteMessagesScroll();
    observer.fixtureCallback([{target:card,isIntersecting:true}],observer);
    const queued=inlinePreviewQueue.has(card),queueOwner=inlinePreviewQueue.get(card);
    const before=window.fixturePhotoRequests.length;
    if(scenario==='ready-account-change'){
     handleEvent('state',{...state.status,state:'ready',self:{...state.status.self,id:5012346678,first_name:'Dummy new owner'}});
    }else if(scenario==='null-admission'){
     handleEvent('state',{...priorStatus,state:'ready',self:{...priorStatus.self,id:5012346678,first_name:'Dummy new owner'}});
    }else if(scenario==='retire-to-phone'){
     handleEvent('state',{state:'need_phone',configured:true});
    }
    return {old,scope,queued,queueOwner,before,owner:signedInAccount(),afterConnected:card.isConnected,cardState:card.dataset.state};
   },scenario);
   if(scenario!=='late-ready-account-change')assert.equal(admitted.queued,true,'actual production observer queued this card');
   if(['late-ready-account-change','null-admission'].includes(scenario))assert.equal(admitted.afterConnected,true,'delayed observation must exercise retained old card');
   if(scenario==='null-admission')assert.equal(admitted.queueOwner,null,'admission was made with unknown owner');
   assert.equal(admitted.before,0,'no photo fetch before retirement/quiet');
   await sleep(850);
   const r=await page.evaluate(()=>{
     const card=window.oldFixtureCard,media=card.querySelector('img[data-media]');
     return {owner:signedInAccount(),scope:chatMenuScope(),connected:card.isConnected,state:card.dataset.state,
       painted:!!media?.getAttribute('src')&&!media.hidden,requests:window.fixturePhotoRequests,queueSize:inlinePreviewQueue.size};
   });
   r.errors=errors;r.admitted=admitted;
   const req=r.requests.filter(x=>new URL(x.path,locationPlaceholder).searchParams.get('id')==='512');
   if(scenario==='stationary'){
    check(lang+' same owner positive',req.length===1&&req[0].account===admitted.old&&r.connected&&r.state==='ready'&&r.painted&&!errors.length,r);
   }else if(scenario==='held-pointer'){
    check(lang+' trusted held pointer must not start or paint',req.length===0&&!r.painted&&!errors.length,r);
    await page.mouse.up();
    await sleep(850);
    const after=await page.evaluate(()=>({state:window.oldFixtureCard.dataset.state,requests:window.fixturePhotoRequests}));
    const thumbs=after.requests.filter(x=>{const u=new URL(x.path,locationPlaceholder);return u.searchParams.get('id')==='512'&&u.searchParams.get('thumb')==='1';});
    check(lang+' release admits exactly one thumbnail',thumbs.length===1&&after.state==='ready',after);
   }else{
    check(lang+' '+scenario+' retired photo must not start or paint',req.length===0&&!r.painted&&!errors.length,r);
   }
  }finally{await page.close();}
 }
 const locationPlaceholder='http://127.0.0.1/';
 try{for(const lang of ['en','ar'])for(const scenario of ['stationary','retire-to-phone','ready-account-change','late-ready-account-change','held-pointer','null-admission'])await run(lang,scenario);}finally{await browser.close();}
 if(failures.length){console.error('Retirement failures:',failures.join(', '));process.exitCode=1;}
})().catch(e=>{console.error(e);process.exitCode=1;});
