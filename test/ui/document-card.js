const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

const docs = [
  {id:41, name:'build_'+'portableReleaseCandidate'.repeat(8)+'.apk',size:9437184,caption:'Build note: test devices only.'},
  {id:42, name:'تقرير_المراجعة_الشهرية_'.repeat(3)+'2026-Summary.pdf',size:960,caption:'ملاحظات الملف — نسخة الاختبار.'},
  {id:43, name:'',size:12500,caption:'Document received without an advertised name.'},
  {id:44, name:'نسخة مراجعة',size:9437184,caption:'نسخة الملف بدون امتداد.'},
];

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless:true,args:['--no-sandbox'],
  });
  try {
    for (const [width,lang] of [[1000,'ar'],[300,'en'],[320,'ar'],[1000,'en']]) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror',e=>errors.push(String(e)));
      await page.setViewport({width,height:820});
      await page.evaluateOnNewDocument((lang,docs)=>{
        localStorage.setItem('uno-lang',lang);
        const scope='a'.repeat(32), peer={key:'user:1',kind:'user',title:'File fixture'};
        window.documentActions=[];
        window.ipc={postMessage(raw) {
          const req=JSON.parse(raw), url=new URL(req.path,location.href);
          const answer=body=>queueMicrotask(()=>window.__unoReply(req.id,200,body,req.account_scope));
          if(url.pathname==='/api/accounts/bootstrap')return answer({active:'primary',scope,profiles:[{id:'primary',label:'Primary fixture'}]});
          if(url.pathname==='/api/state')return answer({state:'ready',self:{id:90},configured:true});
          if(url.pathname==='/api/dialogs')return answer({dialogs:[{peer,dialog:{peer_key:peer.key}}]});
          if(url.pathname==='/api/messages')return answer({messages:docs.map((d,i)=>({
            peer_key:peer.key,sender_key:peer.key,msg_id:d.id,ts:1700000000+i*3600,
            out:d.id===42,text:d.caption,edit_ts:0,entities:'',noforwards:'allowed',media_kind:'file',media_json:JSON.stringify({
              kind:'file',doc_id:d.id + 1000,name:d.name,size:d.size,mime:'application/octet-stream',
            }),
          })),read_inbox:70});
          if(url.pathname==='/api/downloads' && req.method==='GET')return answer({downloads:[]});
          if(url.pathname==='/api/document' || url.pathname.startsWith('/api/media') || url.pathname.startsWith('/api/download') || url.pathname==='/api/play') {
            window.documentActions.push(req.path);
          }
          return answer({});
        }};
      },lang,docs);
      await page.goto(process.argv[2],{waitUntil:'domcontentloaded'});
      await page.waitForSelector('#chatlist [data-peer="user:1"]');
      await page.evaluate(()=>openPeer('user:1'));
      await page.waitForSelector('.msg[data-id="44"]');
      if (lang === 'ar') {
        const position = await page.$eval('.msg[data-id="44"] .file-sub',el=>{
          const left = text => {
            const nodes = document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
            for(let node=nodes.nextNode();node;node=nodes.nextNode()){
              const start=node.textContent.indexOf(text);
              if(start<0)continue;
              const range=document.createRange();
              range.setStart(node,start);
              range.setEnd(node,start+text.length);
              return range.getBoundingClientRect().left;
            }
            return null;
          };
          return { number:left('9.0'), unit:left('MB') };
        });
        assert.ok(position.number!==null && position.unit!==null && position.number<position.unit,
          `Arabic size must be visually ordered as 9.0 MB at ${width}px`);
      }
      for(const doc of docs){
        const row=`.msg[data-id="${doc.id}"]`;
        const files=await page.$eval(row,m=>{
          const pane=m.closest('#messages'), bubble=m.querySelector('.bubble'), file=m.querySelector('.file');
          const b=bubble.getBoundingClientRect(), r=m.getBoundingClientRect(), container=pane.getBoundingClientRect();
          return {
            bubbleInsidePane:b.left>=container.left-1&&b.right<=container.right+1,
            bubbleInsideRow:b.left>=r.left-1&&b.right<=r.right+1,
            fileInsideBubble:file.scrollWidth<=file.clientWidth+1,
            caption:m.querySelector('.body').textContent,
            name:m.querySelector('.file-name').textContent,
            sizeDir:m.querySelector('.file-sub bdi:last-child')?.dir,
            facts:m.querySelector('.file-sub').textContent.trim(),
            // The facts line starts where the name starts: under the right edge
            // of an Arabic name in an RTL card, under the left edge of a Latin
            // one. A line given its own left-to-right direction would start at
            // the other side of the card, which is the misalignment this keeps.
            factOffset:(()=>{
              const sub=m.querySelector('.file-sub'), nameEl=m.querySelector('.file-name');
              const box=nameEl.getBoundingClientRect();
              const subRange=document.createRange(); subRange.selectNodeContents(sub);
              const facts=subRange.getBoundingClientRect();
              const rtl=getComputedStyle(m.querySelector('.file')).direction==='rtl';
              return Math.round(rtl?box.right-facts.right:facts.left-box.left);
            })(),
            passive:!file.querySelector('a,button,img,video,audio,[tabindex]'),
            timestamp:m.querySelectorAll('.meta').length,
          };
        });
        assert.ok(files.bubbleInsidePane,`${lang} at ${width}px: document ${doc.id} extends outside the reading pane`);
        assert.ok(files.bubbleInsideRow,`${lang} at ${width}px: document ${doc.id} breaks the reading gutters`);
        assert.ok(files.fileInsideBubble,`${lang} at ${width}px: document ${doc.id} overflows its card`);
        assert.equal(files.caption,doc.caption);
        assert.equal(files.name,doc.name||(lang==='ar'?'ملف':'File'));
        assert.equal(files.sizeDir,'ltr','size and its unit remain paired in an RTL conversation');
        assert.ok(Math.abs(files.factOffset)<=1,
          `${lang} at ${width}px: document ${doc.id} facts start ${files.factOffset}px off the name's start edge`);
        assert.match(files.facts,doc.id===41?/APK\s*·\s*9\.0 MB/:doc.id===42?/PDF\s*·\s*960 B/:doc.id===43?/12 KB/:/9\.0 MB/);
        assert.equal(files.passive,true,'no nested interactive controls in the document button');
        assert.equal(files.timestamp,1);
      }
      const more = '.msg[data-id="43"] .msg-more';
      await page.$eval(more,el=>el.scrollIntoView({block:'center'}));
      await page.focus(more);
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      await page.keyboard.press('Enter');
      await page.waitForFunction(()=>document.activeElement.dataset.messageMenuAction==='reply');
      assert.deepEqual(await page.$$eval('#message-menu [role="menuitem"]',
        // The menu carries the chat's pin state for every message, so a chat
        // with nothing pinned offers Pin between react and select.
        // Copy text is offered on a document with a caption, the same as on any
        // other message that carries text and is not protected, and Save sits
        // beside it: saving the words is its own choice, not something a refused
        // copy does by itself. A document card
        // is a message like any other, so it offers a shot of itself beside
        // Forward, and Translate comes after the pin, because that is the order
        // the menu builds. Details are offered on every message, and hiding it
        // on this device is offered beside Select, because it is this device's
        // own list and asks Telegram nothing.
        items=>items.map(item=>item.dataset.messageMenuAction)),['reply','react','forward','save_file','shot','copy_text','pin','translate','details','hide','select','delete_me']);
      await page.keyboard.press('Escape');
      assert.equal(await page.$eval(more,item=>item===document.activeElement),true);
      assert.deepEqual(await page.evaluate(()=>window.documentActions),[]);
      assert.deepEqual(errors,[]);
      await context.close();
    }
    console.log('Document cards retain filename, facts, caption, time and reading gutters in compact English and Arabic; no media is fetched.');
  } finally { await browser.close(); }
})().catch(err=>{ console.error(err); process.exitCode=1; });
