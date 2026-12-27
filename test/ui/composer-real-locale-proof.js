const assert=require('node:assert/strict');
const puppeteer=require('puppeteer-core');
const cases=[
 [960,600,1,'telegram-dark'],
 [768,480,1.25,'telegram-dark'],
 [480,640,1.25,'telegram-light'],
 [390,460,1.25,'telegram-dark'],
];
const labels={
 en:['Attach','Emoji','Photo or video','File','Music','Send without sound','Message effect','Search emoji'],
 ar:['إرفاق','الرموز التعبيرية','صورة أو فيديو','ملف','موسيقى','أرسل دون صوت','تأثير الرسالة','ابحث عن رمز'],
};
(async()=>{
 const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
 let fails=[],checks=0;
 try{
 for(const [w,h,dpr,theme] of cases) for(const lang of ['en','ar']){
  const tag=lang+' '+w+'x'+h+' dpr='+dpr;
  const page=await browser.newPage(),writes=[];
  function check(condition,message,details){checks++;if(!condition){fails.push(tag+' '+message+' '+JSON.stringify(details??''));}}
  try{
   await page.setViewport({width:w,height:h,deviceScaleFactor:dpr});
   page.on('request',r=>{if(r.method()==='POST'&&/\/api\/(send|upload)/.test(new URL(r.url()).pathname))writes.push(r.url())});
   await page.evaluateOnNewDocument((lang,theme)=>{
     localStorage.setItem('uno-lang',lang);
     localStorage.setItem('uno-theme',theme);
     localStorage.setItem('uno-theme-followed-default','1');
     localStorage.setItem('uno-draft:user:1','Proof draft');
   },lang,theme);
   await page.goto(process.argv[2]||'http://127.0.0.1:8902/#peer=user:1',{waitUntil:'networkidle2'});
   await page.waitForSelector('#composer',{visible:true});
   const loc=await page.evaluate(()=>({dir:document.documentElement.dir,lang:document.documentElement.lang,dpr:devicePixelRatio,plus:document.querySelector('#btn-plus').getAttribute('aria-label'),emoji:document.querySelector('#btn-emoji').getAttribute('aria-label')}));
   check(loc.dir===(lang==='ar'?'rtl':'ltr')&&loc.lang===lang&&loc.plus===labels[lang][0]&&loc.emoji===labels[lang][1]&&loc.dpr===dpr,'actual boot locale',loc);
   const snapshot=sel=>page.$eval(sel,e=>{
    const r=e.getBoundingClientRect(),s=getComputedStyle(e);
    return {radius:s.borderRadius,padding:s.padding,rect:[r.left,r.top,r.right,r.bottom],width:r.width,height:r.height,scrollW:e.scrollWidth,clientW:e.clientWidth,within:e.contains(document.activeElement),label:e.getAttribute('aria-label')};
   });
   function checkPop(x,name){
     const [l,t,r,b]=x.rect;
     check(x.radius==='12px','VISUAL '+name+' radius',x);
     check(l>=-1&&t>=-1&&r<=w+1&&b<=h+1&&x.scrollW<=x.clientW+1,'placement '+name,x);
     check(x.within,'focus in '+name,x);
   }
   const open=async(trigger,pop,key='Enter')=>{
    await page.focus(trigger);await page.keyboard.press(key);
    await page.waitForSelector(pop,{visible:true,timeout:4000});
    check(await page.$eval(trigger,e=>e.getAttribute('aria-expanded'))==='true',trigger+' expanded');
   };
   const close=async(trigger,pop)=>{
    await page.keyboard.press('Escape');
    check(await page.$eval(pop,e=>e.hidden),pop+' Escape closes');
    check(await page.evaluate(()=>document.activeElement.id)===trigger.slice(1),trigger+' Escape focus restore',await page.evaluate(()=>document.activeElement.id));
    check(await page.$eval(trigger,e=>e.getAttribute('aria-expanded'))==='false',trigger+' collapsed');
   };
   await open('#btn-plus','#attach-menu');
   const attach=await snapshot('#attach-menu');checkPop(attach,'attach');
   check(attach.padding==='5px','VISUAL attach padding',attach);
   const rows=await page.$$eval('#attach-menu button',xs=>xs.map(e=>{
    const s=getComputedStyle(e),r=e.getBoundingClientRect(),g=e.querySelector('svg'),l=e.querySelector('span');
    const gr=g.getBoundingClientRect(),lr=l.getBoundingClientRect();
    return {id:e.id,label:l.textContent.trim(),radius:s.borderRadius,font:s.fontSize,height:r.height,glyph:[gr.width,gr.height],labelFits:lr.left>=r.left-.5&&lr.right<=r.right+.5&&lr.top>=r.top-.5&&lr.bottom<=r.bottom+.5&&l.scrollWidth<=l.clientWidth+1,glyphSide:gr.left<lr.left?'left':'right'};
   }));
   check(rows.map(x=>x.label).join('|')===labels[lang].slice(2,6).join('|'),'localized actual row labels',rows);
   for(const r of rows){check(r.radius==='7px'&&r.font==='13px'&&r.height>=35&&r.glyph.every(x=>x===17),'VISUAL row values',r);check(r.labelFits&&r.glyphSide===(lang==='ar'?'right':'left'),'row label bounds and glyph order',r)}
   check(await page.evaluate(()=>document.activeElement.id)==='btn-attach','first row focused');
   await page.keyboard.press('End');
   check(await page.evaluate(()=>document.activeElement.id)==='btn-silent','End silent row');
   await page.keyboard.press('Enter');
   check(await page.$eval('#btn-silent',e=>e.getAttribute('aria-checked'))==='true','toggle silent on');
   await page.keyboard.press('Enter');
   check(await page.$eval('#btn-silent',e=>e.getAttribute('aria-checked'))==='false','toggle silent off');
   await close('#btn-plus','#attach-menu');
   await open('#btn-emoji','#emoji-pop','Space');
   let emoji=await snapshot('#emoji-pop');checkPop(emoji,'emoji');
   check(await page.$eval('#emoji-search',e=>e.placeholder)===labels[lang][7],'localized emoji search');
   await close('#btn-emoji','#emoji-pop');
   const effectShown=await page.$eval('#btn-effect',e=>getComputedStyle(e).display!=='none');
   check(effectShown===(w>=420),'effect availability unchanged',effectShown);
   let effect=null;
   if(effectShown){
     await open('#btn-effect','#effect-pop');
     effect=await snapshot('#effect-pop');checkPop(effect,'effect');
     check(await page.$eval('#effect-pop-title',e=>e.textContent.trim())===labels[lang][6],'localized effect title');
     await close('#btn-effect','#effect-pop');
   }
   check(writes.length===0,'no send/upload request',writes);
   check(await page.$eval('#composer',e=>e.value)==='Proof draft','draft unchanged');
   console.log('MATRIX',tag,JSON.stringify({loc,attach,rows,emoji,effect}));
  }catch(e){fails.push(tag+' exception '+e.message);}
  finally{await page.close()}
 }
 }finally{await browser.close()}
 console.log('CHECKS',checks,'FAILS',fails.length);
 fails.forEach(x=>console.error('FAIL',x));
 if(fails.length)process.exitCode=1;
})();
