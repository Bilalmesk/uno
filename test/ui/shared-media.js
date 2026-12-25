require('./shared-media-work');
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');
const { overflow } = require('./overflow');
const url = process.argv[2] || 'http://127.0.0.1:8907/#peer=user:1';
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOw+HAAAANMAemiXWJ7AAAAAElFTkSuQmCC';
const item = '#shared-media-results [data-media-id]';
const tile = id => `#shared-media-results [data-media-id="${id}"]`;

async function run(browser, lang) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  const outer = [];
  page.on('request', request => {
    const target = new URL(request.url());
    if (target.hostname === 'example.invalid') outer.push(request.url());
  });
  try {
    await page.setViewport({ width: lang === 'ar' ? 380 : 1366, height: 768 });
    await page.evaluateOnNewDocument((lang, png) => {
      localStorage.setItem('uno-lang', lang);
      const original = window.fetch.bind(window);
      window.sharedMediaRequests = [];
      window.finishSharedThumb = null;
      window.fetch = (input, options) => {
        const u = new URL(typeof input === 'string' ? input : input.url, location.origin);
        const id = Number(u.searchParams.get('id'));
        if (u.pathname === '/api/read' || u.pathname === '/api/read-partial' || u.pathname === '/api/messages') {
          window.sharedMediaRequests.push(u.pathname);
        }
        if (u.pathname === '/api/play' && id >= 7000) {
          window.sharedMediaRequests.push('play:' + id);
          return Promise.resolve(Response.json({}));
        }
        if (u.pathname === '/api/media-b64' && id >= 7000) {
          window.sharedMediaRequests.push('media:' + id + ':' + (u.searchParams.get('thumb') || 'full'));
          if (id === 7020) {
            return new Promise(resolve => { window.finishSharedThumb = () => resolve(Response.json({ mime: 'image/png', data: png })); });
          }
          return Promise.resolve(Response.json({ mime: 'image/png', data: png }));
        }
        return original(input, options);
      };
    }, lang, png);
    await page.goto(url, { waitUntil: 'networkidle2' });
    await page.waitForSelector('#chat-pane:not([hidden]) .msg');
    await page.evaluate(() => {
      const stamp = (month, day) => Math.floor(new Date(2026, month - 1, day, 12).getTime() / 1000);
      const msg = (id, text, type = '', info = {}, extra = {}) => ({
        msg_id: id, peer_key: state.active, sender_key: 'user:1', out: false, ts: stamp(12, 18),
        text, media_kind: type, media_json: JSON.stringify(info), entities: '[]', noforwards: 'allowed', ...extra,
      });
      const loaded = [
        msg(7001, 'November photo', 'photo', { w: 640, h: 480 }, { ts: stamp(11, 12), photo_revision: '1' }),
        msg(7002, 'Protected picture', 'photo', { w: 640, h: 480 }, { noforwards: 'protected' }),
        msg(7003, 'Expired picture', 'photo', { missing: true }),
        msg(7004, 'December photo', 'photo', { w: 640, h: 480 }, { photo_revision: '1' }),
        msg(7005, 'Paused footage', 'video', { duration: 42 }), // no thumbnail advertised
        msg(7006, '', 'file', { name: 'Fixture.pdf', size: 1200 }),
        msg(7007, 'https://example.invalid/plain', '', {}, { entities: '[{"t":"url","o":0,"l":29}]' }),
        msg(7008, 'https://example.invalid/secret', 'page', { url: 'https://example.invalid/secret' },
          { entities: '[{"t":"url","o":0,"l":30},{"t":"spoiler","o":0,"l":30}]' }),
        msg(7009, 'Different chat', 'photo', { w: 640, h: 480 }, { peer_key: 'user:999' }),
        msg(7010, 'Protected footage', 'video', { duration: 6, thumb_type: 's' }, { noforwards: 'protected' }),
        msg(7011, '', 'file', { name: 'Protected.pdf', size: 100 }, { noforwards: 'protected' }),
        msg(7020, 'Pending photo', 'photo', { w: 640, h: 480 }, { photo_revision: '1' }),
        msg(7021, 'Unknown picture', 'photo', { w: 640, h: 480 }, { noforwards: 'unknown' }),
        msg(7022, 'Legacy false photo', 'photo', { w: 640, h: 480 }, { noforwards: false }),
        msg(7023, 'Missing protection photo', 'photo', { w: 640, h: 480 }, { noforwards: undefined }),
        msg(7024, 'Unknown footage', 'video', { duration: 6, thumb_type: 's' }, { noforwards: 'unknown' }),
        msg(7025, '', 'file', { name: 'Unknown.pdf', size: 100 }, { noforwards: 'unknown' }),
        msg(7026, 'https://example.invalid/plain', '', {}, { noforwards: 'protected', entities: '[{"t":"url","o":0,"l":29}]' }),
        msg(7027, 'https://example.invalid/plain', '', {}, { noforwards: 'unknown', entities: '[{"t":"url","o":0,"l":29}]' }),
        msg(7028, 'Malformed protection picture', 'photo', { w: 640, h: 480 }, { noforwards: 'unexpected' }),
        msg(7029, 'Legacy protected picture', 'photo', { w: 640, h: 480 }, { noforwards: true }),
        msg(7030, 'https://example.invalid/plain', 'page', { url: 'https://example.invalid/plain' },
          { entities: '[{"t":"spoiler","o":0,"l":999}]' }),
        msg(7031, 'https://example.invalid/plain', '', {},
          { entities: '[{"t":"url","o":0,"l":29},{"t":"spoiler","o":-1,"l":29}]' }),
        msg(7032, 'https://example.invalid/plain', 'page', { url: 'https://example.invalid/plain' },
          { entities: '[null]' }),
        msg(7033, 'https://example.invalid/plain', 'page', { url: 'https://example.invalid/plain' },
          { entities: false }),
        msg(7034, 'https://example.invalid/plain', '', {},
          { entities: '[{"t":"url","o":0,"l":29},{"t":"bold","o":-1,"l":29}]' }),
        msg(7035, 'Card without entities', 'page', { url: 'https://example.invalid/card' }),
        msg(7036, 'https://example.invalid/plain', 'page', { url: 'https://example.invalid/plain' },
          { entities: '[{"t":"SPOILER","o":-1,"l":29}]' }),
        msg(7037, 'https://example.invalid/plain', '', {},
          { entities: '[{"t":"url","o":0,"l":29},{"t":"unrecognized","o":0,"l":29}]' }),
        msg(7038, 'https://example.invalid/plain', '', {},
          { entities: '[{"t":"url","o":0,"l":29},{"t":"unknown","o":0,"l":29}]' }),
      ];
      // The media above is loaded but outside the initially displayed history
      // window. Its thumbnail can only come from the drawer in this fixture.
      for (let i = 0; i < 110; i++) {
        loaded.push(msg(7100 + i, ('Tracked reading line ' + i + ' with wrapping words. ').repeat(9)));
      }
      state.messages = loaded;
      state.historyBefore = 0;
      state.hasMore = false;
      renderMessages(24);
      const history = document.querySelector('#messages');
      history.scrollTop = 900;
    });
    await page.waitForFunction(() => document.querySelector('#messages').scrollTop > 600);
    await new Promise(r => setTimeout(r, 300));
    const trace = () => page.evaluate(() => [...window.sharedMediaRequests]);
    const noNavigationReads = list => list.filter(x => ['/api/read', '/api/read-partial', '/api/messages'].includes(x));
    const original = await trace();
    assert.equal(original.filter(x => x.startsWith('media:')).length, 0, 'main chat does not request drawer thumbnails');
    const anchor = await page.evaluate(() => visibleMessageAnchors(document.querySelector('#messages'))[0]);
    assert.ok(anchor);
    await page.click('#btn-shared-media');
    await page.waitForSelector(tile(7004));
    assert.equal(await page.$eval('#chat', e => e.dataset.sharedMedia), lang === 'ar' ? 'overlay' : 'side');
    assert.equal(await page.$eval('#shared-media', e => Math.round(e.getBoundingClientRect().width)), 320);
    assert.equal(await page.$eval('#shared-media-title', e => e.textContent), lang === 'ar' ? 'الوسائط المشتركة' : 'Shared media');
    assert.equal(await page.$eval('#shared-media-photos', e => e === document.activeElement), true, 'drawer starts on Photos tab');
    assert.deepEqual(await page.$$eval(item, rows => rows.map(e => Number(e.dataset.mediaId))), [7020, 7005, 7004, 7001]);
    assert.equal(await page.$$eval('#shared-media-results .shared-media-month', e => e.length), 2);
    assert.equal(await page.$eval(tile(7005) + ' .shared-media-duration', e => e.textContent), '0:42');
    assert.ok(!(await trace()).some(x => x.startsWith('play:')), 'opening drawer does not start video');
    await page.waitForFunction(() => typeof window.finishSharedThumb === 'function');
    await page.waitForFunction(() => !document.querySelector('#shared-media-results [data-media-id="7004"] img').hidden);
    assert.ok((await trace()).includes('media:7004:1'));
    assert.ok(!(await trace()).some(x => x.startsWith('media:7002:') || x.startsWith('media:7003:') ||
      x.startsWith('media:7005:') || x.startsWith('media:7009:') || x.startsWith('media:7010:') ||
      /^media:702[1-9]:/.test(x)), 'protected, unknown, malformed, legacy, missing, unadvertised and foreign thumbnails stay out');
    await page.click(tile(7004));
    await page.waitForSelector('#viewer[open]');
    await page.click('#viewer-close');
    await page.waitForFunction(() => document.activeElement.dataset.mediaId === '7004');
    await page.click(tile(7005));
    await page.waitForSelector('#player[open]');
    assert.ok((await trace()).includes('play:7005'), 'Play button opens canonical video player');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#player').open);
    await page.click('#shared-media-photos');
    await page.keyboard.press(lang === 'ar' ? 'ArrowLeft' : 'ArrowRight');
    await page.waitForSelector(tile(7006));
    assert.deepEqual(await page.$$eval(item, rows => rows.map(e => Number(e.dataset.mediaId))), [7006]);
    assert.equal(await page.$eval(tile(7006) + ' .shared-media-item-label', e => e.textContent), 'Fixture.pdf');
    await page.keyboard.press(lang === 'ar' ? 'ArrowLeft' : 'ArrowRight');
    await page.waitForSelector(tile(7007));
    assert.deepEqual(await page.$$eval(item, rows => rows.map(e => Number(e.dataset.mediaId))), [7038, 7035, 7034, 7007], 'valid visible links and ordinary styling remain; malformed concealment is withheld');
    assert.deepEqual(outer, [], 'identifying links does not fetch them');
    await page.keyboard.press('Escape');
    assert.equal(await page.$eval('#shared-media', el => el.hidden), true);
    assert.equal(await page.$eval('#btn-shared-media', el => el === document.activeElement), true);
    const difference = await page.evaluate(anchor => Math.abs(
      document.querySelector('#messages [data-id="' + anchor.id + '"]').getBoundingClientRect().top - anchor.top), anchor);
    assert.ok(difference <= 2, 'same reading anchor after drawer closes: ' + difference);
    assert.deepEqual(noNavigationReads(await trace()), noNavigationReads(original), 'drawer layout triggers no fetch or read receipt');
    if (lang === 'ar') {
      const chat = await overflow(page, '#chat');
      assert.equal(chat.horizontal, false, JSON.stringify(chat));
      await page.click('#btn-shared-media');
      await page.waitForSelector(tile(7020));
      await page.evaluate(() => {
        void openPeer('user:2');
        window.finishSharedThumb?.();
      });
      await page.waitForFunction(() => state.active === 'user:2' && document.querySelector('#shared-media').hidden);
      assert.equal(await page.$$eval(item, rows => rows.length), 0, 'late reply cannot repopulate the drawer after peer switch');
      assert.deepEqual(errors, [], 'no browser script errors in Arabic overlay');
      return;
    }
    await page.click('#btn-shared-media');
    await page.waitForSelector(tile(7020));
    await page.evaluate(() => {
      const next = { ...state.status, self: { ...state.status.self, id: 8499 } };
      handleEvent('state', next);
      window.finishSharedThumb?.();
    });
    await page.waitForFunction(() => document.querySelector('#shared-media').hidden);
    assert.equal(await page.$$eval(item, rows => rows.length), 0, 'late reply cannot repopulate the drawer after account switch');
    assert.deepEqual(errors, [], 'no browser script errors');
  } finally {
    await page.close();
  }
}

(async () => {
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  try {
    await run(browser, 'en');
    await run(browser, 'ar');
    console.log('ok Shared media: side/overlay, photos/files/links, safe lazy thumbnails, focus and reading anchor, EN/AR');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
