const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'],
  });
  try {
    for (const [width, lang] of [[1120, 'en'], [390, 'ar']]) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      await page.setViewport({width, height: 760});
      await page.evaluateOnNewDocument(lang => {
        localStorage.setItem('uno-lang', lang);
        const scope = 'a'.repeat(32);
        const peers = [{key:'user:1',kind:'user',title:'Audio fixture'}, {key:'user:2',kind:'user',title:'Other fixture'}];
        window.audioRequests = [];
        window.audioEvents = [];
        for (const name of ['loadedmetadata','canplay','play','playing','pause','error']) document.addEventListener(name,e=>{if(e.target instanceof HTMLAudioElement) window.audioEvents.push([name,performance.now(),e.target.paused,e.target.readyState]);},true);
        const realPlay=HTMLMediaElement.prototype.play;
        HTMLMediaElement.prototype.play=function(){const result=realPlay.call(this);if(this instanceof HTMLAudioElement){window.audioEvents.push(['play-call',performance.now(),this.paused,this.readyState]);result.then(()=>window.audioEvents.push(['play-resolved',performance.now(),this.paused,this.readyState]),err=>window.audioEvents.push(['play-rejected',performance.now(),err.name]));}return result;};
        window.ipc = {postMessage(raw) {
          const req = JSON.parse(raw);
          const url = new URL(req.path, location.href);
          const answer = (body, status = 200) => queueMicrotask(() => window.__unoReply(req.id, status, body, req.account_scope));
          if (url.pathname === '/api/accounts/bootstrap') return answer({active:'primary',scope,profiles:[{id:'primary',label:'Primary fixture'}]});
          if (url.pathname === '/api/state') return answer({state:'ready',self:{id:99},configured:true});
          if (url.pathname === '/api/dialogs') return answer({dialogs:peers.map(peer => ({peer,dialog:{peer_key:peer.key}}))});
          if (url.pathname === '/api/messages') {
            const peer = url.searchParams.get('peer');
            return answer({messages:[{peer_key:peer,msg_id:41,ts:1234,media_kind:'audio',text:'Synthetic audio caption',
              media_json:JSON.stringify({name:'Fixture recording.mp3',size:4096,duration:122})},
            {peer_key:peer,msg_id:42,ts:1235,media_kind:'voice',media_json:'{"duration":7,"size":900}'}],read_inbox:50});
          }
          if (url.pathname === '/api/play') {
            window.audioRequests.push({peer:url.searchParams.get('peer'), id:url.searchParams.get('id'),
              method:req.method, scope:req.account_scope, answer});
            return;
          }
          return answer({});
        }};
      },lang);
      await page.goto(process.argv[2], {waitUntil:'domcontentloaded'});
      const row = id => `#messages .msg[data-id="${id}"]`;
      const btn = id => `${row(id)} .play`;
      const wasRequested = count => page.waitForFunction(n => window.audioRequests.length === n,{},count);
      const answer = (index,path,code=200) => page.evaluate(({index,path,code}) => {
        window.audioRequests[index].answer(code === 200 ? {url:new URL(path,location.href).href} : {error:'Raw fixture detail'},code);
      }, {index,path,code});
      const text = selector => page.$eval(selector,el=>el.textContent.trim());
      const clickChat = peer => page.evaluate(key => openPeer(key),peer);
      const activate = async id => { await page.focus(btn(id)); await page.keyboard.press('Enter'); };
      const error = lang === 'ar' ? 'تعذّر تشغيل الصوت. حاول مجددًا.' : 'Audio could not be played. Try again.';
      const status = id => row(id)+' .audio-status';
      await page.waitForSelector('#chatlist [data-peer="user:1"]');
      await clickChat('user:1');
      await page.waitForSelector(btn(41));
      await wasRequested(0);
      assert.equal(await text(row(41)+' .body'),'Synthetic audio caption');
      assert.equal(await text(row(41)+' .play-title'),'Fixture recording.mp3');
      assert.match(await text(row(41)+' .play-sub'),/4(?:\.0)?\s*KB.*2:02/i);
      await activate(41);
      await wasRequested(1);
      await answer(0,'/clip.mp4');
      await page.waitForFunction(sel => !!document.querySelector(sel+' .player'),{},row(41));
      assert.equal(await page.$eval(row(41)+' .player',el=>el.tagName),'AUDIO','a regular track must use genuine audio controls, not a blank video frame');
      // The player, not the hidden engine: a row that measured a display:none
      // element would pass whatever the layout did.
      assert.equal(await page.$eval(row(41)+' .audio-player',el =>
        el.getBoundingClientRect().width <= el.closest('.bubble').getBoundingClientRect().width),true,
        'the player must fit inside the bubble it is drawn in');
      await page.waitForFunction(sel => document.querySelector(sel+' audio')?.duration > 0,{},row(41));
      assert.equal(await text(row(41)+' .body'),'Synthetic audio caption');
      // The page draws the transport now, so the engine carries no chrome of its
      // own and the keyboard lands on the player's own play button. A native
      // control bar here would be a second transport beside the one in the
      // bubble, which is what the player replaced.
      const sample=()=>page.evaluate(sel=>({label:document.querySelector(sel+' .audio-toggle').getAttribute('aria-label'),paused:document.querySelector(sel+' audio').paused,ready:document.querySelector(sel+' audio').readyState,status:document.querySelector(sel+' .audio-status').textContent,focused:document.activeElement===document.querySelector(sel+' .audio-toggle'),events:window.audioEvents}),row(41));
      console.log('AUDIO_METADATA '+lang+' '+JSON.stringify(await sample()));
      await page.waitForFunction(sel=>document.querySelector(sel+' .audio-toggle').getAttribute('aria-label')===(document.documentElement.dir==='rtl'?'إيقاف مؤقت':'Pause'),{},row(41));
      console.log('AUDIO_PLAYING '+lang+' '+JSON.stringify(await sample()));
      assert.deepEqual(await page.evaluate(sel => {
        const audio = document.querySelector(sel+' audio');
        const toggle = document.querySelector(sel+' .audio-toggle');
        return {
          native: audio.controls,
          focused: document.activeElement === toggle,
          label: toggle.getAttribute('aria-label'),
          slider: !!document.querySelector(sel+' .audio-scrub[role="slider"]'),
        };
      }, row(41)), {native:false, focused:true, label: lang === 'ar' ? 'إيقاف مؤقت' : 'Pause', slider:true},
        'the player draws its own transport and the keyboard lands on it');

      await activate(42);
      await wasRequested(2);
      assert.equal(await text(status(42)),lang==='ar'?'جارٍ تجهيز الصوت…':'Preparing audio…');
      await page.keyboard.press('Enter');
      await answer(1,'/',503);
      await page.waitForFunction((sel,s)=>document.querySelector(sel)?.textContent===s,{},status(42),error);
      await wasRequested(2);
      assert.match(await text(row(42)+' .play-sub'),/0:07/);
      assert.match(await page.$eval(btn(42),el=>document.getElementById(el.getAttribute('aria-describedby'))?.textContent),/0:07/);
      assert.equal(await page.$eval(btn(42),el=>el===document.activeElement),true);
      await activate(42);
      await wasRequested(3);
      await answer(2,'/missing-audio-fixture');
      await page.waitForFunction((sel,s)=>document.querySelector(sel)?.textContent===s,{},status(42),error);
      assert.equal(await page.$eval(btn(42),el=>el===document.activeElement),true);

      await activate(42);
      await wasRequested(4);
      await clickChat('user:2');
      await page.waitForFunction(() => document.querySelector('.play')?.dataset.peer==='user:2');
      await answer(3,'/clip.mp4');
      assert.equal(await page.$(row(42)+' audio'),null);
      assert.equal(await text(status(42)),'');

      // A slow download is ready to play, not a surprise sound after waiting.
      await activate(42);
      await wasRequested(5);
      await new Promise(resolve => setTimeout(resolve,1600));
      await answer(4,'/clip.mp4');
      const ready = lang === 'ar' ? 'الصوت جاهز. اضغط تشغيل في المشغّل.' : 'Audio ready. Press Play in the player.';
      await page.waitForFunction((sel,s)=>document.querySelector(sel)?.textContent===s,{},status(42),ready);
      assert.equal(await page.$eval(row(42)+' audio',el=>el.paused && el.duration > 0),true);
      assert.deepEqual(await page.evaluate(()=>window.audioRequests.map(({peer,id,method,scope})=>[peer,id,method,scope])),
        [['user:1','41','GET','a'.repeat(32)],...Array.from({length:3},()=>['user:1','42','GET','a'.repeat(32)]), ['user:2','42','GET','a'.repeat(32)]]);
      await context.close();
    }
    console.log('Audio tracks and voice notes use the same player, whose transport the page draws itself; localized wait and retry preserve caption, duration and focus, and ignore stale chat replies.');
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode=1; });
