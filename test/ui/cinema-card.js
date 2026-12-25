const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// Two synthetic colors distinguish the top and bottom of the preview. No
// private reference image, remote history or download is needed by this test.
const preview = 'iVBORw0KGgoAAAANSUhEUgAAAAwAAAAYCAIAAABBUIs9AAAAHUlEQVR4nGOQdNtCEDGMKhqUirZ4SxJEo4oGpSIAJe04QD3PIqIAAAAASUVORK5CYII=';
const media = { kind: 'photo', w: 240, h: 480 };
const cases = [
  { id: 109, info: media, flags: { out: true,
    inline_buttons: JSON.stringify([[{ text: 'Details', url: 'https://example.org' }]]) } },
  { id: 108, info: media, flags: { noforwards: 'protected' } },
  { id: 107, info: media, flags: { ttl: true } },
  { id: 106, info: { ...media, grouped_id: '5001' } },
  { id: 105, info: { ...media, grouped_id: '5001' } },
  { id: 104, info: { kind: 'photo' } },
  { id: 103, info: { kind: 'photo', w: 600, h: 400 } },
  { id: 102, info: media, text: '' },
  { id: 101, info: { ...media, missing: true } },
];
const caption = 'تعليق تجريبي · Example caption ' + 'detail_without_word_break_'.repeat(9);
const target = '.msg[data-id="109"]';

async function testPage(browser, lang, width) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  try {
    await page.setViewport({ width, height: 860 });
    await page.evaluateOnNewDocument((lang, cases, caption, preview) => {
      localStorage.setItem('uno-lang', lang);
      const peer = { key: 'user:1', kind: 'user', title: 'Fixture conversation' };
      const scope = 'a'.repeat(32);
      const messages = cases.map(({ id, info, flags, text }) => ({
        peer_key: peer.key, sender_key: peer.key, msg_id: id, ts: 1700000000 + id * 60,
        text: text ?? caption, media_kind: 'photo', media_json: JSON.stringify(info), ...flags,
      })).reverse();
      window.cinemaRequests = [];
      window.ipc = { postMessage(raw) {
        const req = JSON.parse(raw);
        const url = new URL(req.path, location.href);
        const answer = body => queueMicrotask(() => window.__unoReply(req.id, 200, body, req.account_scope));
        if (url.pathname === '/api/accounts/bootstrap') return answer({ active: 'primary', scope, profiles: [{ id: 'primary', label: 'Primary fixture' }] });
        if (url.pathname === '/api/state') return answer({ state: 'ready', self: { id: 90 }, configured: true });
        if (url.pathname === '/api/dialogs') return answer({ dialogs: [{ peer, dialog: { peer_key: peer.key } }] });
        if (url.pathname === '/api/messages') return answer({ messages, read_inbox: 109 });
        if (/^\/api\/(media|download|play)/.test(url.pathname)) {
          window.cinemaRequests.push(req.path);
          if (url.pathname === '/api/media-b64') return answer({ mime: 'image/png', data: preview });
        }
        return answer({});
      } };
    }, lang, cases, caption, preview);
    await page.goto(process.argv[2], { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#chatlist [data-peer="user:1"]');
    await page.evaluate(() => openPeer('user:1'));
    await page.waitForSelector(target + ' .cinema-photo');
    assert.equal(await page.$eval('html', el => el.dir), lang === 'ar' ? 'rtl' : 'ltr');
    assert.deepEqual(await page.$$eval('.msg:has(.cinema-photo)', els => els.map(el => Number(el.dataset.id))), [109],
      'protected, expiring, grouped, missing, unknown-size, landscape and captionless photos must retain their old layout');
    assert.equal(await page.$eval(target + ' .body', el => el.textContent), caption);
    assert.equal(await page.$$eval(target + ' .meta', els => els.length), 1, 'preserve one timestamp');
    assert.ok(await page.$(target + ' .inline-keyboard'), 'photo also carries a bot keyboard');
    await page.$eval(target, el => el.scrollIntoView({ block: 'center' }));

    async function geometry() {
      return page.$eval(target, row => {
        const box = el => {
          const r = el.getBoundingClientRect();
          return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom };
        };
        const card = row.querySelector('.cinema-photo');
        const layout = row.querySelector('.cinema-photo-layout');
        const image = row.querySelector('.shot img');
        const data = {
          clock: box(row.querySelector('.shot-time')),
          background: getComputedStyle(row.querySelector('.shot-time')).backgroundColor,
          card: box(card), shot: box(row.querySelector('.shot')), copy: box(row.querySelector('.cinema-photo-copy')),
          bubble: box(row.querySelector('.bubble')), reading: box(document.querySelector('#messages')),
          fit: getComputedStyle(image).objectFit, columns: getComputedStyle(layout).gridTemplateColumns,
          directParts: layout.children.length,
        };
        return data;
      });
    }
    function checkClock(g) {
      const end = lang === 'ar' ? g.clock.x - g.shot.x : g.shot.right - g.clock.right;
      assert.ok(Math.abs(end - 8) < 1 && Math.abs(g.shot.bottom - g.clock.bottom - 6) < 1,
        'one clock stays in the lower trailing corner of the photo');
      assert.notEqual(g.background, 'rgba(0, 0, 0, 0)', 'outgoing clocks have a backing over the photo');
    }
    function stacked(g) {
      checkClock(g);
      assert.ok(g.copy.y >= g.shot.bottom - 1, 'caption stacks below the fully visible portrait');
      assert.ok(g.card.w < 640, 'stacked example really has under 640px of card space');
      assert.ok(Math.abs((g.shot.x + g.shot.w / 2) - (g.card.x + g.card.w / 2)) <= 1, 'stacked poster is centered');
    }
    function split(g) {
      checkClock(g);
      assert.ok(g.card.w >= 640, 'split example really has at least 640px of card space');
      assert.ok(Math.abs(g.copy.y - g.shot.y) <= 1, 'caption sits beside the portrait');
      assert.ok(lang === 'ar' ? g.shot.x >= g.copy.right - 1 : g.copy.x >= g.shot.right - 1, 'poster follows inline-start');
      const share = g.shot.w / (g.shot.w + g.copy.w);
      assert.ok(Math.abs(share - 0.42) < 0.01, 'portrait occupies about 42% of the columns');
    }
    let rendered = await geometry();
    assert.equal(rendered.fit, 'contain', 'do not crop a poster regardless of its source ratio');
    assert.equal(rendered.directParts, 2);
    assert.ok(rendered.bubble.x >= rendered.reading.x - 1 && rendered.bubble.right <= rendered.reading.right + 1,
      'the bubble stays within its reading pane');
    assert.ok(rendered.copy.right <= rendered.card.right + 1 && rendered.copy.x >= rendered.card.x - 1,
      'a long mixed-direction caption stays within the card');
    if (width > 800) {
      split(rendered);
      const card = target + ' .cinema-photo';
      await page.$eval(card, el => { el.style.inlineSize = '639px'; });
      stacked(await geometry());
      await page.$eval(card, el => { el.style.inlineSize = '640px'; });
      split(await geometry());
      await page.$eval(card, el => { el.style.inlineSize = ''; });
      // The window is still wide; only the actual space taken by the sidebar
      // and chat picker has changed. A viewport media query would stay split.
      await page.$eval('#app', el => { el.style.gridTemplateColumns = '184px 560px minmax(0,1fr)'; });
      stacked(await geometry());
      await page.$eval('#app', el => { el.style.gridTemplateColumns = ''; });
      split(await geometry());
    } else {
      stacked(rendered);
    }
    const opener = target + ' button[data-view-image]';
    await page.waitForSelector(opener, { visible: true });
    const calls = () => page.evaluate(() => window.cinemaRequests.slice());
    const mediaCalls = paths => paths.filter(path => /id=109(?:&|$)/.test(path));
    assert.deepEqual(mediaCalls(await calls()).map(path => new URL(path, 'http://fixture').searchParams.get('thumb')), ['1'],
      'the card requests just the same on-screen still until explicitly opened');
    await page.focus(opener);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.querySelector('#viewer').hidden && document.querySelector('#viewer-img').naturalWidth > 0);
    assert.deepEqual(mediaCalls(await calls()).map(path => new URL(path, 'http://fixture').searchParams.get('thumb')), ['1', null],
      'explicit activation, not rendering, opens the existing viewer and requests full bytes');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#viewer').hidden);
    assert.equal(await page.$eval(opener, el => el === document.activeElement), true, 'closing restores the same photo opener');
    assert.ok(!(await calls()).some(path => /^\/api\/(download|play)/.test(path)),
      'layout must not start a transfer or playback');
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    for (const lang of ['en', 'ar']) {
      for (const width of [1366, 380]) await testPage(browser, lang, width);
    }
    console.log('Cinema portrait card: English and Arabic, 639/640px boundary, narrow stacking and preserved viewer actions.');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
