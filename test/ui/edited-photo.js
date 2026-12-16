const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

const row = '#messages .msg[data-id="971"]';
const thumb = row + ' .shot img[data-media]';
const revA = 'a'.repeat(32), revB = 'b'.repeat(32);
const photo = (revision, time, raw) => ({
  msg_id: 971, peer_key: 'user:1', sender_key: 'user:1', ts: 1700000000,
  edit_ts: time, text: 'Synthetic caption ' + time, media_kind: 'photo',
  media_json: raw || '{}', photo_revision: revision,
});

async function scenario(browser, url, tokens) {
  const page = await browser.newPage();
  try {
    await page.setViewport({ width: 1000, height: 800 });
    await page.goto(url, { waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg');
    const media = await page.evaluate(() => [80, 40, 120].map(w => {
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = 50;
      canvas.getContext('2d').fillRect(0, 0, w, 50);
      return canvas.toDataURL().split(',')[1];
    }));
    const a = photo(tokens ? revA : '', 1, '{"photo_id":9007199254740992,"w":80,"h":50}');
    const b = photo(tokens ? revB : '', 2, '{"photo_id":9007199254740993,"w":40,"h":50}');
    await page.evaluate(({ media, revision, a }) => {
      window.normalRequest = window.fetch.bind(window);
      window.mediaRequestsFixture = [];
      window.currentFixture = a;
      window.changedScope = false;
      window.fetch = (path, init) => {
        const u = new URL(path, location.href);
        if (u.pathname === '/api/messages') return Promise.resolve(Response.json({
          messages: [window.currentFixture], peers: {}, read_outbox: 0, read_inbox: 0,
        }));
        if (u.pathname !== '/api/media-b64' || u.searchParams.get('id') !== '971') return window.normalRequest(path, init);
        const key = u.searchParams.get('photo_rev') || '';
        const isThumb = u.searchParams.has('thumb');
        window.mediaRequestsFixture.push([u.searchParams.get('peer'), key, isThumb]);
        if (!isThumb && window.currentFixture.edit_ts === 1) {
          return new Promise(resolve => { window.finishOldViewer = () => resolve(Response.json({ mime:'image/png', data:media[0] })); });
        }
        if (revision && key && key !== window.currentFixture.photo_revision) return Promise.resolve(Response.json({}, { status: 404 }));
        const index = window.changedScope ? 2 : window.currentFixture.edit_ts === 1 ? 0 : 1;
        return Promise.resolve(Response.json({ mime:'image/png', data:media[index] }));
      };
      return openPeer('user:1');
    }, { media, revision: tokens, a });

    const waitWidth = async (selector, width) => {
      try {
        await page.waitForFunction((sel, w) => document.querySelector(sel)?.naturalWidth === w,
          { timeout: 5000 }, selector, width);
      } catch (err) {
        const observed = await page.evaluate(sel => ({
          width: document.querySelector(sel)?.naturalWidth, requests: window.mediaRequestsFixture,
        }), selector);
        assert.fail(`Expected ${selector} width ${width}; saw ${JSON.stringify(observed)}: ${err.message}`);
      }
    };
    await waitWidth(thumb, 80); // A is warm, so a URL-only cache gives B this same photo.
    await page.click(row + ' [data-view-image]');
    await page.waitForFunction(() => typeof window.finishOldViewer === 'function');

    await page.evaluate(b => {
      window.currentFixture = b;
      window.__unoEvent('message', { peer_key:b.peer_key, message:b, edited:true }, accountView.snapshot?.scope || '');
    }, b);
    await waitWidth(thumb, 40);
    assert.equal(await page.$eval('#viewer', v => v.hidden), true, 'editing away the shown photo retires its viewer');
    await page.click(row + ' [data-view-image]');
    await waitWidth('#viewer-img', 40);
    await page.evaluate(() => window.finishOldViewer());
    await page.waitForFunction(() => mediaRequests === 0);
    assert.equal(await page.$eval('#viewer-img', v => v.naturalWidth), 40, 'late A cannot repaint an open B viewer');
    assert.equal(await page.$eval(row + ' .body', v => v.textContent), b.text);
    await page.click('#viewer-close');
    await page.click(row + ' [data-view-image]');
    await waitWidth('#viewer-img', 40);
    assert.deepEqual(await page.evaluate(() => window.mediaRequestsFixture), [
      ['user:1', a.photo_revision, true], ['user:1', a.photo_revision, false],
      ['user:1', b.photo_revision, true], ['user:1', b.photo_revision, false],
    ], 'same-account reopen uses warm original B, not another download');

    // Reuse the exact same peer, message and revision after a fixture changes
    // the account session. The other account has its own synthetic bitmap.
    await page.evaluate(() => {
      accountView.snapshot = { scope:'test-next-account' };
      window.changedScope = true;
      return openPeer('user:1');
    });
    await waitWidth(thumb, 120);
    assert.equal(await page.$eval('#viewer', v => v.hidden), true);
    await page.click(row + ' [data-view-image]');
    await waitWidth('#viewer-img', 120);
  } finally {
    await page.close();
  }
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'],
  });
  try {
    for (const tokens of [true, false]) await scenario(browser, process.argv[2], tokens);
    console.log('Warm photo replacement, late A, warm full B, revision-less rows and account isolation passed.');
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
