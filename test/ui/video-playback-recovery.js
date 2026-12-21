const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// What happens when a video does not arrive smoothly. An ordinary video is
// watched in the player window now, so that is the surface these checks hold:
// the poster keeps its place while the core answers and while the first frame
// decodes, a window closed mid-wait never takes the late reply, bytes that
// cannot be decoded say so in one sentence, and the retry asks again and plays.
const row = '.msg[data-id="412"]';
const card = `${row} .play.video`;
const dialog = '#player';
const video = '#player-video';
const poster = '#player-poster';
const error = '#player-error';
const STATUS_WORDS = /Preparing video|Getting the video|Opening video|Video ready|downloading metadata|Buffering video/i;

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1100, height: 760 });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(process.argv[2] || 'http://127.0.0.1:8907/#peer=user:1', { waitUntil: 'networkidle2' });
    await page.waitForSelector(card, { visible: true });

    let plays = 0;
    let pendingPlay = null;
    let holdClip = false;
    let pendingClip = null;
    let corrupt = false;
    await page.setCacheEnabled(false);
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (path === '/api/play') {
        plays += 1;
        if (plays === 1) { pendingPlay = request; return; }
        if (corrupt) return request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ url: new URL('/broken.mp4', request.url()).href }) });
        return request.continue();
      }
      if (path === '/clip.mp4' && holdClip) { pendingClip = request; return; }
      if (path === '/broken.mp4') return request.respond({ status: 200, contentType: 'video/mp4', body: 'not a playable video' });
      return request.continue();
    });

    // Nothing may say what it is doing while the picture is missing.
    const seen = [];
    await page.exposeFunction('noteStatus', (text) => seen.push(text));
    await page.evaluate(() => {
      const watch = () => {
        const hit = (document.body.innerText || '').match(/Preparing video|Getting the video|Opening video|Video ready|downloading metadata|Buffering video/i);
        if (hit) window.noteStatus(hit[0]);
      };
      new MutationObserver(watch).observe(document.body, { subtree: true, childList: true, characterData: true });
      watch();
    });

    const state = () => page.evaluate((sel) => {
      const box = document.querySelector(sel);
      const v = document.querySelector('#player-video');
      const p = document.querySelector('#player-poster');
      const pb = p.getBoundingClientRect();
      const vb = v.getBoundingClientRect();
      return {
        open: box.open,
        hasSrc: !!v.getAttribute('src'),
        poster: !p.hidden && !!p.getAttribute('src'),
        posterBox: [Math.round(pb.width), Math.round(pb.height)],
        videoBox: [Math.round(vb.width), Math.round(vb.height)],
        ready: v.readyState,
        paused: v.paused,
        duration: v.duration,
        errorShown: !document.querySelector('#player-error').hidden,
        errorText: document.querySelector('#player-error-text').textContent.trim(),
      };
    }, dialog);
    const waitOpen = () => page.waitForSelector(dialog, { visible: true });
    const waitClip = async () => {
      const limit = Date.now() + 8000;
      while (!pendingClip && Date.now() < limit) await new Promise((r) => setTimeout(r, 20));
      assert.ok(pendingClip, 'the fixture is holding the actual loopback MP4 bytes');
    };
    const close = async () => {
      await page.click('#player-close');
      await page.waitForFunction(() => !document.querySelector('#player').open, { timeout: 4000 });
    };

    // 1. A window closed while the core is still answering never takes the
    //    reply, and nothing was ever said in words about waiting.
    await page.click(card);
    await waitOpen();
    const opening = await state();
    assert.equal(opening.poster, true, 'the poster the card was already showing is the first thing drawn');
    assert.equal(opening.hasSrc, false, 'nothing is played before the core answers');
    assert.deepEqual(opening.posterBox, opening.videoBox, 'the poster and the picture share one frame');
    assert.ok(pendingPlay, 'the play request is in flight');
    await close();
    await pendingPlay.continue(); pendingPlay = null;
    await new Promise((r) => setTimeout(r, 600));
    assert.equal((await state()).hasSrc, false, 'a window closed mid-wait never takes the late reply');

    // 2. While the bytes are on their way the poster stays and nothing is said;
    //    the frame keeps its size when the picture arrives.
    holdClip = true;
    await page.click(card);
    await waitOpen();
    await waitClip();
    const waiting = await state();
    assert.equal(waiting.poster, true, 'the poster stays until a frame is decoded');
    assert.equal(waiting.hasSrc, true, 'the source is set before the bytes arrive');
    assert.equal(waiting.errorShown, false, 'a slow clip is not a failure');
    assert.deepEqual(waiting.posterBox, waiting.videoBox, 'the frame does not move while the bytes arrive');
    holdClip = false;
    await pendingClip.continue(); pendingClip = null;
    await page.waitForFunction(() => {
      const v = document.querySelector('#player-video');
      return v && v.readyState >= 2 && v.duration > 0;
    }, { polling: 50, timeout: 12000 });
    const arrived = await state();
    assert.equal(arrived.poster, false, 'the first decoded frame replaces the poster');
    // Shape, not pixels: the dialog's scrollbar comes and goes between the two
    // states, so the boxes differ by a few pixels while the frame they describe
    // is the same one. A poster and a picture of different shapes would fail
    // here even at the same size.
    const shape = (box) => box[0] / box[1];
    assert.ok(Math.abs(shape(arrived.videoBox) - shape(waiting.posterBox)) <= 0.02,
      `the picture takes the poster frame, not a new shape: ${waiting.posterBox} -> ${arrived.videoBox}`);
    await close();

    // 3. Bytes that cannot be decoded are a sentence, not a dead frame, and the
    //    retry asks again and plays.
    corrupt = true;
    await page.click(card);
    await waitOpen();
    await page.waitForFunction(() => !document.querySelector('#player-error').hidden, { timeout: 12000 });
    const failed = await state();
    assert.equal(failed.errorText, 'This video format cannot be played in Uno.');
    assert.equal(await page.$eval('#player-retry', (el) => !el.hidden), true, 'the failure offers a retry');
    assert.equal(await page.$eval('#player-bar', (el) => getComputedStyle(el).display), 'none', 'no transport over a video that cannot play');
    corrupt = false;
    await Promise.all([
      page.waitForRequest((request) => new URL(request.url()).pathname === '/api/play'),
      page.click('#player-retry'),
    ]);
    await page.waitForFunction(() => {
      const v = document.querySelector('#player-video');
      return v && v.readyState >= 2 && v.duration > 0 && !v.paused;
    }, { polling: 50, timeout: 12000 });
    const retried = await state();
    assert.equal(retried.errorShown, false, 'the retry clears the sentence');
    assert.equal(retried.poster, false, 'the retry plays the picture');
    assert.equal(plays, 4, 'the retry asked the core again: ' + plays);

    assert.deepEqual(seen, [], 'no status sentence was ever shown: ' + seen.join(', '));
    assert.deepEqual(errors, [], 'no page errors: ' + errors.join(', '));
    console.log('PASS poster holds its frame while the core answers and the bytes arrive, a closed window drops the late reply, undecodable bytes say so in one sentence, and the retry asks again and plays.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
