const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'],
  });
  const missingProfileCalls = []; const failures=[];
  try {
    for (const [width, lang] of [[1200, 'en'], [360, 'ar']]) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      await page.setViewport({width, height: 760});
      await page.evaluateOnNewDocument(l => {
        localStorage.setItem('uno-lang', l);
        const primary = 'a'.repeat(32);
        const peers = [
          {key:'user:1',kind:'user',title:'Saved Contact',contact:true,username:'saved_contact',phone:'12025550109',photo_id:1},
          {key:'user:2',kind:'user',title:'Other User'},
          {key:'user:3',kind:'user',title:'Example Bot',bot:true},
          {key:'chat:4',kind:'chat',title:'Small Group'},
          {key:'channel:5',kind:'channel',title:'Community',group:true},
          {key:'channel:6',kind:'channel',title:'Updates'},
          {key:'user:7',kind:'user',title:'Old Profile',username:'old_identity',phone:'12025550190'},
          {key:'user:8',kind:'user',title:'Confirmed deletion legacy identity',username:'should_not_reappear',deleted:true},
          {key:'user:987654321012345678',kind:'user',title:'User 987654321012345678'},
          {key:'user:10',kind:'user',title:'User 24'},
          {key:'user:11',kind:'user',title:'Snapshot Fixture'},
          {key:'user:12',kind:'user',title:'Live Fixture'},
        ];
        const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+rY0cAAAAASUVORK5CYII=';
        window.deleteProfileInSnapshot = (key) => {
          const index = peers.findIndex(peer => peer.key === key);
          if (index < 0) throw Error('Unknown fixture peer');
          peers[index] = {key,kind:'user',deleted:true};
          return refreshDialogs();
        };
        window.profileRequests = [];
        window.profilePosts = [];
        // This fixture never opens a real camera or microphone, even if a
        // regression tries to start capture before confirmation.
        window.profileCaptureAttempts = 0;
        navigator.mediaDevices.getUserMedia = async () => {
          window.profileCaptureAttempts++;
          throw new DOMException('synthetic profile-call capture refused', 'NotAllowedError');
        };
        window.profileAnswers = [];
        window.giftRequests = [];
        window.giftAnswers = [];
        window.ipc = {postMessage(raw) {
          const req = JSON.parse(raw);
          const url = new URL(req.path, location.href), peer = url.searchParams.get('peer');
          const answer = (body, status=200) => queueMicrotask(() => window.__unoReply(req.id, status, body, req.account_scope));
          if (url.pathname === '/api/accounts/bootstrap') return answer({active:'primary',scope:primary,profiles:[{id:'primary',label:'Primary fixture'}]});
          if (url.pathname === '/api/state') return answer({state:'ready',self:{id:90,first_name:'Fixture Owner'},configured:true});
          if (url.pathname === '/api/dialogs') return answer({dialogs:peers.map((p, i) => ({
            peer:p,dialog:{peer_key:p.key,unread:0,read_inbox:20,order_ts:100-i},
          }))});
          if (url.pathname === '/api/messages') {
            return answer({messages:[{peer_key:peer,msg_id:10,ts:10,out:true,text:'Synthetic chat text'}], read_inbox:20});
          }
          if (url.pathname === '/api/avatar-b64' && peer === 'user:1') return answer({mime:'image/png',data:pixel});
          if (url.pathname === '/api/peer-profile/gifts') {
            window.giftRequests.push({peer,method:req.method,scope:req.account_scope,query:[...url.searchParams.keys()]});
            window.giftAnswers.push(answer);
            return;
          }
          if (url.pathname === '/api/peer-profile') {
            window.profileRequests.push({peer,method:req.method,scope:req.account_scope});
            window.profileAnswers.push(answer);
            return;
          }
          if (url.pathname === '/api/peer-profile/block' && req.method === 'POST') {
            const payload = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
            window.profilePosts.push(url.pathname);
            return answer({peer:payload.peer,kind:'user',live:true,name:'Synthetic relationship',
              blocked:payload.blocked === true,contact:true});
          }
          if (req.method === 'POST') window.profilePosts.push(url.pathname);
          return answer({});
        }};
      }, lang);
      const pageErrors = [];
      page.on('pageerror', e => pageErrors.push(String(e)));
      await page.goto(process.argv[2], {waitUntil:'networkidle2'});
      await page.waitForSelector('#chatlist [data-peer="user:1"]');
      const openChat = async (peer, chatList = false) => {
        if (chatList) await page.click(`#chatlist [data-peer="${peer}"]`);
        else await page.evaluate(async key => { await openPeer(key); }, peer);
        await page.waitForFunction(key => document.querySelector('#btn-peer-profile').dataset.peer === key &&
          document.querySelector('.msg .body')?.textContent === 'Synthetic chat text', {}, peer);
      };
      const gifts = '#peer-profile-gifts';
      const giftCount = () => page.evaluate(() => window.giftRequests.length);
      const giftReply = (data, code=200) => page.evaluate(({data,code}) => window.giftAnswers.shift()(data,code), {data,code});
      const showGifts = async peer => {
        const requests = await giftCount();
        await page.waitForSelector(gifts + ' summary', {visible:true,timeout:2000});
        await page.focus(gifts + ' summary');
        await page.keyboard.press('Enter');
        await page.waitForFunction(n => window.giftRequests.length === n, {}, requests + 1);
        assert.deepEqual(await page.evaluate(() => window.giftRequests.at(-1)),
          {peer,method:'GET',scope:'a'.repeat(32),query:['peer']});
      };
      const trigger = '#btn-peer-profile';
      const modal = '#peer-profile';
      const name = '#peer-profile-name';
      const kind = '#peer-profile-kind';
      const rows = '#peer-profile-rows';
      const status = '#peer-profile-status';
      const count = () => page.evaluate(() => window.profileRequests.length);
      const posts = () => page.evaluate(() => window.profilePosts);
      const text = (selector) => page.$eval(selector, el => el.textContent);
      const expectName = (target) => page.waitForFunction(n => document.querySelector('#peer-profile-name').textContent === n, {}, target);
      const reply = (data, code=200, index=0) =>
        page.evaluate(({data,code,index}) => window.profileAnswers.splice(index,1)[0](data,code), {data,code,index});
      const open = async (expectedPeer, mode='pointer', expectedScope='a'.repeat(32)) => {
        const requests = await count();
        if (mode === 'keyboard') {
          await page.focus(trigger);
          await page.keyboard.press('Enter');
        } else {
          // Click the avatar coordinates using the same actual button that
          // covers both the visible title and the current exact avatar.
          const pos = await page.$eval('#chat-avatar', el => {
            const r = el.getBoundingClientRect();
            return {x:(r.left+r.right)/2,y:(r.top+r.bottom)/2};
          });
          await page.mouse.click(pos.x,pos.y);
        }
        await page.waitForSelector(modal+'[open]');
        await page.waitForFunction(n => window.profileRequests.length === n, {}, requests+1);
        const req = await page.evaluate(() => window.profileRequests.at(-1));
        assert.deepEqual(req,{peer:expectedPeer,method:'GET',scope:expectedScope});
      };
      const close = async (escape = true) => {
        if (escape) await page.keyboard.press('Escape');
        else await page.click('#peer-profile-close');
        await page.waitForFunction(() => !document.querySelector('#peer-profile').open);
        assert.equal(await text(rows), '', 'closing scrubs all live fields');
        assert.equal(await text(name), '', 'closing scrubs the identity and returns to the chat');
      };
      await openChat('user:1', true);
      assert.equal(await count(), 0, 'opening a chat or loading its avatar must not fetch a profile');
      assert.equal(await giftCount(), 0, 'opening a chat never asks for gifts');
      assert.match(await page.$eval(trigger, el => el.getAttribute('aria-label')), lang === 'ar' ? /عرض ملف المحادثة/ : /^View chat profile$/);
      await page.waitForSelector('#chat-avatar img');
      await page.focus('#composer');
      await page.type('#composer', 'Synthetic draft kept here');
      const before = await posts();
      await page.$eval(trigger, el => el.click());
      assert.equal(await count(), 0, 'script activation may not fetch the profile');
      await open('user:1','keyboard');
      assert.equal(await text(name), 'Saved Contact');
      assert.match(await text(status), lang === 'ar' ? /تحميل/ : /Loading/);
      assert.ok(await page.$('#peer-profile-photo img'), 'reuse the exact already displayed header avatar');
      assert.equal(await page.$eval('#peer-profile-close', el => el === document.activeElement), true);
      assert.ok(!(await text(modal)).includes('12025550109'), 'cached phone must not be shown');
      await page.keyboard.press('Tab');
      assert.equal(await page.$eval(modal, el => el.contains(document.activeElement)), true, 'native dialog keeps tab focus inside');
      await reply({peer:'user:1',kind:'user',name:'Contact <em>name</em>',username:'live_contact',about:lang==='ar'?'نبذة تجريبية للاختبار':'Synthetic profile biography',
        contact:true,mutual:true,verified:true,avatar:true,phone:'+12025550101',live:true});
      await expectName('Contact <em>name</em>');
      assert.equal(await giftCount(), 0, 'an unopened gifts disclosure never fetches a list');

      // A local test-only receiving textarea in the already-open real modal.
      // No clipboard API read or write stub, no network or real user clipboard.
      await page.evaluate(() => {
        const sink = document.createElement('textarea');
        sink.id='proof-copy-sink';
        sink.setAttribute('aria-label','Synthetic paste receiver');
        sink.style.cssText='position:fixed;bottom:3px;left:3px;width:120px;height:26px;z-index:999999';
        document.querySelector('#peer-profile').append(sink);
      });
      const fixtures=['@live_contact',lang==='ar'?'نبذة تجريبية للاختبار':'Synthetic profile biography','+12025550101'];
      for (const wanted of fixtures) {
        await page.$eval('#proof-copy-sink', el=>{el.value='DUMMY-OLD-CLIPBOARD';el.focus();});
        await page.keyboard.down('Control'); await page.keyboard.press('KeyA'); await page.keyboard.up('Control');
        await page.keyboard.down('Control'); await page.keyboard.press('KeyC'); await page.keyboard.up('Control');
        const rect=await page.evaluate(w=>{
          getSelection().removeAllRanges();
          const dd=[...document.querySelectorAll('#peer-profile-rows dd')].find(el=>el.textContent===w);
          if(!dd) throw Error('missing actual profile value');
          dd.scrollIntoView({block:'center'});
          const range=document.createRange(); range.selectNodeContents(dd);
          const r=range.getBoundingClientRect();
          return {x:r.left,y:r.top+r.height/2,w:r.width,style:getComputedStyle(dd).userSelect};
        },wanted);
        await page.mouse.move(rect.x+1,rect.y);
        await page.mouse.down();
        await page.mouse.move(rect.x+rect.w-1,rect.y,{steps:20});
        await page.mouse.up();
        const selection=await page.evaluate(()=>getSelection().toString().trim());
        await page.keyboard.down('Control'); await page.keyboard.press('KeyC'); await page.keyboard.up('Control');
        await page.$eval('#proof-copy-sink',el=>{el.value='';el.focus();});
        await page.keyboard.down('Control'); await page.keyboard.press('KeyV'); await page.keyboard.up('Control');
        const pasted=(await page.$eval('#proof-copy-sink',el=>el.value)).trim();
        const pass=selection.length>=3 && wanted.includes(selection) && pasted===selection;
        console.log(pass?'PASS':'FAIL',lang,JSON.stringify({wanted,selection,pasted,style:rect.style}));
        if(!pass) failures.push(lang+' '+wanted);
      }
      assert.deepEqual(pageErrors,[]);
      await context.close();
    }
    if(failures.length) {console.error('Product copy failures:',failures);process.exitCode=1;}
  } finally { await browser.close(); }
})().catch(err=>{console.error(err);process.exitCode=1;});
