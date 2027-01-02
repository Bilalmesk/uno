// Settings has a Keyboard shortcuts page that lists the keys Uno actually
// answers to. PARITY called this missing; a help page nobody can reach is the
// same as no page, so the harness opens it the way a person does and checks that
// two of the listed keys really do what the list says.
//
//   node test/ui/settings-shortcuts.js
//
// Self-contained like chat-hover-preview.js: it serves web/static itself, so no
// Python stub and no fixed port.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NOW = Math.floor(Date.now() / 1000);

const peer = (key, title) => ({
  key, kind: 'user', id: Number(key.split(':')[1]), access_hash: 0, title,
  username: '', photo_id: 0, photo_dc: 0, bot: false, self: false,
  verified: false, updated_at: NOW, status: 'online', status_at: NOW,
});

const PEERS = [peer('user:1', 'Karim El Yaagoubi'), peer('user:2', 'Hamza Amrani')];
const LAST = {};
PEERS.forEach((p, i) => {
  LAST[p.key] = {
    peer_key: p.key, msg_id: 900 + i, sender_key: p.key, ts: NOW - i * 10,
    text: `message from ${p.title}`, media_kind: '', media_json: '', entities: '',
    out: false, reply_to: 0, edit_ts: 0, reactions: '',
  };
});
const DIALOGS = PEERS.map((p) => ({
  peer: p,
  dialog: {
    peer_key: p.key, pinned: false, unread: 0, top_message: LAST[p.key].msg_id,
    read_outbox: LAST[p.key].msg_id, read_inbox: LAST[p.key].msg_id,
    folder: 0, order_ts: LAST[p.key].ts,
  },
  last: LAST[p.key],
}));

function serve() {
  const json = (res, obj) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(obj));
  };
  const sends = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;
    if (p === '/api/state') {
      return json(res, {
        state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop',
        self: { id: 5012345678, first_name: 'Bilal', last_name: 'Meskine', username: 'bilalmesk', phone: '', photo_id: 0 },
      });
    }
    if (p === '/api/send' && req.method === 'POST') {
      let raw = '';
      req.on('data', chunk => raw += chunk);
      req.on('end', () => { sends.push(JSON.parse(raw)); json(res, {}); });
      return;
    }
    if (p === '/api/dialogs') return json(res, { dialogs: DIALOGS, chat_folders: { filters: [] } });
    if (p === '/api/messages') {
      const key = url.searchParams.get('peer') || 'user:1';
      return json(res, { messages: [LAST[key]], peers: { [key]: PEERS.find((x) => x.key === key) }, read_outbox: 999, read_inbox: 999 });
    }
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'This app uses the Telegram API.' });
    if (p === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      return;
    }
    const file = path.join(ROOT, p === '/' ? 'index.html' : p.replace(/^\//, ''));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404); return res.end('not found');
    }
    const type = file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript'
      : file.endsWith('.html') ? 'text/html' : 'application/octet-stream';
    res.writeHead(200, { 'content-type': type });
    fs.createReadStream(file).pipe(res);
  });
  return { server, sends };
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'],
    defaultViewport: { width: 1200, height: 900 },
  });
  const app = serve();
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await page.goto(`http://127.0.0.1:${port}/#peer=user:1`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#chatlist .row[data-peer]');
    await sleep(600);

    const navigation = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('#chatlist .row[data-peer]')];
      const original = openPeer, active = state.active;
      const pin = document.createElement('span');
      pin.className = 'pin';
      rows.at(-1).append(pin);
      const opened = [];
      openPeer = key => { opened.push(key); state.active = key; };
      const press = (key, altKey = false) => document.dispatchEvent(
        new KeyboardEvent('keydown', {key, ctrlKey:true, altKey, cancelable:true}));
      try {
        state.active = rows[0].dataset.peer;
        press('1'); press('8'); press('End', true); press('PageDown');
        press('Home', true); press('PageUp'); press('PageDown'); press('PageUp');
        press('End', true);
        return {opened, expected:[rows.at(-1), rows[0], rows[1], rows[0], rows.at(-1)].map(row=>row.dataset.peer)};
      } finally { pin.remove(); state.active = active; openPeer = original; }
    });
    check('pinned and adjacent chat shortcuts respect visible order and stop at boundaries',
      JSON.stringify(navigation.opened) === JSON.stringify(navigation.expected), JSON.stringify(navigation));

    // Open Settings the way a person does, then the shortcuts page.
    await page.click('#btn-settings');
    await page.waitForSelector('#settings[open]');
    const tab = await page.$('#settings-tab-shortcuts');
    check('Settings has a Keyboard shortcuts section', !!tab);
    // Without the tab the rest of the run reports what is missing rather than
    // dying on a click, so a missing page shows up as failed rows.
    if (tab) {
      await page.click('#settings-tab-shortcuts');
      await sleep(250);
    }

    const panel = await page.evaluate(() => {
      const card = document.querySelector('#settings-panel-shortcuts');
      const rows = Array.from(card?.querySelectorAll('.shortcut-row') || []).map((r) => ({
        keys: Array.from(r.querySelectorAll('kbd')).map((k) => k.textContent.trim()),
        plain: r.querySelector('dt').textContent.trim(),
        what: r.querySelector('dd').textContent.trim(),
      }));
      return { hidden: card?.hidden, rows, selected: document.querySelector('#settings-tab-shortcuts')?.getAttribute('aria-selected') ?? null };
    });
    check('choosing the section selects it', panel.selected === 'true', JSON.stringify(panel.selected));
    check('the page is shown, not just present', panel.hidden === false, JSON.stringify(panel.hidden));
    check('it lists 28 shortcuts including chat selection', panel.rows.length === 28 &&
      panel.rows.some(r => r.keys.join('+') === 'Ctrl+Space' && r.what.includes('Shift + Space')), JSON.stringify(panel.rows.length));
    check('every row says what the keys do', panel.rows.every((r) => r.what.length > 0), JSON.stringify(panel.rows.map((r) => r.what)));
    const labels = panel.rows.map((r) => r.plain);
    check('the list names Ctrl+K, Esc and Enter by their keys',
      labels.some((l) => /Ctrl\s*\+\s*K/.test(l)) && labels.some((l) => l === 'Esc') && labels.some((l) => l === 'Enter'),
      JSON.stringify(labels));

    // Two of the listed keys have to do what the list says, or the page is a
    // promise rather than a description.
    await page.click('#settings-close');
    await sleep(250);
    await page.keyboard.down('Control');
    await page.keyboard.press('k');
    await page.keyboard.up('Control');
    await sleep(350);
    const searchOpen = await page.evaluate(() => !document.querySelector('#overlay').hidden);
    check('Ctrl+K opens the search, as the page says', searchOpen, JSON.stringify(searchOpen));
    await page.keyboard.press('Escape');
    await sleep(300);
    const searchClosed = await page.evaluate(() => document.querySelector('#overlay').hidden);
    check('Esc closes it again, as the page says', searchClosed, JSON.stringify(searchClosed));

    // The descriptions have to meet the contrast the rest of the settings copy
    // meets, and a short window has to be able to reach the last row with the
    // keyboard and with the wheel.
    const contrast = await page.evaluate(() => {
      const dd = document.querySelector('#settings-panel-shortcuts .shortcut-row dd');
      const toRgb = (v) => v.match(/\d+/g).slice(0, 3).map(Number);
      const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
      const lum = (rgb) => 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
      const card = getComputedStyle(document.querySelector('#settings-panel-shortcuts')).backgroundColor;
      const bg = toRgb(card === 'rgba(0, 0, 0, 0)' ? getComputedStyle(document.body).backgroundColor : card);
      const fg = toRgb(getComputedStyle(dd).color);
      const a = lum(fg); const b = lum(bg);
      return Number(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toFixed(2));
    });
    check('the descriptions meet the contrast the rest of settings meets', contrast >= 4.5, JSON.stringify(contrast));
    // Settings was closed for the Ctrl+K check above, so open it again.
    await page.click('#btn-settings');
    await page.waitForSelector('#settings[open]');
    await page.click('#settings-tab-shortcuts');
    await sleep(250);
    // Check while the list has layout. A closed dialog reports zero height.
    const cueAtFull = await page.evaluate(() => {
      const list = document.querySelector('#shortcut-list');
      return { height: list.clientHeight, below: list.scrollHeight - list.clientHeight - list.scrollTop,
        hidden: document.querySelector('#shortcut-more').hidden };
    });
    check('at standard height the cue reflects the remaining rows',
      cueAtFull.height > 0 && cueAtFull.hidden === (cueAtFull.below <= 4), JSON.stringify(cueAtFull));
    await page.setViewport({ width: 1200, height: 520 });
    await sleep(300);
    const shortStart = await page.evaluate(() => {
      const list = document.querySelector('#settings-panel-shortcuts .shortcut-list');
      return { hidden: Math.round(list.scrollHeight - list.clientHeight), scrollTop: Math.round(list.scrollTop) };
    });
    check('a short window has more rows than it can show, which is what scrolling is for',
      shortStart.hidden > 0 && shortStart.scrollTop === 0, JSON.stringify(shortStart));

    // Keyboard: the list takes focus, and End reaches the last row.
    await page.focus('#shortcut-list');
    await page.keyboard.press('End');
    await sleep(300);
    const afterEnd = await page.evaluate(() => {
      const list = document.querySelector('#settings-panel-shortcuts .shortcut-list');
      const rows = Array.from(list.querySelectorAll('.shortcut-row'));
      const last = rows[rows.length - 1].getBoundingClientRect();
      const lb = list.getBoundingClientRect();
      return { scrollTop: Math.round(list.scrollTop), lastVisible: last.bottom <= lb.bottom + 1, focused: document.activeElement?.id || '' };
    });
    check('the keyboard reaches the last row in a short window',
      afterEnd.focused === 'shortcut-list' && afterEnd.lastVisible && afterEnd.scrollTop > 0, JSON.stringify(afterEnd));

    // The overflow cue is a sentence, not a gradient: it is there while there is
    // something below the fold and gone when the last row is reached.
    // The rows above left the list scrolled to the bottom, where there is
    // nothing below it; start from the top to see the cue.
    await page.evaluate(() => { document.querySelector('#shortcut-list').scrollTop = 0; });
    await sleep(300);
    const cue = await page.evaluate(() => {
      const c = document.querySelector('#shortcut-more');
      return { hidden: c.hidden, text: c.textContent.trim() };
    });
    check('a short window says there are more shortcuts below',
      cue.hidden === false && /More shortcuts below/.test(cue.text), JSON.stringify(cue));
    await page.evaluate(() => { const l = document.querySelector('#shortcut-list'); l.scrollTop = l.scrollHeight; });
    await sleep(300);
    const cueAtEnd = await page.evaluate(() => {
      const c = document.querySelector('#shortcut-more');
      const list = document.querySelector('#shortcut-list');
      const rows = Array.from(list.querySelectorAll('.shortcut-row'));
      const last = rows[rows.length - 1].getBoundingClientRect();
      const lb = list.getBoundingClientRect();
      return { hidden: c.hidden, lastVisible: last.bottom <= lb.bottom + 1 };
    });
    check('at the bottom the cue is gone and the last row is fully visible',
      cueAtEnd.hidden === true && cueAtEnd.lastVisible, JSON.stringify(cueAtEnd));

    // Wheel: the same list scrolls under the wheel.
    await page.evaluate(() => { document.querySelector('#chatlist'); const l = document.querySelector('#settings-panel-shortcuts .shortcut-list'); l.scrollTop = 0; l.focus(); });
    const before = await page.evaluate(() => Math.round(document.querySelector('#settings-panel-shortcuts .shortcut-list').scrollTop));
    const wheelTarget = await page.$eval('#shortcut-list',list => {
      const r=list.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2};
    });
    await page.mouse.move(wheelTarget.x,wheelTarget.y);
    await page.mouse.wheel({ deltaY: 400 });
    await sleep(300);
    const afterWheel = await page.evaluate(() => Math.round(document.querySelector('#settings-panel-shortcuts .shortcut-list').scrollTop));
    check('the wheel scrolls the list too', afterWheel > before, JSON.stringify({ before, afterWheel }));
    await page.setViewport({ width: 1200, height: 900 });
    await sleep(250);

    // The actual composer sends only to the synthetic local API. Verify
    // absence of POST before each positive and preserve the same draft when
    // changing the visible, labeled setting.
    const setDraft = async (p, value) => p.evaluate(value => {
      const box = document.querySelector('#composer');
      box.value = value; box.focus(); box.setSelectionRange(value.length,value.length);
      box.dispatchEvent(new Event('input',{bubbles:true}));
    },value);
    const draft = p => p.$eval('#composer',el=>el.value);
    const sendCount = () => app.sends.length;
    const waitSend = async (old, text, label) => {
      for (let i=0; i<50 && sendCount()===old; i++) await sleep(50);
      check(label,sendCount()===old+1 && app.sends.at(-1)?.peer==='user:1' && app.sends.at(-1)?.text===text,
        JSON.stringify(app.sends.slice(old)));
    };
    const chord = async (p, modifier, key='Enter') => {
      await p.keyboard.down(modifier); await p.keyboard.press(key); await p.keyboard.up(modifier);
    };
    const settings = async (p, mode) => {
      if (!await p.$eval('#settings',d=>d.open)) await p.click('#btn-settings');
      await p.click('#settings-tab-shortcuts');
      const select = await p.$('#composer-send-key');
      check('visible labeled Send key control', !!select && await p.$eval('#composer-send-key', s =>
        !!s.labels.length && !s.hidden));
      if (!select) throw Error('Send key control unavailable');
      await p.select('#composer-send-key', mode);
      const wire = await p.evaluate(() => ({
        mode:localStorage.getItem(profileKey('uno-composer-send-key')),
        send:document.querySelector('#shortcut-send-keys').textContent.trim(),
        newline:document.querySelector('#shortcut-newline-keys').textContent.trim(),
        title:document.querySelector('#btn-send').title,
      }));
      await p.click('#settings-close');
      return wire;
    };
    await page.click('#settings-close');
    await page.waitForFunction(()=>state.active==='user:1' && !!attachmentTarget());
    await setDraft(page,'plain default');
    let n = sendCount();
    await chord(page,'Control');
    await sleep(150);
    check('default Ctrl+Enter does not send',sendCount()===n && (await draft(page))==='plain default');
    await page.keyboard.press('Enter');
    await waitSend(n,'plain default','default plain Enter actually sends');
    await setDraft(page,':smile'); n=sendCount();
    await page.waitForFunction(()=>!document.querySelector('#shortcode-pop').hidden);
    await page.keyboard.press('Tab');
    check('shortcode Tab picks instead of sending in default',sendCount()===n && !(await draft(page)).includes(':smile'));
    await setDraft(page,'keep draft');
    const mode = await settings(page,'ctrl-enter');
    check('alternate persisted and matching dynamic shortcuts/title',
      mode.mode==='ctrl-enter' && mode.send==='Ctrl + Enter' && mode.newline==='Enter or Shift + Enter' &&
      mode.title==='Send (Ctrl+Enter)',JSON.stringify(mode));
    check('changing setting keeps composer draft',(await draft(page))==='keep draft');
    const scoped = await page.evaluate(()=>{
      const previous=accountView.snapshot;
      accountView.snapshot={...previous,active:'fixture-other-profile'};
      const otherDefault=composerSendMode();
      setComposerSendMode('ctrl-enter');
      const otherSet=composerSendMode();
      localStorage.removeItem(profileKey('uno-composer-send-key'));
      accountView.snapshot=previous;
      return {otherDefault,otherSet,primary:composerSendMode()};
    });
    check('other profile uses own default and primary retains chosen mode',
      scoped.otherDefault==='enter' && scoped.otherSet==='ctrl-enter' && scoped.primary==='ctrl-enter',JSON.stringify(scoped));
    // A confirmed alternate shortcut cannot become plain Enter because
    // storage is inaccessible. Failed writes restore the known selection and
    // show a truthful error. Typing must not read the preference repeatedly.
    await page.evaluate(() => {
      const proto=Storage.prototype;
      window.__prefOriginal={get:proto.getItem,set:proto.setItem};
      window.__prefReads=0;
      proto.getItem=function(key){
        if(key.endsWith('uno-composer-send-key')) { window.__prefReads++; throw Error('read blocked'); }
        return window.__prefOriginal.get.call(this,key);
      };
      proto.setItem=function(key,value){
        if(key.endsWith('uno-composer-send-key')) throw Error('write blocked');
        return window.__prefOriginal.set.call(this,key,value);
      };
    });
    await page.click('#btn-settings');
    await page.click('#settings-tab-shortcuts');
    await page.select('#composer-send-key','enter');
    const failedWrite=await page.evaluate(()=>({
      mode:document.querySelector('#composer-send-key').value,
      note:document.querySelector('#composer-send-key-status').textContent,
      title:document.querySelector('#btn-send').title,
    }));
    check('failed preference write preserves confirmed alternate and truthful status',
      failedWrite.mode==='ctrl-enter' && failedWrite.title==='Send (Ctrl+Enter)' && /could not be saved/.test(failedWrite.note),
      JSON.stringify(failedWrite));
    await page.click('#settings-close');
    await setDraft(page,'storage unavailable');
    n=sendCount();
    await page.keyboard.press('Enter');
    await page.keyboard.type('still draft');
    check('inaccessible storage never changes confirmed alternate into plain send',
      sendCount()===n && (await draft(page))==='storage unavailable\nstill draft' &&
      await page.evaluate(()=>window.__prefReads)===0);
    await chord(page,'Control');
    await waitSend(n,'storage unavailable\nstill draft','confirmed alternate still sends with Ctrl despite storage failure');
    await page.evaluate(()=>{
      Storage.prototype.getItem=window.__prefOriginal.get;
      Storage.prototype.setItem=window.__prefOriginal.set;
    });
    await setDraft(page,'keep draft');
    await page.focus('#composer');
    await page.keyboard.press('End');
    n=sendCount();
    await page.keyboard.press('Enter');
    await page.keyboard.type('next');
    await chord(page,'Shift');
    await page.keyboard.type('last');
    check('alternate Enter and Shift+Enter insert actual newlines', (await draft(page))==='keep draft\nnext\nlast' && sendCount()===n);
    await chord(page,'Control');
    await waitSend(n,'keep draft\nnext\nlast','alternate Ctrl+Enter actually sends multiline');
    await setDraft(page,'guarded');
    n=sendCount();
    for (const flags of [{isComposing:true},{keyCode:229},{repeat:true},{altKey:true},{metaKey:true},{ctrlKey:true,altKey:true}]) {
      await page.evaluate(flags => {
        const e=new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true,cancelable:true,...flags});
        if(flags.keyCode) Object.defineProperty(e,'keyCode',{value:flags.keyCode});
        document.querySelector('#composer').dispatchEvent(e);
      },flags);
    }
    await sleep(100);
    check('alternate IME repeat Alt Meta AltGr chords never send',sendCount()===n && (await draft(page))==='guarded');
    await setDraft(page,':smile');
    await page.waitForFunction(()=>!document.querySelector('#shortcode-pop').hidden);
    await page.keyboard.press('Enter');
    check('shortcode Enter picks instead of sending in alternate',sendCount()===n && !(await draft(page)).includes(':smile'));
    await setDraft(page,'formatted');
    await page.evaluate(()=>document.querySelector('#composer').select());
    await chord(page,'Control','b');
    await chord(page,'Control');
    await waitSend(n,'formatted','formatting remains on alternate send route');
    check('formatted send has entities',Array.isArray(app.sends.at(-1)?.entities) && app.sends.at(-1).entities.length>0);
    await page.reload({waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>state.active==='user:1' && !!attachmentTarget());
    await setDraft(page,'after reload'); n=sendCount();
    await page.keyboard.press('Enter');
    await sleep(100);
    check('alternate persists over reload',sendCount()===n && (await draft(page))==='after reload\n');
    await page.click('#btn-send');
    await waitSend(n,'after reload','explicit Send button unaffected');
    await page.evaluate(()=>localStorage.setItem(profileKey('uno-composer-send-key'),'invalid'));
    await page.reload({waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>state.active==='user:1' && !!attachmentTarget());
    await setDraft(page,'fallback'); n=sendCount();
    await page.keyboard.press('Enter');
    await waitSend(n,'fallback','malformed preference falls back to Enter');
    await page.evaluate(()=>localStorage.removeItem(profileKey('uno-composer-send-key')));

    // Unknown at launch: don't guess a send key. An explicit button works
    // throughout; choosing a key is the deliberate recovery path.
    const unknown = await browser.newPage();
    unknown.setDefaultTimeout(8000);
    await unknown.evaluateOnNewDocument(() => {
      const proto=Storage.prototype, get=proto.getItem, set=proto.setItem;
      window.__prefBlocked=true; window.__unknownReads=0;
      proto.getItem=function(key){
        if(key.endsWith('uno-composer-send-key')) { window.__unknownReads++; if(window.__prefBlocked) throw Error('read blocked'); }
        return get.call(this,key);
      };
      proto.setItem=function(key,value){
        if(key.endsWith('uno-composer-send-key') && window.__prefBlocked) throw Error('write blocked');
        return set.call(this,key,value);
      };
    });
    await unknown.goto(`http://127.0.0.1:${port}/#peer=user:1`,{waitUntil:'domcontentloaded'});
    await unknown.waitForFunction(()=>state.active==='user:1' && !!attachmentTarget());
    await setDraft(unknown,'unknown mode');
    n=sendCount();
    await unknown.keyboard.press('Enter');
    await chord(unknown,'Control');
    check('unknown initial read never sends via either shortcut',
      sendCount()===n && (await draft(unknown))==='unknown mode\n' &&
      await unknown.$eval('#btn-send',b=>b.title)==='Send message' &&
      await unknown.evaluate(()=>window.__unknownReads)===1);
    await unknown.click('#btn-send');
    await waitSend(n,'unknown mode','explicit Send button works with unknown preference');
    await unknown.click('#btn-settings');
    await unknown.click('#settings-tab-shortcuts');
    const unknownUi=()=>unknown.evaluate(()=>({
      mode:document.querySelector('#composer-send-key').value,
      note:document.querySelector('#composer-send-key-status').textContent,
      keys:document.querySelector('#shortcut-send-keys').textContent,
    }));
    const unknownBefore=await unknownUi();
    check('unknown preference advertises button, not an assumed shortcut',
      unknownBefore.mode==='' && unknownBefore.keys==='Send button' && /could not be read/.test(unknownBefore.note));
    await unknown.select('#composer-send-key','ctrl-enter');
    const unknownFailed=await unknownUi();
    check('unknown failed save stays unselected and reports failure',unknownFailed.mode==='' &&
      /could not be saved/.test(unknownFailed.note));
    await unknown.evaluate(()=>window.__prefBlocked=false);
    await unknown.select('#composer-send-key','ctrl-enter');
    const recovered=await unknownUi();
    check('explicit successful choice recovers unknown preference',
      recovered.mode==='ctrl-enter' && recovered.note==='' && recovered.keys==='Ctrl + Enter');
    await unknown.click('#settings-close');
    await setDraft(unknown,'recovered'); n=sendCount();
    await chord(unknown,'Control');
    await waitSend(n,'recovered','recovered Ctrl+Enter actually sends');
    await unknown.evaluate(()=>localStorage.removeItem(profileKey('uno-composer-send-key')));
    await unknown.close();

    // The page has to be usable in Arabic too: translated, and mirrored.
    const arabic = await browser.newPage();
    arabic.setDefaultTimeout(8000);
    await arabic.evaluateOnNewDocument(() => localStorage.setItem('uno-lang', 'ar'));
    await arabic.goto(`http://127.0.0.1:${port}/#peer=user:1`, { waitUntil: 'domcontentloaded' });
    await arabic.waitForSelector('#chatlist .row[data-peer]');
    await sleep(700);
    await arabic.click('#btn-settings');
    await arabic.waitForSelector('#settings[open]');
    await arabic.click('#settings-tab-shortcuts');
    await sleep(300);
    const ar = await arabic.evaluate(() => {
      const card = document.querySelector('#settings-panel-shortcuts');
      const rows = Array.from(card?.querySelectorAll('.shortcut-row') || []);
      const text = (card?.textContent || '');
      return {
        dir: document.documentElement.dir,
        lang: document.documentElement.lang,
        rows: rows.length,
        translatedTitle: text.includes('اختصارات لوحة المفاتيح'),
        stillEnglish: /Search all chats|Start a new line instead of sending|Clear formatting|Rotate left in the photo viewer/.test(text),
        firstRowWhat: rows[0]?.querySelector('dd')?.textContent?.trim() || '',
      };
    });
    check('in Arabic the page is translated, not left in English',
      ar.translatedTitle && !ar.stillEnglish, JSON.stringify(ar));
    check('in Arabic the page is mirrored right to left', ar.dir === 'rtl' && ar.lang === 'ar', JSON.stringify(ar));
    check('in Arabic the rows are still all there', ar.rows === 28, JSON.stringify(ar.rows));
    const arMode=await settings(arabic,'ctrl-enter');
    check('Arabic alternate keys/title localized',arMode.send==='Ctrl + Enter' && arMode.newline.includes('أو') &&
      arMode.title==='إرسال (Ctrl+Enter)',JSON.stringify(arMode));
    await setDraft(arabic,'رسالة');
    n=sendCount();
    await arabic.keyboard.press('Enter');
    check('Arabic alternate plain Enter keeps draft',sendCount()===n && (await draft(arabic))==='رسالة\n');
    await chord(arabic,'Control');
    await waitSend(n,'رسالة','Arabic alternate Ctrl+Enter sends');
    await arabic.close();

    check('no page errors', errors.length === 0, errors.join(' | '));
  } finally {
    await browser.close();
    app.server.close();
    const failed = results.filter((r) => !r.ok);
    for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ' :: ' + r.detail : ''}`);
    console.log(`\n${results.length - failed.length}/${results.length} passed`);
    if (failed.length) process.exitCode = 1;
  }
})();
