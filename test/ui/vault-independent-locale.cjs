const assert=require('node:assert/strict');
const puppeteer=require('puppeteer-core');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const mode=process.argv[2];
(async()=>{
 const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
 try{
 for(const lang of ['en','ar']){
  const page=await browser.newPage();await page.setViewport({width:1200,height:850});
  await page.evaluateOnNewDocument(lang=>localStorage.setItem('uno-lang',lang),lang);
  const posts=[];
  const variants=[{episode:6,msg_id:11,file_id:100,quality:'1080p',size:1000,source:'WEB-DL',hdr:true},{episode:6,msg_id:12,file_id:101,quality:'1080p',size:2000,source:'Blu-ray',hdr:false},{episode:6,msg_id:13,file_id:102,quality:'1080p',size:3000,source:'HDTV',hdr:true}];
  await page.setRequestInterception(true);
  page.on('request',r=>{const u=new URL(r.url()),send=(body)=>r.respond({status:200,contentType:'application/json',body:JSON.stringify(body)});
    if(u.pathname==='/api/vault')return send({scan:{complete:true,watermark_id:100},series:[{key:'fixture',title:'DUMMY English',year:2020,match:{confirmed:true,title:'DUMMY Provider',local_title:'اسم تجريبي',year:2020},seasons:[{season:1,qualities:['1080p'],missing:[3],episodes:variants}]},{key:'unmatched',title:'DUMMY Unmatched',seasons:[{season:1,episodes:[{episode:1,msg_id:20,file_id:200,quality:'720p',size:1000}]}]}]});
    if(u.pathname==='/api/vault/bulk'&&r.method()==='GET')return send({episodes:[...variants.map(v=>({...v,choice:true})),{episode:7,episode_end:9,msg_id:21,choice:true,size:1000},{episode:7,episode_end:9,msg_id:22,choice:true,size:2000},{episode:10,msg_id:14,conflict:true,size:1000},{episode:11,msg_id:15,unavailable:true,size:0}],choices:2,conflicts:1,to_queue:1,bytes:0,missing:[3]});
    if(u.pathname==='/api/vault/download'&&r.method()==='POST'){posts.push(JSON.parse(r.postData()));return send({id:123})}
    return r.continue();
  });
  await page.goto('http://127.0.0.1:8908/#peer=user:1',{waitUntil:'networkidle2'});await page.waitForSelector('.msg');await page.click('#btn-vault');await page.waitForSelector('.vault-series');
  let observed=await page.evaluate(()=>{const root=document.querySelector('.vault-series');return {lang:LANG,dir:document.documentElement.dir,title:root.querySelector('.vault-series-title').textContent,original:root.querySelector('.vault-original bdi')?.textContent||'',match:root.querySelector('.vault-match')?.textContent||'',fallback:document.querySelectorAll('.vault-series-title')[1].textContent,copies:root.querySelector('.vault-ep-copies').textContent,missing:root.querySelector('.vault-missing').textContent,localized3:new Intl.NumberFormat('ar-EG').format(3)}});
  assert.equal(observed.lang,lang);assert.equal(observed.dir,lang==='ar'?'rtl':'ltr');assert.equal(observed.fallback,'DUMMY Unmatched');
  if(mode==='title'){assert.equal(observed.title,lang==='ar'?'اسم تجريبي':'DUMMY English');if(lang==='ar'){assert.equal(observed.original,'DUMMY English');assert.match(observed.match,/^مطابَق:/)}}
  await page.click('.vault-ep-copies');let copy=await page.$eval('.vault-ep-copy',b=>({id:b.dataset.msg,file:b.dataset.file,size:b.dataset.size,label:b.getAttribute('aria-label'),source:b.querySelector('.vault-ep-source').textContent}));assert.equal(copy.id,'12');assert.equal(copy.file,'101');assert.equal(copy.size,'2000');assert.equal(copy.source,'Blu-ray');await page.click('.vault-ep-copy');for(let i=0;i<50&&!posts.length;i++)await sleep(20);assert.equal(posts.length,1);assert.equal(posts[0].msg_id,12);assert.equal(posts[0].file_id,101);assert.equal(posts[0].size,2000);
  await page.click('.vault-bulk');await page.waitForSelector('.vault-bulk-facts');let facts=await page.$eval('.vault-bulk-facts',e=>e.textContent);
  console.log(mode,lang,'OBSERVED real boot',JSON.stringify({observed,copy,posts,facts}));if(mode==='copy'){assert.ok(facts.includes(lang==='ar'?'2 بانتظار اختيارك: E6, E7-9':'2 to choose: E6, E7-9'));const forms=await page.evaluate(()=>[1,2,3,11,100].map(v=>vaultCopyCount(v)));assert.deepEqual(forms,lang==='ar'?['نسخة واحدة','نسختان','3 نسخ','11 نسخة','100 نسخة']:['1 copy','2 copies','3 copies','11 copies','100 copies']);console.log(lang,'COPY GRAMMAR',JSON.stringify(forms));}
  await page.close();
 }
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exit(1)});
