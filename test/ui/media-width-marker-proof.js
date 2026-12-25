const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');
(async () => {
 const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
 try {
  for (const [width, lang] of [[320,'en'],[320,'ar'],[390,'en'],[390,'ar']]) {
   const ctx = await browser.createBrowserContext();
   const page = await ctx.newPage();
   await page.setViewport({width,height:780});
   await page.evaluateOnNewDocument(l=>localStorage.setItem('uno-lang',l),lang);
   await page.goto(process.argv[2],{waitUntil:'networkidle2'});
   await page.waitForSelector('.msg[data-id="411"]');
   const result=await page.evaluate(()=>{
    const peer='user:1',ts=1700000000;
    const m=(id,kind,info,text='',reply=0)=>({msg_id:id,peer_key:peer,sender_key:peer,ts:ts+id,text,media_kind:kind,media_json:JSON.stringify(info),reply_to:reply,entities:'',noforwards:'allowed',out:false});
    state.messages=[
      m(20001,'voice',{duration:22,size:12345}),
      m(20002,'audio',{duration:100,size:23456,name:'A long sample audio check title.flac'}),
      m(20003,'poll',{poll:{question:'Which remarkably long synthetic test question should we use?',answers:[{option:'AQ==',text:'First choice'},{option:'Ag==',text:'Second choice'}]}}),
      m(20004,'',{},'Reply to test item',20001),
      m(20005,'geo',{location:{lat:22}}),
      m(20006,'contact',{}),
      m(20007,'poll',{}),
      m(20008,'unsupported',{}),
      m(20009,'',{}),
      m(20010,'contact',{contact:{name:'Dummy contact',phone:'+10000000000'}}),
      m(20011,'geo',{location:{lat:0,long:0}}),
      m(20012,'file',{missing:true}),
      m(20013,'','unused','Ordinary plain message'),
    ];
    state.pinBottom=true;
    renderMessages(0);
    const rows=[...document.querySelectorAll('#messages .msg')];
    const read=(r)=>{const b=r.querySelector('.bubble'),s=getComputedStyle(r),c=getComputedStyle(b);return {rowMax:s.maxInlineSize,bubbleMin:c.minInlineSize,bubbleWidth:c.inlineSize, rowWidth:Math.round(r.getBoundingClientRect().width*10)/10, bubbleRect:Math.round(b.getBoundingClientRect().width*10)/10}};
    return rows.map(r=>{
      const b=r.querySelector('.bubble');
      const wide=!!b.querySelector(':scope > :is(.audio-surface,.quote,.poll-card)');
      const card=!!b.querySelector(':scope > :is(.missing-media,.service-card)');
      const markers={row:r.classList.contains('has-wide'),bubble:b.classList.contains('has-wide'),card:b.classList.contains('has-card')};
      const before=read(r);
      r.classList.toggle('has-wide',wide);
      b.classList.toggle('has-wide',wide);
      b.classList.toggle('has-card',card);
      const corrected=read(r);
      return {id:Number(r.dataset.id),wide,card,markers,before,corrected};
    });
   });
   console.log(JSON.stringify({width,lang,result}));
   assert.equal(result.length,13);
   for(const id of [20001,20002,20003]) {
    const r=result.find(x=>x.id===id);
    assert.equal(r.wide,true);assert.equal(r.markers.row,false);
    assert.equal(r.before.rowMax,'92%');assert.equal(r.corrected.rowMax,'100%');
   }
   for(const id of [20003,20004]) {
    const r=result.find(x=>x.id===id);assert.equal(r.wide,true);assert.equal(r.markers.bubble,false);assert.equal(r.corrected.bubbleMin,'0px');
   }
   for(const id of [20005,20006,20007,20008,20009]) {
    const r=result.find(x=>x.id===id);assert.equal(r.card,true);assert.equal(r.markers.card,false);
   }
   for(const id of [20010,20011,20013]) {
    const r=result.find(x=>x.id===id);assert.equal(r.card,false);assert.equal(r.markers.card,false);
   }
   const explicit=result.find(x=>x.id===20012);assert.equal(explicit.card,true);assert.equal(explicit.markers.card,true);
   await ctx.close();
  }
 } finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
