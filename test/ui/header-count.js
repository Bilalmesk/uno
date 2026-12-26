// The chat header says how many people are in the group or subscribed to the
// channel, instead of the words "group" and "channel". A channel that never
// said how many is not "0 subscribers": it keeps the word or the username.
//
//   node test/ui/header-count.js http://127.0.0.1:8901/#peer=channel:901
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
    defaultViewport: { width: 1280, height: 800 },
  });
  const page = await browser.newPage();
  const url = process.argv[2];
  const base = url.split('#')[0];
  try {
    const open = async (peer) => {
      await page.goto(`${base}#peer=${peer}`, { waitUntil: 'networkidle2' });
      await page.reload({ waitUntil: 'networkidle2' });
      await page.waitForFunction(() => (document.querySelector('#chat-title')?.textContent || '').trim() !== '');
    };
    const sub = () => page.$eval('#chat-sub', (el) => el.textContent.trim());

    await open('channel:901');
    assert.equal(await sub(), '128,400 subscribers', 'a broadcast channel counts its subscribers');
    await open('channel:902');
    assert.equal(await sub(), '47 members', 'a group counts its members');
    await open('channel:903');
    assert.equal(await sub(), '@telegramtips', 'a channel that never said how many keeps its username');

    // The profile is the freshest word on the count, and the header takes it
    // without asking Telegram again: this channel said nothing in the dialog
    // list, and its profile knows it has 50,000 subscribers.
    await page.click('#btn-peer-profile');
    await page.waitForFunction(() => /50,000/.test((document.querySelector('#chat-sub')?.textContent || '')), { timeout: 5000 });
    assert.equal(await sub(), '50,000 subscribers', 'opening the profile fills in the count the header was missing');
    await page.keyboard.press('Escape');

    // Use the real accepted dialog/history handlers on an already opened
    // chat. The fixture's fetch gate later also exercises scope retirement.
    const reconcile = async (lang) => {
      await open('channel:902');
      const states = await page.evaluate(async () => {
        const key = 'channel:902', other = 'channel:901';
        const avatar = document.querySelector('#chat-avatar');
        const composer = document.querySelector('#composer');
        composer.value = 'Count fixture draft';
        composer.focus();
        const post = document.querySelector('#btn-peer-profile');
        const title = document.querySelector('#chat-title');
        const fetchOriginal = window.fetch;
        const requests = [];
        let next, release;
        window.fetch = async (path, opt) => {
          requests.push([String(path), opt?.method || 'GET']);
          if (String(path) !== '/api/dialogs') return fetchOriginal(path,opt);
          return next instanceof Promise ? next : new Response(JSON.stringify(next));
        };
        const capture = () => ({text:document.querySelector('#chat-sub').textContent,
          count:state.peers[key]?.members, avatar:avatar === document.querySelector('#chat-avatar'),
          header:post === document.querySelector('#btn-peer-profile') && title === document.querySelector('#chat-title'),
          draft:composer.value, focus:document.activeElement === composer});
        const output = {};
        const data = (members, selected=key) => ({dialogs:state.dialogs.map(d => {
          const p = {...d.peer};
          if (p.key === selected) {
            if (members === undefined) delete p.members; else p.members = members;
          }
          return {...d, peer:p};
        })});
        const refresh = async (members, selected=key) => {
          next = data(members,selected);
          assertFetch(await fetchDialogSnapshot());
        };
        function assertFetch(result) { if (!result) throw Error('fixture dialog refresh was not accepted'); }
        try {
          output.initial = capture();
          await refresh(51);
          output.dialog = capture();
          await refresh(undefined);
          output.omitted = capture();
          await refresh(0);
          output.zero = capture();
          await refresh('999');
          output.malformed = capture();
          await refresh(500,other);
          output.other = capture();
          const history = (members, peerKey=key) => {
            const peer = {...state.peers[key],members};
            applyHistory(peerKey,{messages:state.messages.slice(),read_inbox:state.readInbox,
              read_inbox_known:state.readInboxKnown,read_outbox:state.readOutbox,
              peers:{[key]:peer}},[]);
          };
          history(53);
          output.history = capture();
          history(undefined);
          output.historyOmitted = capture();
          history(999,other);
          output.staleHistory = capture();
          noteTypingPeer(key,'user:101','typing');
          const typing = capture().text;
          await refresh(54);
          output.typing = capture().text === typing;
          noteTypingPeer(key,'user:101','cancel');
          output.afterTyping = capture();

          // A held reply from a retired scope is rejected before applyDialogs.
          const oldScope = accountView.snapshot;
          const oldReply = data(999);
          next = new Promise(resolve => { release = resolve; });
          const pending = fetchDialogSnapshot();
          accountView.snapshot = {...oldScope,scope:'retired-header-count-fixture'};
          release(new Response(JSON.stringify(oldReply)));
          output.retiredRejected = await pending === false;
          accountView.snapshot = oldScope;
          output.afterRetired = capture();
          output.requests = requests.filter(([url]) => url.startsWith('/api/'));
        } finally { window.fetch = fetchOriginal; }
        return output;
      });
      const members = n => lang === 'ar' ? n + ' عضو' : n + ' members';
      for (const [key,n] of Object.entries({initial:47,dialog:51,omitted:51,zero:51,malformed:51,other:51,
        history:53,historyOmitted:53,staleHistory:53,afterTyping:54,afterRetired:54})) {
        assert.equal(states[key].text,members(n),lang+' '+key+' subtitle');
        assert.equal(states[key].count,n,lang+' '+key+' cached count');
        assert.ok(states[key].avatar && states[key].header,lang+' '+key+' keeps header nodes');
        assert.equal(states[key].draft,'Count fixture draft',lang+' '+key+' keeps draft');
      }
      assert.equal(states.typing,true,lang+' typing outranks fresh count');
      assert.equal(states.retiredRejected,true,lang+' retired snapshot rejected');
      assert.equal(states.dialog.focus,true,lang+' dialog refresh preserves composer focus');
      assert.equal(states.requests.filter(([url]) => url === '/api/dialogs').length,7);
      assert.deepEqual(states.requests.filter(([url]) => /\/api\/(peer-profile|read|messages)/.test(url)),[],
        lang+' reconciliation makes no profile, read or history request');
      console.log('ok header count reconciliation '+lang);
    };
    await reconcile('en');

    await page.evaluate(() => localStorage.setItem('uno-lang', 'ar'));
    await open('channel:901');
    assert.equal(await sub(), '128,400 مشترك', 'the count reads in Arabic');
    await open('channel:902');
    assert.equal(await sub(), '47 عضو');
    await reconcile('ar');
    console.log('ok header-count');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exit(1); });
