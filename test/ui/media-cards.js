const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'],
    defaultViewport: { width: 1100, height: 880 },
  });
  try {
    const page = await browser.newPage();
    const errors = [];
    const calls = [];
    let previewAttempts = 0;
    const peer = 'user:1';
    const time = Math.floor(Date.now() / 1000) - 300;
    const fixture = [
      ['photo', {w:320,h:200}, 'Photo caption'],
      ['audio', {name:'Practice recording',mime:'audio/mpeg',duration:95}],
      ['round', {duration:12}],
      ['gif', {mime:'video/mp4'}],
      ['unsupported', {name:'Unsupported attachment'}],
      ['file', {name:'A fairly long demo filename for a message.txt',size:2080}],
    ].map(([kind, info, text], i) => ({
      msg_id: 510 + i, peer_key: peer, sender_key: peer, ts: time + i,
      media_kind: kind, media_json: JSON.stringify(info), text: text || '',
    }));
    page.on('pageerror', e => errors.push(e.message));
    await page.setRequestInterception(true);
    page.on('request', req => {
      const url = new URL(req.url());
      if (url.pathname === '/api/messages') {
        return req.respond({status:200,contentType:'application/json',body:JSON.stringify({messages:fixture})});
      }
      if (url.pathname === '/api/media-b64' && url.searchParams.get('id') === '510' && url.searchParams.has('thumb')) {
        if (++previewAttempts === 1) return req.respond({ status:503, contentType:'application/json', body:'{"error":"Temporary failure"}' });
      }
      if (url.pathname === '/api/play') calls.push(url.searchParams.get('id'));
      return req.continue();
    });
    await page.goto(process.argv[2], {waitUntil:'networkidle2'});
    const preview = '[data-id="510"] .media-preview';
    await page.waitForSelector(preview + '[data-state="failed"]');
    assert.match(await page.$eval(preview, el => el.textContent), /Preview unavailable/);
    assert.equal(await page.$eval(preview, el => el.getAttribute('aria-label')), 'Retry preview');
    assert.equal(await page.$eval('[data-id="510"] .media-caption', el => el.textContent), 'Photo caption');
    assert.deepEqual(calls, [], 'videos and audio do not start downloading in the chat');
    await page.focus(preview);
    await page.keyboard.press('Enter');
    await page.waitForFunction(sel => {
      const card = document.querySelector(sel);
      return card.dataset.state === 'ready' && card.querySelector('img').naturalWidth > 0;
    }, {}, preview);
    assert.equal(previewAttempts, 2);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.querySelector('#viewer').hidden && document.querySelector('#viewer-img').naturalWidth > 0);
    await page.keyboard.press('Escape');
    assert.equal(await page.$eval(preview, el => document.activeElement === el), true);
    assert.match(await page.$eval('[data-kind="audio"] .play-sub', el => el.textContent), /1:35/);
    assert.ok(await page.$('.play[data-kind="round"]'));
    assert.ok(await page.$('.play[data-kind="gif"]'));
    assert.equal(await page.$eval('[data-id="514"] .file-name', el => el.textContent), 'Unsupported attachment');
    assert.equal(await page.$eval('[data-id="515"] .file-name', el => el.textContent), 'A fairly long demo filename for a message.txt');
    await page.click('.play[data-kind="audio"]');
    await page.waitForSelector('[data-id="511"] audio.player');
    assert.deepEqual(calls, ['511']);
    if (process.env.SHOT_DIR) await page.screenshot({path: process.env.SHOT_DIR + '/media-cards.png'});
    await page.setViewport({width: 870, height: 730});
    for (const dir of ['ltr','rtl']) {
      await page.$eval('html', (el, layout) => { el.dir = layout; }, dir);
      assert.equal(await page.$eval('#messages', el => el.scrollWidth <= el.clientWidth + 2), true,
        'media does not make a narrow ' + dir + ' chat scroll sideways');
    }
    assert.deepEqual(errors, []);
    console.log('Media card types, captions, visible retry, restored viewer focus, and on-demand audio passed.');
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
