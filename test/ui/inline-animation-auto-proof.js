const assert=require('node:assert/strict');
const http=require('http'),fs=require('fs'),path=require('path');
const puppeteer=require('puppeteer-core');
const ROOT=path.resolve(__dirname,'../../web/static');
const CLIP=fs.readFileSync(path.join(__dirname,'clip.mp4'));
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const peer=(key,title)=>({key,kind:'user',title,contact:true});
const peers={'user:1':peer('user:1','Idle clip'),'user:2':peer('user:2','Animation rail'),'user:3':peer('user:3','Neutral'),'user:4':peer('user:4','Held old account')};
const ts=1700000000;
const anim=(key,id,kind)=>({peer_key:key,msg_id:id,sender_key:key,ts:ts+id,out:false,text:'',
  media_kind:kind,media_json:JSON.stringify({mime:kind==='sticker'?'video/webm':'video/mp4',size:CLIP.length,w:320,h:180,duration:2})});
const messages={'user:1':[anim('user:1',701,'gif')],
  'user:2':Array.from({length:52},(_,i)=>anim('user:2',1000+i,i%2?'sticker':'gif')),
  'user:3':[{peer_key:'user:3',msg_id:901,sender_key:'user:3',ts,text:'Neutral fixture',out:false}],
  'user:4':[anim('user:4',801,'gif')]};
function server(){
  let account=90,session=0,sse=null,held=null,holdNext=true;
  const requests=[];
  const state=()=>({state:'ready',configured:true,self:{id:account,first_name:'Synthetic account '+account}});
  const json=(res,obj)=>{res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(obj));};
  // Distinguishable valid synthetic MP4 bytes: account 91 adds a harmless
  // 16-byte MP4 free box; held replies capture account 90 bytes at request time.
  const clip=owner=>{
    const extension=Buffer.from([0,0,0,16,102,114,101,101,78,69,87,45,65,67,67,84]);
    const bytes=owner===91?Buffer.concat([CLIP,extension,...(session?[extension]:[])]):CLIP;
    return {mime:'video/mp4',size:bytes.length,data:bytes.toString('base64')};
  };
  const app=http.createServer((req,res)=>{
    const u=new URL(req.url,'http://127.0.0.1'),p=u.pathname,key=u.searchParams.get('peer');
    if(p==='/api/state')return json(res,state());
    if(p==='/api/dialogs')return json(res,{dialogs:Object.values(peers).map(peer=>{
      const last=messages[peer.key].at(-1);
      return {peer,last,dialog:{peer_key:peer.key,unread:0,top_message:last.msg_id,read_inbox:last.msg_id,order_ts:last.ts}};
    })});
    if(p==='/api/messages')return json(res,{messages:messages[key]||[],peers,read_inbox:messages[key]?.at(-1)?.msg_id||0,next_before:0});
    if(p==='/api/media-b64'){
      const id=Number(u.searchParams.get('id'));
      requests.push({account,key,id,auto:u.searchParams.get('auto')});
      const reply=clip(account);
      if(key==='user:4'&&holdNext&&!held){holdNext=false;held=()=>json(res,reply);return;}
      return json(res,reply);
    }
    if(p==='/api/events'){res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive'});res.write(': open\n\n');sse=res;return;}
    if(p==='/api/about')return json(res,{name:'Uno',version:'dev',commit:'dev',author:'fixture'});
    if(req.method==='POST') {req.resume();return json(res,{});}
    const file=path.join(ROOT,p==='/'?'index.html':p.replace(/^\//,''));
    if(!file.startsWith(ROOT)||!fs.existsSync(file)||fs.statSync(file).isDirectory()){res.writeHead(404);return res.end();}
    res.writeHead(200,{'Content-Type':file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.html')?'text/html':'application/octet-stream'});
    fs.createReadStream(file).pipe(res);
  });
  const emit=payload=>sse.write('event: state\ndata: '+JSON.stringify(payload)+'\n\n');
  return {app,requests,hasHeld:()=>!!held,release:()=>{held();held=null;},switchAccount:()=>{account=91;holdNext=true;emit(state());},freshSession:()=>{session++;emit({state:'need_phone',configured:true});emit(state());}};
}
// A second fixture uses the production bridge/profile-switch entry points.
// Both profiles deliberately return the same Telegram account ID and peer ID;
// the second profile's MP4 carries different harmless synthetic bytes.
async function profileSwitch(browser,url,check){
  const page=await browser.newPage();
  const extra='b'.repeat(32), firstScope='a'.repeat(32);
  const next=Buffer.concat([CLIP,Buffer.from([0,0,0,16,102,114,101,101,78,69,87,45,65,67,67,84])]);
  await page.evaluateOnNewDocument((extra,firstScope,oldBytes,newBytes)=>{
    const active=()=>sessionStorage.animationProfile||'primary';
    const scope=()=>active()==='primary'?firstScope:extra;
    const peer={key:'user:1',kind:'user',title:'Profile fixture',contact:true};
    const create=URL.createObjectURL.bind(URL),revoke=URL.revokeObjectURL.bind(URL);
    window.profileBlobs={sizes:{},revoked:[]};
    URL.createObjectURL=blob=>{const u=create(blob);if(blob.type.startsWith('video/'))window.profileBlobs.sizes[u]=blob.size;return u;};
    URL.revokeObjectURL=u=>{if(Object.hasOwn(window.profileBlobs.sizes,u)){window.profileBlobs.revoked.push(u);sessionStorage.revokedAnimationURL=u;}return revoke(u);};
    window.ipc={postMessage(raw){
      const req=JSON.parse(raw),{id,path,account_scope:view}=req;
      const answer=(status,body)=>queueMicrotask(()=>window.__unoReply(id,status,body,view));
      if(path==='/api/accounts/bootstrap')return answer(200,{active:active(),scope:scope(),profiles:[{id:'primary',label:'First'},{id:extra,label:'Second'}]});
      if(view!==scope())return answer(409,{error:'stale profile'});
      if(path==='/api/accounts/select'){
        if(!sessionStorage.failedAnimationSwitch){sessionStorage.failedAnimationSwitch='1';return answer(409,{error:'Synthetic switch refused'});}
        sessionStorage.animationProfile=req.body.id;return answer(200,{reload:true});
      }
      if(path==='/api/state')return answer(200,{state:'ready',configured:true,self:{id:90,first_name:'Synthetic profile'}});
      if(path==='/api/dialogs')return answer(200,{dialogs:[{peer,dialog:{peer_key:peer.key,unread:0,top_message:701,read_inbox:701}}]});
      if(path.startsWith('/api/messages'))return answer(200,{messages:[{peer_key:peer.key,msg_id:701,ts:1700000000,sender_key:peer.key,text:'',media_kind:'gif',media_json:JSON.stringify({mime:'video/mp4',size:123,w:320,h:180,duration:2})}],peers:{[peer.key]:peer},next_before:0,read_inbox:701});
      if(path.startsWith('/api/media-b64')){
        const url=new URL(path,location.href);
        if(url.searchParams.get('auto')!=='1')return answer(409,{error:'Synthetic policy requires automatic classification'});
        return answer(200,{mime:'video/mp4',data:active()==='primary'?oldBytes:newBytes});
      }
      if(path.startsWith('/api/avatar'))return answer(404,{error:'no fixture photo'});
      return answer(200,{});
    }};
  },extra,firstScope,CLIP.toString('base64'),next.toString('base64'));
  const open=async()=>{
    await page.waitForSelector('#chatlist [data-peer="user:1"]');
    await page.click('#chatlist [data-peer="user:1"]');
    await page.waitForFunction(()=>document.querySelector('#messages .inline-anim')?.dataset.state==='ready');
    return page.$eval('#messages .inline-anim video',v=>({src:v.src,hidden:v.hidden}));
  };
  try{
    await page.goto(url,{waitUntil:'domcontentloaded'});
    const old=await open();
    await page.click('#btn-me');
    await page.click('[data-profile="'+extra+'"]');
    await page.waitForFunction(()=>!accountView.changing&&document.querySelector('#account-switch-status').textContent.includes('Synthetic switch refused'));
    await page.keyboard.press('Escape');
    const preserved=await page.$eval('#messages .inline-anim video',v=>({src:v.src,hidden:v.hidden}));
    check('failed actual profile switch retains old mounted clip and cache',
      preserved.src===old.src&&!preserved.hidden&&await page.evaluate(src=>!window.profileBlobs.revoked.includes(src),old.src),preserved);
    await page.click('#btn-me');
    await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),page.click('[data-profile="'+extra+'"]')]);
    const current=await open();
    const scope=await page.evaluate(()=>({account:signedInAccount(),scope:chatMenuScope(),size:window.profileBlobs.sizes[document.querySelector('#messages .inline-anim video').src],revoked:sessionStorage.revokedAnimationURL}));
    check('successful actual same-ID profile switch retires old URL and loads new scoped bytes',
      scope.account==='90'&&scope.scope===extra&&scope.revoked===old.src&&scope.size===next.length&&current.src!==old.src,scope);
  }finally{await page.close();}
}

(async()=>{
  const fixture=server();
  await new Promise(r=>fixture.app.listen(0,'127.0.0.1',r));
  const port=fixture.app.address().port;
  const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',headless:true,
    args:['--no-sandbox','--disable-gpu','--autoplay-policy=no-user-gesture-required'],defaultViewport:{width:1100,height:720}});
  const page=await browser.newPage();
  page.setDefaultTimeout(15000);
  const errors=[],failures=[];
  page.on('pageerror',e=>errors.push(e.message));
  const check=(name,ok,detail)=>{console.log((ok?'ok ':'FAIL ')+name+' '+JSON.stringify(detail||''));if(!ok)failures.push(name);};
  await page.evaluateOnNewDocument(()=>{
    const create=URL.createObjectURL.bind(URL),revoke=URL.revokeObjectURL.bind(URL);
    window.__animationURLs={created:[],revoked:[],sizes:{}};
    URL.createObjectURL=blob=>{const url=create(blob);if(blob.type.startsWith('video/')){window.__animationURLs.created.push(url);window.__animationURLs.sizes[url]=blob.size;}return url;};
    URL.revokeObjectURL=url=>{if(window.__animationURLs.created.includes(url))window.__animationURLs.revoked.push(url);return revoke(url);};
  });
  const open=async key=>{
    await page.click('#chatlist [data-peer="'+key+'"]');
    await page.waitForFunction(key=>state.active===key&&state.messages.some(m=>m.peer_key===key),{},key);
  };
  const card=id=>'#messages .msg[data-id="'+id+'"] .inline-anim';
  const show=async id=>{
    await page.waitForSelector(card(id));
    await page.$eval(card(id),el=>el.scrollIntoView({block:'center'}));
    await page.waitForFunction(sel=>document.querySelector(sel)?.dataset.state==='ready',{},card(id));
    return page.$eval(card(id)+' video',v=>({src:v.src,path:v.dataset.media,paused:v.paused,ready:v.readyState}));
  };
  const registry=()=>page.evaluate(()=>({
    created:window.__animationURLs.created.length,revoked:window.__animationURLs.revoked.length,
    live:window.__animationURLs.created.filter(u=>!window.__animationURLs.revoked.includes(u)).length,
    cache:mediaCache.size,keys:[...mediaCache.keys()]
  }));
  const isCached=async path=>page.evaluate(path=>[...mediaCache.keys()].some(k=>k===path||k.endsWith('\n'+path)),path);
  // The product CSP allows blob: for media, not for fetch(). Test the real
  // URL registry through a separate media element, which can load metadata
  // only if its URL is still registered. It never plays or joins the chat.
  const live=async url=>page.evaluate(url=>new Promise(resolve=>{
    const v=document.createElement('video');v.preload='metadata';v.muted=true;
    let done=false;const finish=ok=>{if(done)return;done=true;clearTimeout(timer);v.removeAttribute('src');v.load();resolve(ok);};
    v.addEventListener('loadedmetadata',()=>finish(true),{once:true});
    v.addEventListener('error',()=>finish(false),{once:true});
    const timer=setTimeout(()=>finish(false),3000);v.src=url;v.load();
  }),url);
  try{
    await page.goto('http://127.0.0.1:'+port+'/',{waitUntil:'domcontentloaded'});
    await page.waitForSelector('#chatlist [data-peer="user:1"]');
    await open('user:1');const idle=await show(701);
    await page.waitForFunction(sel=>document.querySelector(sel+' video').readyState>=2,{},card(701));
    await open('user:3');
    const requestCount=fixture.requests.filter(r=>r.key==='user:1'&&r.id===701).length;
    await open('user:1');const reuse=await show(701);
    check('cache hit reuses real clip URL without fetching',idle.src===reuse.src&&fixture.requests.filter(r=>r.key==='user:1'&&r.id===701).length===requestCount&&await live(idle.src),{idle,reuse,requestCount});
    await open('user:2');
    // Select the first actual animation cache entry from the initial visible
    // viewport, then retain this exact attached player during later eviction.
    await page.waitForFunction(()=>[...document.querySelectorAll('.inline-anim')].some(c=>c.dataset.state==='ready'));
    const activeID=await page.evaluate(()=>{
      const key=[...mediaCache.keys()].find(k=>k.includes('peer=user%3A2'));
      return Number(new URL(key.slice(key.lastIndexOf('/api/')),'http://fixture').searchParams.get('id'));
    });
    const active=await show(activeID);
    await page.waitForFunction(sel=>document.querySelector(sel+' video').readyState>=2,{},card(activeID));
    await page.evaluate(sel=>{
      const original=document.querySelector(sel),v=original.querySelector('video');
      window.__retainedAnimation=v;v.play().catch(()=>{});
      // Create a second mounted consumer of the exact URL, through the
      // ordinary viewport observer. This synthetic duplicate is not a
      // production history operation; it exercises ownership independently.
      const clone=original.cloneNode(true);clone.dataset.state='';
      const video=clone.querySelector('video');video.removeAttribute('src');video.hidden=true;
      original.after(clone);window.__secondAnimation=clone;inlinePreviewObserver.observe(clone);
      clone.scrollIntoView({block:'center'});
    },card(activeID));
    await page.waitForFunction(()=>window.__secondAnimation.dataset.state==='ready');
    const second=await page.evaluate(()=>window.__secondAnimation.querySelector('video').src);
    check('second mounted owner shares exact same cached URL',second===active.src,{second,active:active.src});
    // Real viewport scrolls; the ordinary observer loads each clip, no direct
    // mediaSrc or helper invocation. Pause other clips to avoid decoder churn.
    for(let id=1000;id<=1051;id++){
      await show(id);
      await page.evaluate(()=>document.querySelectorAll('#messages .inline-anim video').forEach(v=>{
        if(v!==window.__retainedAnimation)v.pause();
      }));
    }
    const filled=await registry();
    const idleEvicted=!await isCached(idle.path),activeEvicted=!await isCached(active.path);
    check('actual 48-entry cache evicts idle and still-connected clips',filled.cache<=48&&idleEvicted&&activeEvicted&&filled.created>=53,
      {cache:filled.cache,created:filled.created,idleEvicted,activeEvicted,activeID});
    check('evicted idle clip URL is revoked and no longer fetchable',idleEvicted&&!await live(idle.src),{...filled,keys:undefined,idleURL:idle.src});
    await show(activeID);
    const attached=await page.evaluate(sel=>{
      const v=document.querySelector(sel+' video');
      return {same:v===window.__retainedAnimation,connected:v.isConnected,paused:v.paused,ready:v.readyState,src:v.src,
        visible:v.getBoundingClientRect().bottom>0&&v.getBoundingClientRect().top<innerHeight};
    },card(activeID));
    check('evicted active clip remains attached, visible and playable',activeEvicted&&attached.same&&attached.connected&&attached.visible&&
      !attached.paused&&attached.ready>=2&&await live(active.src),attached);
    await page.evaluate(()=>window.__secondAnimation.remove());await sleep(100);
    check('removing one owner does not revoke evicted active URL',await live(active.src),await registry().then(x=>({...x,keys:undefined})));
    await open('user:3');await sleep(100);
    check('last attached owner removal releases evicted active URL',!await live(active.src),await registry().then(x=>({...x,keys:undefined})));

    // Revisit the evicted idle clip and prove a new real request. Then retain
    // a cached old-account clip and a held completion for a different chat.
    const beforeRevisit=fixture.requests.filter(r=>r.key==='user:1'&&r.id===701).length;
    await open('user:1');const oldAccount=await show(701);
    check('evicted idle clip refetches on revisit',oldAccount.src!==idle.src&&fixture.requests.filter(r=>r.key==='user:1'&&r.id===701).length===beforeRevisit+1&&await live(oldAccount.src),oldAccount);
    await open('user:4');
    for(let i=0;i<100&&!fixture.hasHeld();i++)await sleep(50);
    if(!fixture.hasHeld())throw Error('held synthetic animation request did not start');
    await open('user:3');
    const beforeRetire=await registry();
    const oldScope=await page.evaluate(()=>({account:signedInAccount(),scope:chatMenuScope()}));
    fixture.switchAccount();
    await page.waitForFunction(()=>signedInAccount()==='91');
    const newScope=await page.evaluate(()=>({account:signedInAccount(),scope:chatMenuScope()}));
    check('real state event changes product account and scope',
      oldScope.account==='90'&&newScope.account==='91'&&oldScope.scope!==newScope.scope,{oldScope,newScope});
    await sleep(100);
    check('account retirement revokes old cached animation URL',!await live(oldAccount.src),await registry().then(x=>({...x,keys:undefined})));
    const beforeLate=await registry();
    fixture.release();await page.waitForFunction(()=>mediaRequests===0);
    const afterLate=await registry();
    check('late old-account completion registers no surviving blob',afterLate.live===beforeLate.live&&
      !afterLate.keys.some(k=>k.includes('peer=user%3A4')), {before:beforeLate.live,after:afterLate.live,created:afterLate.created});
    const otherStart=fixture.requests.length;
    await open('user:1');const newAccount=await show(701);
    const sizes=await page.evaluate(({oldURL,newURL})=>({old:window.__animationURLs.sizes[oldURL],
      next:window.__animationURLs.sizes[newURL]}),{oldURL:oldAccount.src,newURL:newAccount.src});
    check('same peer and id in new account refetches, never reuses old URL',
      newAccount.src!==oldAccount.src&&fixture.requests.slice(otherStart).some(r=>r.account===91&&r.key==='user:1'&&r.id===701)&&
      sizes.old===CLIP.length&&sizes.next===CLIP.length+16,
      {same:newAccount.src===oldAccount.src,requests:fixture.requests.slice(otherStart),sizes,expected:[CLIP.length,CLIP.length+16]});
    // Same-ID session retirement: an old pending response still carries
    // the prior distinct bytes even when the next login has the same ID.
    await open('user:4');
    for(let i=0;i<100&&!fixture.hasHeld();i++)await sleep(50);
    if(!fixture.hasHeld())throw Error('held same-ID session request did not start');
    const oldSessionURL=newAccount.src;
    fixture.freshSession();
    await page.waitForFunction(()=>signedInAccount()==='91'&&!document.querySelector('#app').hidden);
    await page.waitForSelector('#chatlist [data-peer="user:1"]');
    const beforeFresh=await registry();
    fixture.release();await page.waitForFunction(()=>mediaRequests===0);
    const afterFresh=await registry();
    check('same-ID session retires bytes and discards late completion',
      !await live(oldSessionURL)&&beforeFresh.live===afterFresh.live&&beforeFresh.created===afterFresh.created,{beforeFresh,afterFresh});
    await open('user:1');const fresh=await show(701);
    const freshSize=await page.evaluate(src=>window.__animationURLs.sizes[src],fresh.src);
    check('same-ID next session gets fresh distinct bytes',fresh.src!==oldSessionURL&&freshSize===CLIP.length+32,{freshSize});
    check('all actual automatic animation requests retain auto=1 including account/session refetches',fixture.requests.length>0&&fixture.requests.every(r=>r.auto==='1'),{requests:fixture.requests.length,classified:fixture.requests.filter(r=>r.auto==='1').length});
    check('no uncaught page errors',!errors.length,errors);
    await profileSwitch(browser,'http://127.0.0.1:'+port+'/',check);
  }finally{await browser.close();fixture.app.close();}
  assert.deepEqual(failures,[],'inline animation URL ownership');
})().catch(e=>{console.error(e.message);process.exitCode=1;});
