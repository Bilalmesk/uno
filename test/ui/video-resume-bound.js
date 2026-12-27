const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// A place lookup waits for its own writes, and a bound that elapses is a
// fallback rather than a licence to read stale data. The case that matters is
// the one where the person starts over while an earlier save is still on its
// way: the answer the core would give is the place their clear replaces, so the
// player must open at the top with no resume claimed.
//
// This runs on its own page with its own held-write queue, released in a
// finally. Sharing that queue with other cases is what made the same coverage
// flaky in video-resume.js, and a gate that fails one run in three is worse
// than none.
(async () => {
  const url = process.argv[2] || 'http://127.0.0.1:8908/#peer=user:1';
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--autoplay-policy=no-user-gesture-required'],
    headless: 'new', defaultViewport: { width: 1100, height: 760 },
  });
  const places = [];
  const gets = { count: 0 };
  const held = [];
  let holdPosts = false;
  const releaseHeld = () => {
    holdPosts = false;
    const answers = held.splice(0);
    for (const answer of answers) answer();
  };
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const parsed = new URL(req.url());
      if (parsed.pathname !== '/api/playback') return req.continue();
      if (req.method() === 'GET') {
        gets.count += 1;
        return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ position: 754, duration: 1800 }) });
      }
      const body = JSON.parse(req.postData() || '{}');
      places.push(body);
      const answer = () => req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ saved: true }) });
      if (holdPosts) { held.push(answer); return; }
      return answer();
    });
    await page.goto(url, { waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg');

    const stubClock = () => page.evaluate(() => {
      const video = document.querySelector('#player-video');
      window.__fakeTime = 0;
      Object.defineProperty(video, 'duration', { configurable: true, get: () => 1800 });
      Object.defineProperty(video, 'currentTime', {
        configurable: true,
        get: () => window.__fakeTime,
        set: (value) => { window.__fakeTime = Number(value) || 0; },
      });
      video.pause();
      if (!video.dataset.held) {
        video.dataset.held = '1';
        video.addEventListener('play', () => video.pause());
      }
    });

    // The clock is stubbed before the player opens: the place is applied as soon
    // as the answer lands, and a clock stubbed after that would start at zero.
    await stubClock();
    // The video resumes first, so the clear that follows is a real one.
    await page.click('.msg[data-id="412"] .play.video');
    await page.waitForFunction(() => document.querySelector('#player').open);
    await page.waitForFunction(() => window.__fakeTime > 0, { timeout: 5000 });
    assert.equal(await page.evaluate(() => window.__fakeTime), 754, 'the video resumes from its place');

    // A save is held, then the person starts over, then the player is reopened
    // while their clear is still queued behind that save.
    const getsBefore = gets.count;
    holdPosts = true;
    await page.evaluate(() => {
      window.__fakeTime = 754;
      document.querySelector('#player-video').dispatchEvent(new Event('pause'));
    });
    await page.waitForFunction(() => true);
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(places.length >= 1, 'the save is on its way');
    await page.click('#player-start-over');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#player').open);
    await page.click('.msg[data-id="412"] .play.video');
    await page.waitForFunction(() => document.querySelector('#player').open);
    await stubClock();
    // Longer than the lookup's own five-second bound.
    await new Promise((r) => setTimeout(r, 6500));
    const afterBound = await page.evaluate(() => ({
      time: window.__fakeTime,
      chip: document.querySelector('#player-resumed').hidden,
    }));
    assert.equal(gets.count, getsBefore, `the lookup did not ask while a clear was queued: ${JSON.stringify({ gets, getsBefore, places })}`);
    assert.equal(afterBound.chip, true, 'no resume is claimed');
    assert.equal(afterBound.time, 0, `the player opened at the top, not at a place the clear replaces: ${afterBound.time}`);

    // Released, the clear is what the core keeps.
    releaseHeld();
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(places[places.length - 1].position, 0, `the clear was written: ${JSON.stringify(places)}`);
    assert.deepEqual(errors, []);
    console.log('Video resume bound: a queued clear is never read past, even when the lookup gives up waiting.');
  } finally {
    releaseHeld();
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exit(1); });
