const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'],
  });
  try {
    const base = process.argv[2];
    for (const lang of ['en', 'ar']) await testVideoMenu(browser, base, lang);
    await testBrowserMenu(browser, base);
    console.log('Video message actions: native save only, English and compact Arabic, protected refusal, no stale or duplicate save, and native browser/player menus preserved.');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });

async function testBrowserMenu(browser, base) {
  const page = await browser.newPage();
  try {
    await page.goto(base + '#peer=user:1', {waitUntil:'networkidle2'});
    const row = '.msg[data-id="412"]';
    const preview = row + ' .play.video';
    const menu = '#message-menu';
    await page.waitForSelector(preview, {visible:true});
    await page.$eval(preview, el => el.scrollIntoView({block:'center'}));
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.click(preview, {button:'right'});
    assert.equal(await page.$eval(menu, el => el.hidden), true);
    await page.focus(row + ' .msg-more');
    await page.keyboard.down('Shift');
    await page.keyboard.press('F10');
    await page.keyboard.up('Shift');
    await page.waitForSelector(menu, {visible:true});
    assert.equal(await page.$(menu + ' [data-message-menu-action="download"]'), null, 'the browser never offers a native save');
  } finally { await page.close(); }
}

async function testVideoMenu(browser, base, lang) {
  const page = await browser.newPage();
  await page.setViewport({width:lang === 'ar' ? 510 : 980, height:780});
  await page.evaluateOnNewDocument(lang => {
    const scope = 'a'.repeat(32);
    localStorage.setItem('uno-lang', lang);
    window.videoMenuRequests = [];
    window.finishVideoSave = [];
    const alice = {key:'user:1', kind:'user', title:'Synthetic peer'};
    const peer = alice.key;
    const makeVideo = (id, extra={}) => ({peer_key:peer, msg_id:id, ts:100+id,
      media_kind:'video', media_json:'{"name":"fixture.webm","duration":8}', out:true, ...extra});
    window.ipc = {postMessage(raw) {
      const req = JSON.parse(raw);
      const respond = (body, status=200) => queueMicrotask(() => window.__unoReply(req.id, status, body, req.account_scope));
      if (req.path === '/api/accounts/bootstrap') return respond({active:'primary',scope,profiles:[{id:'primary',label:'Synthetic'}]});
      if (req.path === '/api/state') return respond({state:'ready',self:{id:90},configured:true});
      if (req.path === '/api/dialogs') return respond({dialogs:[{peer:alice,dialog:{peer_key:peer,order_ts:9}}]});
      if (req.path.startsWith('/api/messages')) return respond({messages:[
        makeVideo(11, {ttl:60}), makeVideo(12),
        makeVideo(13, {media_kind:'round'}), makeVideo(14, {deleted:true}), makeVideo(15, {text:'Synthetic caption'}),
      ]});
      if (req.path === '/api/video/save' || req.path.startsWith('/api/play?') || req.path.startsWith('/api/media')) window.videoMenuRequests.push(req);
      if (req.path === '/api/video/save') return window.finishVideoSave.push(respond);
      return respond({});
    }};
  }, lang);
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  try {
    await page.goto(base + '#peer=user:1', {waitUntil:'networkidle2'});
    const menu = '#message-menu';
    const action = menu + ' [data-message-menu-action="download"]';
    const row = id => '.msg[data-id="' + id + '"]';
    const poster = id => row(id) + ' .play.video';
    const scrollTo = async selector => {
      await page.$eval(selector, el => el.scrollIntoView({block:'center'}));
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    };
    const menuHidden = () => page.$eval(menu, el => el.hidden);
    await page.waitForSelector(poster(12), {visible:true});
    const initial = await page.evaluate(() => window.videoMenuRequests.length);

    for (const id of [11,13,14]) {
      await scrollTo(poster(id));
      await page.click(poster(id), {button:'right'});
      assert.equal(await menuHidden(), true, 'unavailable media keeps its native context menu: ' + id);
      assert.equal(await page.$(row(id) + ' [data-video-save]'), null);
    }
    await scrollTo(poster(15));
    await page.click(poster(15), {button:'right'});
    await page.waitForSelector(action, {visible:true});
    assert.equal(await page.$(menu + ' [data-message-menu-action="copy"]'), null, 'do not add a media-caption clipboard action');
    // A media message's text is its caption: Telegram edits it through the
    // same messages.editMessage call, so an own caption offers Edit.
    assert.notEqual(await page.$(menu + ' [data-message-menu-action="edit"]'), null, 'an own media caption offers Edit');
    await page.keyboard.press('Escape');

    await scrollTo(poster(12));
    await page.click(poster(12), {button:'right'});
    await page.waitForSelector(action, {visible:true});
    assert.match(await page.$eval(action, el => el.textContent), lang === 'ar' ? /تنزيل الفيديو…/ : /^Download video…$/);
    assert.equal(await page.$eval(menu, el => {
      const r = el.getBoundingClientRect();
      return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
    }), true, 'menu fits the viewport');
    await page.waitForFunction(() => document.activeElement.dataset.messageMenuAction === 'reply');
    await page.keyboard.press('Escape');
    assert.equal(await page.$eval(poster(12), el => document.activeElement === el), true);
    await page.keyboard.down('Shift');
    await page.keyboard.press('F10');
    await page.keyboard.up('Shift');
    await page.waitForSelector(action, {visible:true});
    await page.waitForFunction(() => document.activeElement.dataset.messageMenuAction === 'reply');
    assert.equal(await page.evaluate(() => window.videoMenuRequests.length), initial, 'opening a poster menu has no side effect');
    await page.$eval(action, el => el.click());
    assert.equal(await page.evaluate(() => window.videoMenuRequests.length), initial, 'script does not activate Download');
    await page.focus(action);
    await page.keyboard.press('Enter');
    await page.waitForFunction(n => window.videoMenuRequests.length === n + 1, {}, initial);
    assert.deepEqual(await page.evaluate(() => {
      const request = window.videoMenuRequests.at(-1);
      return [request.path, request.account_scope, request.body, request.picked_video];
    }), ['/api/video/save', 'a'.repeat(32), {peer:'user:1',msg_id:12,format:'webm'}, null]);
    // No new menu action while the native picker is outstanding.
    await page.click(poster(12), {button:'right'});
    assert.equal(await menuHidden(), true);
    await page.evaluate(() => window.finishVideoSave.shift()({cancelled:true}));
    await page.waitForFunction(() => videoSaves.size === 0);
    assert.equal(await page.evaluate(() => window.videoMenuRequests.length), initial + 1);

    const more = row(12) + ' .msg-more';
    const openMore = async () => {
      await scrollTo(more);
      await page.focus(more);
      await page.keyboard.press('Enter');
      await page.waitForSelector(action, {visible:true});
      await page.waitForFunction(() => document.activeElement.dataset.messageMenuAction === 'reply');
    };
    await openMore();
    await page.evaluate(() => { state.messages.find(m => m.msg_id === 12).media_json = '{"name":"replacement.mp4"}'; });
    await page.click(action);
    assert.equal(await page.evaluate(() => window.videoMenuRequests.length), initial + 1, 'stale media revision cannot download');
    await openMore();
    await page.evaluate(() => { state.chatLoad++; });
    await page.click(action);
    assert.equal(await page.evaluate(() => window.videoMenuRequests.length), initial + 1, 'stale chat load cannot download');
    await openMore();
    await page.evaluate(() => {accountView.snapshot = {...accountView.snapshot,scope:'b'.repeat(32)};});
    await page.click(action);
    assert.equal(await page.evaluate(() => window.videoMenuRequests.length), initial + 1, 'stale profile cannot request native download');
    await page.evaluate(() => {accountView.snapshot = {...accountView.snapshot,scope:'a'.repeat(32)};});

    await openMore();
    await page.click(action);
    await page.waitForFunction(n => window.videoMenuRequests.length === n + 2, {}, initial);
    await page.evaluate(() => window.finishVideoSave.shift()({error: 'Telegram does not allow saving this video.'}, 403));
    await page.waitForFunction(() => videoSaves.size === 0);
    assert.equal(await page.evaluate(() => window.videoMenuRequests.length), initial + 2, 'native protection refusal does not fall back to playback or browser downloads');

    // Replace only the preview with a real player, without network media. Its
    // native right-click stays available even though the row has a save button.
    const player = row(12) + ' video';
    await page.$eval(poster(12), el => {
      const player = document.createElement('video');
      player.controls = true;
      player.width = 180;
      player.height = 100;
      player.muted = true;
      player.autoplay = true;
      player.playsInline = true;
      player.src = URL.createObjectURL(new Blob([new Uint8Array(0)], {type:'video/mp4'}));
      el.replaceWith(player);
      window.__player = player;
      window.addEventListener('contextmenu', e => { window.nativeVideoMenu = !e.defaultPrevented; }, {once:true});
    });
    await scrollTo(player);
    const before = await page.evaluate(() => ({ controls: window.__player.controls, paused: window.__player.paused }));
    await page.click(player, {button:'right'});
    // The engine's menus are off, and this menu deliberately offers the player
    // nothing: saving a video is a copy, and the cache does not keep Telegram's
    // protection flag, so the app cannot tell a protected video from any other.
    // Withheld until the flag is stored; the message's own Download still exists.
    assert.equal(await page.evaluate(() => window.nativeVideoMenu), true,
      'the player is left to the engine rather than given a menu that could copy it');
    assert.equal(await page.$eval('#surface-menu', el => el.hidden), true,
      'no app menu opens on a playing video');
    assert.equal(await page.$('#surface-menu [data-surface-action="save"]'), null,
      'and nothing offers to save it');
    // Answering the right-click must not cost the player its controls, and must
    // not pause what is playing.
    assert.deepEqual(await page.evaluate(() => ({ controls: window.__player.controls, paused: window.__player.paused })),
      before, 'the player keeps its controls and its play state');
    await page.keyboard.press('Escape');
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}
