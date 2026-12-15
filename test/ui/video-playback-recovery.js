const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

const row = '.msg[data-id="412"]';
const play = `${row} .play.video`;
const status = `${row} .video-status`;
const cancel = `${row} .video-wait-cancel`;
const player = `${row} video.player`;
const toggle = `${row} .video-playback-toggle`;

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  try {
    const page = await browser.newPage();
    await page.goto(process.argv[2] || 'http://127.0.0.1:8907/#peer=user:1', { waitUntil: 'networkidle2' });
    await page.waitForSelector(play);
    let pending;
    let requests = 0;
    let corrupt = false;
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (path === '/api/play') {
        ++requests;
        if (requests === 1 || requests === 2) { pending = request; return; }
        if (corrupt) {
          return request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({
            url: new URL('/broken.mp4', request.url()).href,
          }) });
        }
      }
      if (path === '/broken.mp4') return request.respond({ status: 200, contentType: 'video/mp4', body: 'not a playable video' });
      return request.continue();
    });
    const expectText = (text) => page.waitForFunction((selector, expected) =>
      document.querySelector(selector)?.textContent === expected, { polling: 75, timeout: 9000 }, status, text);
    const waitForRequest = async (previous) => {
      const limit = Date.now() + 6000;
      while (requests === previous && Date.now() < limit) await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(requests, previous + 1);
      assert.ok(pending);
    };
    const ready = () => page.waitForFunction((sel) => {
      const node = document.querySelector(sel);
      return node && !node.hidden;
    }, { polling: 75, timeout: 12000 }, toggle);

    await page.click(play);
    await waitForRequest(0);
    await expectText('Preparing video…');
    await page.waitForSelector(cancel, { visible: true });
    // A normal message repaint replaces the original button while the core gets
    // the file; preparation and cancellation have to work on the new row too.
    await page.evaluate(() => renderMessages());
    await page.waitForSelector(cancel, { visible: true });
    await expectText('Getting the video from Telegram. Large videos can take a while.');
    assert.equal(await page.$eval(play, (node) => node.getAttribute('aria-disabled')), 'true');
    await page.click(cancel);
    await expectText('Stopped waiting. Press play to try again.');
    await pending.continue(); pending = null;
    await page.waitForNetworkIdle();
    assert.equal(await page.$(player), null, 'cancelled media must never start after the reply');

    await page.click(play);
    await waitForRequest(1);
    await expectText('Getting the video from Telegram. Large videos can take a while.');
    await pending.continue(); pending = null;
    await ready();
    assert.deepEqual(await page.$eval(player, (node) => ({
      controls: node.controls, paused: node.paused, atStart: node.currentTime === 0,
      durationKnown: node.duration > 0, hasFullscreen: !!node.requestFullscreen,
    })), { controls: true, paused: true, atStart: true, durationKnown: true, hasFullscreen: true });
    await page.$eval(player, (node) => { node.playbackRate = .25; });
    await page.click(toggle);
    await page.waitForFunction((media, button) =>
      document.querySelector(media).currentTime > 0 && document.querySelector(button).textContent === 'Pause video',
    { polling: 75 }, player, toggle);
    await page.click(toggle);
    assert.equal(await page.$eval(player, (node) => node.paused), true);
    await page.$eval(player, (node) => { node.currentTime = node.duration * .6; node.muted = true; });
    assert.ok(await page.$eval(player, (node) => node.currentTime > 0 && node.muted));
    await page.waitForFunction((button) => document.querySelector(button).textContent === 'Play video',
      { polling: 75 }, toggle);
    assert.equal(await page.$eval(toggle, (node) => node.textContent), 'Play video');

    // A bridge response can succeed even when the native media bytes cannot be
    // decoded. Restore the click target and show why instead of a dead frame.
    await page.evaluate(() => renderMessages());
    corrupt = true;
    await page.click(play);
    await expectText('This video format cannot be played in Uno.');
    await page.waitForSelector(play, { visible: true });
    assert.equal(await page.$(player), null);
    corrupt = false;
    await page.click(play);
    await ready();
    assert.ok(await page.$eval(player, (node) => node.duration > 0));
    assert.equal(requests, 4);
    console.log('PASS delayed videos wait for Play, cancel survives a redraw, and corrupt video can retry with real controls');
  } finally { await browser.close(); }
})().catch((err) => { console.error(err); process.exitCode = 1; });
