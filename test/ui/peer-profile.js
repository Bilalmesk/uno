const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'],
  });
  const missingProfileCalls = [];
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
        window.reminders = [];
        window.defaultsPosts = [];
        // This fixture never opens a real camera or microphone, even if a
        // regression tries to start capture before confirmation.
        window.profileCaptureAttempts = 0;
        window.profileICEAttempts = 0;
        window.RTCPeerConnection = class {
          constructor() {
            window.profileICEAttempts++;
            throw new Error('a profile must never gather ICE candidates');
          }
        };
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
          if (url.pathname === '/api/peer-profile/group-defaults' && req.method === 'POST') {
            window.defaultsPosts.push(typeof req.body === 'string' ? JSON.parse(req.body) : req.body);
            window.resolveDefaults = answer;
            return;
          }
          if (url.pathname === '/api/peer-profile/call-reminder' && req.method === 'POST') {
            window.reminders.push({scope:req.account_scope, body:typeof req.body === 'string' ? JSON.parse(req.body) : req.body});
            window.resolveReminder = answer;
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
      // Typing schedules a server draft. Wait for that write before measuring
      // whether opening a profile issues any additional requests.
      await page.waitForFunction(() => !pendingDraftSave && !pendingServerDraft &&
        window.profilePosts.includes('/api/draft'));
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
      await reply({peer:'user:1',kind:'user',name:'Contact <em>name</em>',username:'live_contact',about:'نبذة fixture\n literal <img>',
        contact:true,mutual:true,verified:true,avatar:true,phone:'+12025550101',live:true});
      await expectName('Contact <em>name</em>');
      assert.equal(await giftCount(), 0, 'an unopened gifts disclosure never fetches a list');
      // The relationship actions are real keyboard stops between the close
      // button and the gifts disclosure; contact is absent for a contact.
      await page.focus('#peer-profile-close');
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'peer-profile-block', 'Tab reaches Block');
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'peer-profile-report', 'Tab reaches Report');
      await page.keyboard.press('Tab');
      assert.equal(await page.$eval(gifts + ' summary', el => el === document.activeElement), true);
      await showGifts('user:1');
      await giftReply({peer:'user:1', gifts:[
        {kind:'collectible',title:'Official <em>fixture</em>',slug:'PRIVATE-SLUG',owner_address:'PRIVATE-WALLET'},
        {kind:'gift',title:'',message:'PRIVATE-MESSAGE'},
      ]});
      await page.waitForSelector(gifts+' li');
      assert.match(await text(gifts), /Official <em>fixture<\/em>/);
      assert.match(await text(gifts), lang === 'ar' ? /هدية قابلة للاقتناء/ : /Collectible gift/);
      assert.equal(await page.$(gifts + ' :is(em,a,img)'), null, 'only literal labels, never media or URLs');
      assert.doesNotMatch(await text(gifts), /PRIVATE-WALLET|PRIVATE-SLUG|PRIVATE-MESSAGE/);
      const firstGiftRequests = await giftCount();
      await page.keyboard.press('Space');
      await page.keyboard.press('Space');
      assert.equal(await giftCount(), firstGiftRequests, 'repeated disclosure toggles do not fetch twice');
      await page.keyboard.press('Tab');
      assert.equal(await page.$eval('#peer-profile-close', el => el === document.activeElement), true, 'Tab wraps within the profile');
      assert.match(await text(kind), lang === 'ar' ? /مشتركة/ : /Mutual contact/);
      assert.match(await text(rows), /\+12025550101/);
      assert.match(await text(rows), /literal <img>/);
      assert.deepEqual(await page.$$eval(modal+' h4 em,'+rows+' img,'+rows+' a', nodes => nodes.map(e => e.outerHTML)), []);
      assert.equal(await page.$eval(modal, el => {
        const r = el.getBoundingClientRect();
        return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
      }), true, 'profile stays in the narrow Arabic or wide English window');
      await close();
      assert.equal(await page.$eval('#composer', el => el.value), 'Synthetic draft kept here');
      assert.equal(await page.$eval(trigger, el => el === document.activeElement), true, 'Escape restores header control focus');
      assert.deepEqual(await posts(),before,'opening and closing profiles must not mark read, type, or send');

      // Profile call buttons must share the trusted header confirmation,
      // but display the verified live profile name, not the saved dialog title.
      const labels = lang === 'ar' ? ['مكالمة صوتية', 'مكالمة فيديو'] : ['Voice call', 'Video call'];
      const liveName = 'Contact <em>name</em>';
      const callRPCs = () => page.evaluate(() => window.profilePosts.filter(path =>
        path.startsWith('/api/call') || path === '/__shell/camera-consent'));
      const captureCount = () => page.evaluate(() => window.profileCaptureAttempts);
      const setCalls = caps => page.evaluate(value => handleEvent('state', {...state.status, caps:value}), caps);
      const buttonStates = () => page.$$eval(modal+' button', (buttons, labels) => labels.map(label => {
        const matches = buttons.filter(b => (b.getAttribute('aria-label') || b.textContent.trim()) === label);
        const visible = matches.filter(b => !b.hidden && b.getClientRects().length && getComputedStyle(b).visibility !== 'hidden');
        return {label, visible:visible.length, enabled:visible.filter(b => !b.disabled).length};
      }), labels);
      const openLiveCallProfile = async () => {
        await open('user:1','keyboard');
        await reply({peer:'user:1',kind:'user',name:liveName,username:'live_contact',contact:true,mutual:true,verified:true,live:true});
        await expectName(liveName);
      };

      await setCalls({outgoing_calls:true});
      await page.waitForSelector('#btn-video-call:not([hidden])');
      await openLiveCallProfile();
      const states = await buttonStates();
      if (states.some(b => b.visible !== 1 || b.enabled !== 1)) {
        // Collect both locales and both actions on the red baseline rather
        // than stop at the first missing button.
        missingProfileCalls.push(lang + ': ' + JSON.stringify(states));
        await close();
      } else {
        await close();
        for (const [mode, video] of [[labels[0],false],[labels[1],true]]) {
          // Each action gets its own fresh profile session.
          await openLiveCallProfile();
          const beforeCall = await page.evaluate(() => ({
            peer:state.active, account:signedInAccount(), scope:chatMenuScope(), load:state.chatLoad,
          }));
          const beforeRPCs = await callRPCs();
          const beforeCapture = await captureCount();
          const controls = (await page.$$(modal+' button'));
          const matching = [];
          for (const button of controls) {
            if (await button.evaluate((b,label) => !b.disabled && b.getClientRects().length > 0 &&
                  (b.getAttribute('aria-label') || b.textContent.trim()) === label,mode)) matching.push(button);
          }
          assert.equal(matching.length,1,lang+' '+mode+' has one visible enabled profile action');
          const button = matching[0];
          for (const narrow of [320,390,540,width]) {
            await page.setViewport({width:narrow,height:760});
            assert.equal(await button.evaluate(el => {
              const r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
              return r.width>=24 && r.height>=24 && r.left>=0 && r.right<=innerWidth &&
                r.top>=0 && r.bottom<=innerHeight && (hit===el || el.contains(hit));
            }),true,lang+' '+mode+' remains a visible hit target at '+narrow+'px');
          }
          await button.evaluate(b => b.click());
          assert.equal(await page.$eval('#outgoing-call',el=>el.open),false,'untrusted profile activation cannot open the call');
          await button.focus();
          assert.equal(await button.evaluate(el=>el===document.activeElement),true,'profile control receives keyboard focus');
          await page.keyboard.press('Enter');
          await page.waitForSelector('#outgoing-call[open]');
          assert.equal(await page.$eval(modal,el=>el.open),false,'profile closes before call confirmation');
          assert.equal(await text('#call-kind'),mode,'confirmation names the correct mode');
          assert.equal(await text('#call-person'),liveName,'confirmation uses the exact live profile name');
          assert.equal(await page.$('#call-person em'),null,'the live name remains literal, not markup');
          assert.deepEqual(await page.evaluate(()=>({
            peer:outgoingCall.peer,account:outgoingCall.account,scope:outgoingCall.scope,load:outgoingCall.load,video:outgoingCall.video,
          })),{...beforeCall,video},'display-only profile name cannot change routing identity');
          const cdp = await page.createCDPSession();
          try {
            const {root} = await cdp.send('DOM.getDocument');
            const {nodeId} = await cdp.send('DOM.querySelector',{nodeId:root.nodeId,selector:'#outgoing-call'});
            const {nodes} = await cdp.send('Accessibility.getPartialAXTree',{nodeId,fetchRelatives:false});
            assert.equal(nodes[0].role.value,'dialog');
            assert.equal(nodes[0].name.value,mode+' '+liveName,'computed accessible confirmation names mode and literal recipient');
          } finally { await cdp.detach(); }
          assert.deepEqual(await callRPCs(),beforeRPCs,'opening confirmation sends no call RPC');
          assert.equal(await captureCount(),beforeCapture,'opening confirmation requests no devices');
          await page.keyboard.press('Escape');
          await page.waitForFunction(()=>!document.querySelector('#outgoing-call').open);
          assert.deepEqual(await callRPCs(),beforeRPCs,'cancel before Start sends no call RPC');
          assert.equal(await captureCount(),beforeCapture,'cancel before Start requests no devices');
          // Either restore the same profile control (if the UI reopens the
          // profile) or its visible chat-header entry; never leave focus hidden.
          assert.equal(await page.evaluate(()=>{
            const active=document.activeElement;
            return active?.getClientRects().length>0 &&
              (active===document.querySelector('#btn-peer-profile') ||
                (document.querySelector('#peer-profile').open && document.querySelector('#peer-profile').contains(active)));
          }),true,'cancel restores a visible logical profile focus destination');
          if (await page.$eval(modal,el=>el.open)) await close();
        }
      }

      // Rendering and activating both follow Telegram's confirmed block state.
      await openLiveCallProfile();
      await page.evaluate(() => { window.confirm = () => true; });
      await page.click('#peer-profile-block');
      await page.waitForFunction(() => peerProfileView?.profile?.blocked === true &&
        !document.querySelector('#peer-profile-blocked').hidden);
      const denied = await buttonStates();
      // Collect a real trusted keyboard regression without ever pressing Start.
      if (denied.some(b => b.visible && b.enabled)) {
        const id = lang === 'ar' ? '#peer-profile-video' : '#peer-profile-voice';
        await page.focus(id);
        await page.keyboard.press('Enter');
        const offered = await page.$eval('#outgoing-call', dialog => dialog.open);
        missingProfileCalls.push(lang + ': blocked controls ' + JSON.stringify(denied) + '; confirmation opened=' + offered);
        if (offered) {
          await page.keyboard.press('Escape');
          await open('user:1','keyboard');
          await reply({peer:'user:1',kind:'user',live:true,name:'Synthetic relationship',blocked:true,contact:true});
          await page.waitForFunction(() => peerProfileView?.profile?.blocked === true);
        }
      }
      assert.equal(await captureCount(),0);
      assert.deepEqual(await callRPCs(),[]);
      await page.click('#peer-profile-block');
      await page.waitForFunction(() => peerProfileView?.profile?.blocked === false &&
        document.querySelector('#peer-profile-blocked').hidden);
      assert.ok((await buttonStates()).every(b=>b.visible===1 && b.enabled===1),
        lang + ' confirmed Unblock restores both available actions');
      assert.equal(await page.$$eval('#peer-profile-calls button', (buttons, labels) =>
        buttons.every((button, n) => button.getAttribute('aria-label') === labels[n] &&
          button.getAttribute('aria-haspopup') === 'dialog' && button.getAttribute('aria-controls') === 'outgoing-call' &&
          button.querySelector('svg')?.getAttribute('aria-hidden') === 'true' &&
          button.querySelector('span')?.textContent === labels[n]), labels), true,
        lang + ' localized labels and icons survive relationship repaint');

      // A contradictory or absent live profile cannot turn a cached user into
      // a callable profile. These are dummy model updates, not network calls.
      const invalid = await page.evaluate(() => {
        const view = peerProfileView, original = view.profile;
        const out = [];
        for (const fields of [{kind:'bot'}, {kind:'self'}, {kind:'deleted'}, {kind:'invalid'},
          {peer:'user:2'}, {live:false}, {blocked:'true'}]) {
          view.profile = {...original,...fields};
          paintPeerProfileCalls();
          out.push(document.querySelector('#peer-profile-calls').hidden &&
            [...document.querySelectorAll('#peer-profile-calls button')].every(b=>b.disabled));
        }
        view.profile = original;
        paintPeerProfileCalls();
        return out;
      });
      assert.deepEqual(invalid, Array(7).fill(true), lang + ' contradictory/unknown profile hides both calls');

      // Eligibility can change after paint. A stale presentation is not consent.
      const staleAction = lang === 'ar' ? '#peer-profile-voice' : '#peer-profile-video';
      await page.evaluate(id => {
        document.querySelector(id).addEventListener('click', () => {
          peerProfileView.profile = {...peerProfileView.profile, blocked:true};
        }, {capture:true,once:true});
      },staleAction);
      await page.focus(staleAction);
      await page.keyboard.press('Enter');
      if (await page.$eval('#outgoing-call', dialog => dialog.open)) {
        missingProfileCalls.push(lang + ': activation allowed after confirmed block state changed since paint');
        await page.keyboard.press('Escape');
      } else {
        assert.equal(await page.$eval(modal, dialog => dialog.open),true,'denied press leaves profile open');
        await close();
      }
      assert.equal(await captureCount(),0);
      assert.deepEqual(await callRPCs(),[]);

      // Missing, false, and malformed caps are not permission to show
      // either entry. Check capability changes while this profile is open.
      await openLiveCallProfile();
      for (const caps of [{},{outgoing_calls:false},{outgoing_calls:'true'}]) {
        await setCalls(caps);
        const disabled = await buttonStates();
        assert.ok(disabled.every(b=>b.visible===0),lang+' unverified call capability hides profile actions');
        assert.equal(await page.$eval('#outgoing-call',el=>el.open),false);
      }
      await close();
      assert.equal(await captureCount(),0,'profile coverage never requests real capture');
      assert.deepEqual(await callRPCs(),[],'profile coverage never sends call RPCs');
      await setCalls({});
      await page.setViewport({width,height:760});

      // A private-chat response from an old peer must never paint on the new
      // dialog, even if the request returns after the next modal is open.
      await open('user:1');
      await openChat('user:2');
      await open('user:2');
      await reply({peer:'user:1',kind:'user',name:'Stale contact',about:'private stale bio',phone:'+12025550101',contact:true,live:true});
      assert.doesNotMatch(await text(modal), /Stale contact|private stale bio|12025550101/);
      await reply({peer:'user:2',kind:'user',name:'Other live user',about:'Public bio',phone:'+12025550199',contact:false,live:true});
      await expectName('Other live user');
      assert.doesNotMatch(await text(modal), /12025550199/, 'stranger phone cannot render even if malformed reply includes one');
      await showGifts('user:2');
      await giftReply({error:'owner PRIVATE-RAW-ERROR'},502);
      // The failure is a sentence in the panel; the role="status" belongs to the
      // waiting shape, which has no words of its own.
      await page.waitForFunction(() => {
        const panel = document.querySelector('#peer-profile-gifts');
        const text = (panel?.textContent || '').trim();
        return text.length > 0 && !text.includes('…');
      });
      const giftError = await text(gifts);
      assert.doesNotMatch(giftError, /PRIVATE-RAW-ERROR|No gifts are shown|لا تظهر هدايا/);
      assert.match(giftError, lang === 'ar' ? /تعذّر تحميل/ : /could not be loaded/);
      await close(false);

      await openChat('user:1');
      await open('user:1');
      await reply({peer:'user:1',kind:'user',name:'Previous peer',live:true});
      await showGifts('user:1');
      await openChat('user:2');
      await open('user:2');
      await reply({peer:'user:2',kind:'user',name:'Current peer',live:true});
      await showGifts('user:2');
      await giftReply({peer:'user:1',gifts:[{kind:'gift',title:'RETIRED-PEER-GIFT'}]});
      await giftReply({peer:'user:2',gifts:[{kind:'gift',title:'Current gift fixture'}]});
      await page.waitForSelector(gifts+' li');
      assert.match(await text(gifts), /Current gift fixture/);
      assert.doesNotMatch(await text(gifts), /RETIRED-PEER-GIFT/);
      await close();
      assert.doesNotMatch(await text(gifts), /Current gift fixture/, 'closing scrubs displayed gift text');
      const unnamedKey = 'user:987654321012345678';
      const unnamedLabel = lang === 'ar' ? 'بدون اسم' : 'Unnamed';
      await openChat(unnamedKey);
      await open(unnamedKey);
      assert.equal(await text(name), unnamedLabel, 'cached preview must not show a generated numeric ID');
      await reply({peer:unnamedKey,kind:'user',name:'User 987654321012345678',live:false});
      await page.waitForFunction(() => !document.querySelector('#peer-profile-status').textContent.includes('…'));
      assert.equal(await text(name), unnamedLabel, 'offline reply must not show a generated numeric ID');
      await close();
      await openChat('user:10');
      await open('user:10');
      assert.equal(await text(name), 'User 24', 'similar genuine names are preserved');
      await reply({peer:'user:10',kind:'user',name:'User 10',live:true});
      await expectName('User 10');
      await close();

      const profiles = [
        ['user:3','bot','Fixture Bot',true,'Description', 'وصف', undefined],
        ['chat:4','group','Basic Group',true,'Members','الأعضاء',0],
        ['channel:5','supergroup','Community',true,'Online now','متصلون الآن',12],
        ['channel:6','channel','Broadcast',true,'Subscribers','المشتركون',null],
      ];
      for (const [key, role, title, live, en, ar, members] of profiles) {
        await openChat(key);
        await open(key);
        await reply({peer:key,kind:role,name:title,about:'Fixture about',live,member_count:members,
          group_call: role === 'channel' ? {participants:0,scheduled:Math.floor(Date.now()/1000)+3600,title:'Weekly briefing',revision:'e'.repeat(64),reminder:false} :
            {participants:8,title:'<b>Voice chat</b>',access_hash:'secret-call-hash'},
          ...(role==='supergroup' ? {online_count:5,group_defaults:{revision:'1'.repeat(64),
            allowed:{text:true,links:true,photos:false,invite:true}}} : {})});
        await expectName(title);
        const labels = await text(rows);
        assert.equal(Boolean(await page.$('#call-reminder')), role === 'channel');
        assert.equal(Boolean(await page.$('#group-defaults')), role === 'supergroup');
        if (role==='supergroup') {
          const box = '#group-defaults ';
          await page.click(box+'summary');
          assert.equal(await page.$(box+'[name=pin]'),null);
          assert.equal(await page.$eval(box+'fieldset button', b=>b.disabled),true);
          await page.click(box+'[name=text]');
          assert.deepEqual(await page.$eval(box+'[name=links]', b=>[b.checked,b.disabled]),[false,true]);
          await page.click(box+'[name=photos]');
          await page.click(box+'fieldset button');
          assert.equal(await page.$$eval(box+'li', els=>els.length),3);
          await page.click(box+'div button:first-of-type');
          assert.equal(await page.evaluate(()=>window.defaultsPosts.length),0);
          await page.click(box+'fieldset button');
          await page.click(box+'div button:last-of-type');
          await page.waitForFunction(()=>window.defaultsPosts.length===1);
          assert.deepEqual(await page.evaluate(()=>window.defaultsPosts[0]),{
            peer:key,account_id:'90',revision:'1'.repeat(64),changes:['text','photos','links'],
          });
          await page.evaluate(()=>window.resolveDefaults({peer:'channel:5',group_defaults:{
            revision:'2'.repeat(64),allowed:{text:false,photos:true,links:false,invite:true},
          }}));
          await page.waitForFunction(()=>!document.querySelector('#group-defaults fieldset').hidden);
          assert.equal(await page.$eval(box+'fieldset button', b=>b.disabled),true);
          await page.click(box+'[name=invite]');
          await page.click(box+'fieldset button');
          await page.click(box+'div button:last-of-type');
          await page.waitForFunction(()=>window.defaultsPosts.length===2);
          assert.equal(await page.evaluate(()=>window.defaultsPosts[1].revision),'2'.repeat(64));
          await page.evaluate(()=>window.resolveDefaults({error:'secret server text'},409));
          await page.waitForFunction(()=>/Reopen|أعد فتح/.test(document.querySelector('#group-defaults p').textContent));
          assert.doesNotMatch(await text(rows),/secret server text/);
          assert.equal(await page.$eval(box+'div button:last-of-type', b=>b.disabled),true);
          await page.click(box+'summary');
        }
        assert.doesNotMatch(labels,/secret-call-hash/);
        if (role === 'bot') assert.doesNotMatch(labels,/Voice chat/);
        else {
          assert.equal(await page.$eval('#peer-profile-calls', el => el.hidden),true,'no group media entry point');
          assert.deepEqual(await page.evaluate(() => [window.profileICEAttempts, window.profileCaptureAttempts]), [0,0]);
          if (role === 'channel') {
            assert.ok(labels.includes(lang === 'ar' ? 'مكالمة مجدولة' : 'Scheduled call'));
            assert.match(labels,/Weekly briefing/);
            assert.match(labels,lang==='ar'?/أبلغني/:/Notify me/);
            for (const [i,subscribed] of [true,false,true].entries()) {
              await page.focus('#call-reminder');
              await page.keyboard.press('Space');
              await page.waitForFunction(n => window.reminders.length === n, {}, i+1);
              const body = {peer:key,account_id:'90',revision:'e'.repeat(64),subscribed};
              assert.deepEqual(await page.evaluate(() => window.reminders.at(-1)), {scope:'a'.repeat(32),body});
              assert.deepEqual(await page.$eval('#call-reminder', el => [el.checked,el.disabled]),[!subscribed,true]);
              await page.evaluate(data => window.resolveReminder(data), i===2 ? {...body,peer:'channel:7'} : body);
              if (i<2) await page.waitForFunction(() => !document.querySelector('#call-reminder').disabled);
              else await page.waitForFunction(() => /Reopen|أعد فتح/.test(document.querySelector('#peer-profile-status').textContent));
              assert.deepEqual(await page.$eval('#call-reminder', el => [el.checked,el.disabled]),[i===0,i===2]);
            }
            assert.deepEqual(await page.evaluate(() => [window.profileICEAttempts,window.profileCaptureAttempts]),[0,0]);
          } else {
            assert.ok(labels.includes(lang === 'ar' ? 'المشاركون في المكالمة' : 'Call participants'));
            assert.ok(labels.includes('<b>Voice chat</b>'));
          }
        }
        if (role==='channel') {
          assert.ok(!labels.includes(lang==='ar'?ar:en),'omit unreturned counts');
          await showGifts(key);
          await giftReply({peer:key,gifts:[]});
          await page.waitForFunction(() => /No gifts are shown|لا تظهر هدايا/.test(document.querySelector('#peer-profile-gifts').textContent));
        } else {
          assert.ok(labels.includes(lang==='ar'?ar:en),role+' has expected translated profile facts');
          assert.equal(await page.$eval(gifts, el => el.hidden),true,'no gifts list for bots, groups or supergroups');
        }
        await close();
      }
      await openChat('user:7');
      await open('user:7');
      await reply({peer:'user:7',kind:'deleted',name:'Old Profile',username:'old_identity',
        about:'Stale biography',contact:true,phone:'+12025550190',avatar:true,live:true});
      await expectName(lang==='ar'?'حساب محذوف':'Deleted account');
      assert.doesNotMatch(await text(modal),/Old Profile|old_identity|Stale biography|12025550190/);
      assert.equal(await page.$('#peer-profile-photo img'),null);
      await close();

      await openChat('user:8');
      const deletedBefore = await count();
      await page.click(trigger);
      await expectName(lang==='ar'?'حساب محذوف':'Deleted account');
      assert.equal(await count(),deletedBefore,'known deletion makes no new profile lookup');
      assert.doesNotMatch(await text(modal),/legacy identity|should_not_reappear/);
      await close();

      // The normal dialogs refresh can learn about deletion before any
      // corresponding live notification arrives. An existing profile must
      // not keep old information or let its pending response repaint it.
      for (const [key, viaLiveEvent] of [['user:11',false],['user:12',true]]) {
        await openChat(key);
        await open(key);
        if (viaLiveEvent) await page.evaluate(peer => handleEvent('peer_deleted',{peer_key:peer}),key);
        else await page.evaluate(peer => window.deleteProfileInSnapshot(peer),key);
        assert.equal(await page.$eval(modal, el => el.open),false,'confirmed deletion closes the old profile');
        assert.equal(await text(name),'');
        assert.equal(await text(rows),'');
        assert.equal(await page.$eval(trigger, el => el === document.activeElement),true);
        await reply({peer:key,kind:'user',name:'Retired synthetic identity',about:'Previous fixture biography',live:true});
        const requests = await count();
        await page.click(trigger);
        await expectName(lang==='ar'?'حساب محذوف':'Deleted account');
        assert.equal(await count(),requests,'reopening a known deletion does not fetch a profile');
        assert.doesNotMatch(await text(modal),/Retired synthetic identity|Previous fixture biography/);
        await close();
      }

      await openChat('user:2');
      await open('user:2');
      await reply({error:'Synthetic sensitive raw error'},503);
      await page.waitForFunction(() => !document.querySelector('#peer-profile-status').textContent.includes('…'));
      assert.equal(await text(name),'Other User');
      assert.match(await text(status),lang==='ar'?/المحفوظة/:/Showing saved details/);
      assert.doesNotMatch(await text(modal),/Synthetic sensitive raw error/);
      await close();

      await open('user:2');
      await page.evaluate(() => setAccountSwitchBusy(true));
      assert.equal(await page.$eval(modal, el => el.open),false);
      await page.evaluate(() => {
        accountView.snapshot = {...accountView.snapshot,scope:'b'.repeat(32)};
        setAccountSwitchBusy(false);
      });
      await open('user:2','pointer','b'.repeat(32));
      await reply({peer:'user:2',kind:'user',name:'Late original account',contact:true,phone:'+12025550101',live:true});
      assert.doesNotMatch(await text(modal),/Late original account|12025550101/);
      await reply({peer:'user:2',kind:'user',name:'Current account profile',live:true});
      await expectName('Current account profile');
      await close();
      assert.deepEqual(pageErrors,[]);
      await context.close();
    }
    assert.deepEqual(missingProfileCalls, [], 'missing visible profile Voice/Video buttons');
    console.log('Chat profiles: exact explicit read-only IPC target, EN/compact AR, native focus/drafts, typed facts, scoped gifts, deleted/offline, stale chat/account and private-field suppression passed.');
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode=1; });
