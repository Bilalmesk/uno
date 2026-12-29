// Independent synthetic UI confirmation lifecycle: only stub-local dummy peers.
// All destructive endpoint responses intercepted in browser; no Telegram action.
'use strict';
const assert=require('node:assert/strict'),puppeteer=require('puppeteer-core');
const url=(process.argv[2]||'http://127.0.0.1:8914/').split('#')[0];
(async()=>{
 const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
 const failures=[];
 const check=(name,ok,d)=>{console.log((ok?'PASS ':'FAIL ')+name+' '+JSON.stringify(d));if(!ok)failures.push(name);};
 const peer='user:6',dummy='DUMMY-OLD-TITLE';
 async function run(lang,scenario){
  const context=await browser.createBrowserContext(),page=await context.newPage();
  const actions=[],errors=[];
  page.on('pageerror',e=>errors.push(String(e)));
  try{
   await page.setViewport({width:lang==='ar'?350:1080,height:700});
   await page.evaluateOnNewDocument(lang=>localStorage.setItem('uno-lang',lang),lang);
   await page.setRequestInterception(true);
   page.on('request',req=>{
    const path=new URL(req.url()).pathname;
    const respond=(body)=>req.respond({status:200,contentType:'application/json',body:JSON.stringify(body)});
    if(path==='/api/dialogs')return respond({dialogs:[{peer:{key:peer,kind:'user',title:dummy},dialog:{peer_key:peer,order_ts:100,unread:0}}]});
    if(path==='/api/dialog/action'||path==='/api/delete'){
     actions.push({path,body:JSON.parse(req.postData()||'{}')});
     return respond({ok:true});
    }
    return req.continue();
   });
   await page.goto(url,{waitUntil:'networkidle2'});
   const row='#chatlist .row[data-peer="user:6"]',menu='#chat-row-menu',item=menu+' [data-chat-action="delete"]';
   await page.waitForSelector(row,{visible:true});
   await page.focus(row);
   await page.keyboard.down('Shift');await page.keyboard.press('F10');await page.keyboard.up('Shift');
   await page.waitForSelector(item,{visible:true});await page.focus(item);await page.keyboard.press('Enter');
   await page.waitForSelector('#action-confirm[open]');
   assert.equal(await page.evaluate(()=>document.activeElement.id),'action-confirm-cancel');
   assert.match(await page.$eval('#action-confirm-description',e=>e.textContent),/DUMMY-OLD-TITLE/);
   assert.equal(actions.length,0,'no request before approval');
   if(scenario==='positive'){
    await page.click('#action-confirm-approve');
    await page.waitForFunction(()=>!confirmingAction);
    await new Promise(r=>setTimeout(r,180));
    check(lang+' trusted current approval exactly one dummy action',actions.length===1&&actions[0].path==='/api/dialog/action'&&actions[0].body.peer===peer&&actions[0].body.action==='delete'&&!errors.length,{actions,errors});
   }else if(scenario==='cancel'){
    await page.keyboard.press('Escape');await page.waitForFunction(()=>!confirmingAction);
    check(lang+' Escape zero actions',actions.length===0&&!errors.length,{actions,errors});
   }else if(scenario==='approved-owner-ABA'){
    // The normal click handler closes the dialog; the close event is queued.
    // The owner then changes and returns in the same event turn.
    await page.$eval('#action-confirm-approve',button=>button.addEventListener('click',()=>{
     const old=state.status;
     handleEvent('state',{...old,self:{...old.self,id:5012346678}});
     handleEvent('state',old);
    },{once:true}));
    await page.click('#action-confirm-approve');
    await page.waitForFunction(()=>!confirmingAction);
    await new Promise(r=>setTimeout(r,180));
    check(lang+' approved A-B-A before close event is canceled',actions.length===0&&!errors.length,{actions,errors});
   }else{
    const receipt=await page.evaluate(scenario=>{
     const old=state.status,dialog=document.querySelector('#action-confirm');
     if(scenario==='owner')handleEvent('state',{...old,self:{...old.self,id:5012346678}});
     if(scenario==='boot')bootFailed(new Error('DUMMY-core-stop'));
     if(scenario==='phone')handleEvent('state',{state:'need_phone',configured:true});
     if(scenario==='busy')setAccountSwitchBusy(true);
     const r={open:dialog.open,text:document.querySelector('#action-confirm-description').textContent,owner:signedInAccount(),hiddenApp:document.querySelector('#app').hidden};
     document.querySelector('#action-confirm-approve').click();
     return r;
    },scenario);
    if(receipt.open)await page.keyboard.press('Escape');
    await page.waitForFunction(()=>!confirmingAction);
    check(lang+' '+scenario+' synchronous retirement and zero actions',!receipt.open&&receipt.text===''&&actions.length===0&&!errors.length,{...receipt,actions,errors});
   }
  }finally{await context.close();}
 }
 try{for(const lang of ['en','ar'])for(const c of ['positive','cancel','owner','boot','phone','busy','approved-owner-ABA'])await run(lang,c);}
 finally{await browser.close();}
 if(failures.length){console.error('Confirmation retirement failures:',failures.join(', '));process.exitCode=1;}
})().catch(e=>{console.error(e);process.exitCode=1;});
