const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');
const url = process.argv[2] || 'http://127.0.0.1:8908/#peer=user:1';
const dummy = {channels:[{peer_key:'channel:999',title:'DUMMY-OLD-ACCOUNT',username:'dummy',indexed_posts:2,indexed_variants:3,known_bytes:2048,unknown_size_variants:0,scan_completed:true,scanned_at:1798460000}]};
(async()=>{
 const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
 const failures=[];
 const check=(label,ok,detail)=>{console.log((ok?'PASS ':'FAIL ')+label+' '+JSON.stringify(detail));if(!ok)failures.push(label);};
 async function run(lang, scenario){
   const page=await browser.newPage();
   try{
     await page.setViewport({width:lang==='ar'?420:1120,height:760});
     await page.evaluateOnNewDocument(lang=>{
       localStorage.setItem('uno-lang',lang);
       const f=window.fetch.bind(window); window.heldVault=[];window.vaultReads=[];
       window.fetch=(input,opts)=>{
         const u=new URL(typeof input==='string'?input:input.url,location.origin);
         if(u.pathname==='/api/vault/channels')return new Promise(resolve=>window.heldVault.push(data=>resolve(Response.json(data))));
         if(u.pathname==='/api/vault')window.vaultReads.push(u.searchParams.get('peer'));
         return f(input,opts);
       };
     },lang);
     await page.goto(url,{waitUntil:'networkidle2'});
     await page.waitForSelector('.msg');
     await page.click('#btn-vault');
     await page.waitForSelector('#vault-channels-open',{visible:true});
     await page.click('#vault-channels-open');
     await page.waitForFunction(()=>window.heldVault.length===1);
     const owner=await page.evaluate(()=>signedInAccount());
     assert.ok(owner,'fixture must be logged in');
     const release=()=>page.evaluate(d=>window.heldVault[0](d),dummy);
     if(scenario!=='same-id held'){
       await release();
       await page.waitForSelector('.vault-channel',{visible:true});
       assert.equal(await page.$eval('.vault-channel-title',x=>x.textContent),'DUMMY-OLD-ACCOUNT');
     }
     if(scenario==='account event'){
       await page.evaluate(()=>handleEvent('state',{...state.status,self:{...state.status.self,id:Number(state.status.self.id)+1000}}));
     }else if(scenario==='same-id held'){
       await page.evaluate(()=>{
         const ready=state.status;
         handleEvent('state',{state:'phone',configured:true});
         handleEvent('state',ready);
       });
       await release();
       await new Promise(r=>setTimeout(r,500));
     }else if(scenario==='parent close'){
       await page.evaluate(()=>closeVault());
     }else if(scenario==='boot failure'){
       await page.evaluate(()=>bootFailed(new Error('DUMMY-CORE-EXIT')));
     }
     const receipt=await page.evaluate(()=>{
       const node=document.querySelector('#vault-channels');
       const row=node.querySelector('.vault-channel');
       return {owner:signedInAccount(),open:vaultChannelsState.open,hidden:node.hidden,parentHidden:document.querySelector('#vault').hidden,rows:node.querySelectorAll('.vault-channel').length,containsDummy:node.textContent.includes('DUMMY-OLD-ACCOUNT'),visible:!!row&&row.getClientRects().length>0&&getComputedStyle(row).visibility!=='hidden',pending:!!vaultChannelsState.pending,data:!!vaultChannelsState.data};
     });
     check(lang+' '+scenario,receipt.hidden&&!receipt.open&&!receipt.containsDummy&&!receipt.pending&&!receipt.data,receipt);
   }finally{await page.close();}
 }
 try{for(const lang of ['en','ar'])for(const scenario of ['account event','parent close','same-id held','boot failure'])await run(lang,scenario);}
 finally{await browser.close();}
 if(failures.length){console.error('Retirement failures:',failures.join(', '));process.exit(1);}
})().catch(e=>{console.error(e);process.exit(1);});
