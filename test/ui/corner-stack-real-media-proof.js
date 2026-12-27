const assert=require('node:assert/strict');
const puppeteer=require('puppeteer-core');
const base=(process.argv[2]||'http://127.0.0.1:8907/#peer=user:1');
const cases=[[1100,720,1],[768,480,1.25],[390,460,1.25]];
const card='.msg[data-id="412"] .play.video';
const delay=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-gpu']});
 let fails=[],checks=0;
 try{
 for(const [width,height,dpr] of cases)for(const lang of ['en','ar']){
  const tag=lang+' '+width+'x'+height+' DPR'+dpr;
  const ctx=await browser.createBrowserContext(),page=await ctx.newPage(),errors=[],plays=[];
  function check(name,ok,detail){checks++;console.log(ok?'ok':'FAIL',tag,name,JSON.stringify(detail??''));if(!ok)fails.push(tag+' '+name);}
  try{
   await page.setViewport({width,height,deviceScaleFactor:dpr});
   await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
   await page.evaluateOnNewDocument(lang=>localStorage.setItem('uno-lang',lang),lang);
   page.on('pageerror',e=>errors.push(e.message));
   page.on('request',r=>{if(new URL(r.url()).pathname==='/api/play')plays.push(r.url())});
   await page.goto(base,{waitUntil:'networkidle2'});
   await page.waitForSelector(card,{visible:true});
   check('actual locale',await page.$eval('html',(e,l)=>e.lang===l&&e.dir===(l==='ar'?'rtl':'ltr'),lang));
   const home=await page.$eval('#corner-stack',e=>e.parentElement.id||e.parentElement.tagName);
   const clear=()=>page.evaluate(()=>document.querySelectorAll('#toasts .toast').forEach(e=>e.remove()));
   const hit=()=>page.evaluate(()=>{
    const ids=['player-close','player-big','player-toggle','player-back','player-forward','player-mute','player-seek','player-speed','player-fullscreen','player-download'];
    return Object.fromEntries(ids.map(id=>{
      const el=document.getElementById(id),r=el.getBoundingClientRect(),st=getComputedStyle(el);
      if(r.width<=0||r.height<=0||el.hidden||st.display==='none'||st.visibility==='hidden')return [id,'hidden'];
      const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
      return [id,hit===el||el.contains(hit)?'self':hit?.id||hit?.className||'none'];
    }));
   });
   const playerRect=()=>page.$eval('#player-stage',e=>{const r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height]});
   async function notice(text,expectedHost){
     await clear();
     const r=await page.evaluate(text=>{
      toast(text);
      const el=document.querySelector('#toasts .toast'),r=el.getBoundingClientRect();
      return {x:Math.round(r.x),y:Math.round(r.y),width:Math.round(r.width),height:Math.round(r.height)};
     },text);
     await delay(80);
     const host=await page.$eval('#corner-stack',e=>e.parentElement.id||e.parentElement.tagName);
     check('notice expected host '+expectedHost,host===expectedHost,{host,rect:r});
     check('notice viewport fit',r.x>=0&&r.y>=0&&r.x+r.width<=width+1&&r.y+r.height<=height+1,r);
     const visible=await page.screenshot({clip:r,captureBeyondViewport:false});
     await page.$eval('#toasts .toast',e=>e.style.visibility='hidden');
     await delay(60);
     const hidden=await page.screenshot({clip:r,captureBeyondViewport:false});
     await page.$eval('#toasts .toast',e=>e.style.visibility='');
     await delay(60);
     const visible2=await page.screenshot({clip:r,captureBeyondViewport:false});
     await page.$eval('#toasts .toast',e=>e.style.visibility='hidden');
     await delay(60);
     const hidden2=await page.screenshot({clip:r,captureBeyondViewport:false});
     await page.$eval('#toasts .toast',e=>e.style.visibility='');
     check('stable pixel control '+expectedHost,Buffer.from(hidden).equals(Buffer.from(hidden2))&&Buffer.from(visible).equals(Buffer.from(visible2)));
     check('notice painted '+expectedHost,!Buffer.from(visible).equals(Buffer.from(hidden)),{host,rect:r});
   }
   async function openPlayer(){
    await page.click(card);
    await page.waitForFunction(()=>document.querySelector('#player').open&&document.querySelector('#player-video').readyState>=2);
    await page.evaluate(()=>{const v=document.querySelector('#player-video');v.pause();v.muted=false;v.currentTime=.2;});
    await page.waitForFunction(()=>!document.querySelector('#player-video').seeking);
    await delay(150);
   }
   await openPlayer();
   await page.focus('#player-mute');
   await delay(250);
   const beforeHit=await hit(),beforeRect=await playerRect(),beforePlay=plays.length;
   await notice(lang==='ar'?'اكتمل التنزيل التجريبي':'Synthetic download complete','player');
   check('toast does not change player geometry',JSON.stringify(await playerRect())===JSON.stringify(beforeRect),{beforeRect,after:await playerRect()});
   check('toast does not take any existing player control hit',JSON.stringify(await hit())===JSON.stringify(beforeHit),{beforeHit,after:await hit()});
   check('notice preserves focus',await page.evaluate(()=>document.activeElement.id)==='player-mute');
   await page.keyboard.press('Space');
   check('trusted mute works without playback',await page.$eval('#player-video',v=>v.paused&&v.muted));
   check('no extra play request',plays.length===beforePlay);
   await page.focus('#player-close');
   await page.keyboard.press('Enter');
   await page.waitForFunction(()=>!document.querySelector('#player').open);
   await delay(100);
   check('close restores opener focus',await page.$eval(card,e=>document.activeElement===e));
   check('close clears video source',await page.$eval('#player-video',e=>!e.getAttribute('src')));
   await notice(lang==='ar'?'إشعار بعد إغلاق المشغل':'Synthetic notice after close',home);
   await clear();
   await openPlayer();
   await page.keyboard.press('Escape');
   await page.waitForFunction(()=>!document.querySelector('#player').open);
   check('Escape closes actual player and restores focus',await page.$eval(card,e=>document.activeElement===e));
   await clear();
   // Open an actual photo from the stock local fixture, not a bare dialog.
   const photo='.msg[data-id="411"] [data-view-image]';
   await page.waitForSelector('.msg[data-id="411"] .inline-preview');
   await page.$eval('.msg[data-id="411"] .inline-preview',el=>{state.pinBottom=false;el.scrollIntoView({block:'center'});});
   await page.waitForSelector(photo,{visible:true,timeout:8000});
   await page.click(photo);
   await page.waitForFunction(()=>document.querySelector('#viewer').open&&!document.querySelector('#viewer-img').hidden);
   await page.waitForFunction(()=>document.querySelector('#viewer-img').naturalWidth>0);
   await delay(150);
   const focus=await page.evaluate(()=>document.activeElement.id);
   await notice(lang==='ar'?'حُفظت الصورة التجريبية':'Synthetic photo saved','viewer');
   check('photo notice does not steal focus',await page.evaluate(()=>document.activeElement.id)===focus);
   await page.keyboard.press('Escape');
   await page.waitForFunction(()=>!document.querySelector('#viewer').open);
   await delay(80);
   check('photo close returns stack home',await page.$eval('#corner-stack',e=>e.parentElement.id||e.parentElement.tagName)===home);
   check('no uncaught page errors',!errors.length,errors);
  }catch(e){fails.push(tag+' exception '+e.message);console.error('FAIL',tag,e.message);}
  finally{await ctx.close();}
 }
 }finally{await browser.close();}
 console.log('CHECKS',checks,'FAILS',fails.length);
 if(fails.length){console.error(fails.join('\n'));process.exitCode=1;}
})();
