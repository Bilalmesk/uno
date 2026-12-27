const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// A video comes back to the place it was left. The place is kept by the core,
// so the page asks for it as the player opens and writes it back while playing,
// on pause and on close - and forgets it when the video ends or is started
// again. The fixture clip is two seconds long, so the element's own clock is
// stubbed to behave like an episode; everything else here is the real player.
(async () => {
  const url = process.argv[2] || 'http://127.0.0.1:8908/#peer=user:1';
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--autoplay-policy=no-user-gesture-required'],
    headless: 'new', defaultViewport: { width: 1100, height: 760 },
  });
  const places = [];
  // The player writes the place with a fetch, so the harness waits for it to
  // arrive rather than reading an empty list one turn too early.
  const until = async (fn, ms = 4000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (fn()) return true;
      await new Promise((r) => setTimeout(r, 50));
    }
    return false;
  };
  let stored = null;
  // Answers that can be held, so the harness decides when the core replies.
  let heldGet = null;
  let heldPost = null;
  // Answers collected rather than replaced, for the case that queues two writes.
  const heldAnswers = [];
  let gets = 0;
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const parsed = new URL(req.url());
      if (parsed.pathname !== '/api/playback') return req.continue();
      if (req.method() === 'GET') {
        gets += 1;
        const place = stored && stored.position > 0 ? stored : { position: 0, duration: 0 };
        const answer = () => req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(place) });
        if (heldGet) { heldGet(answer); return; }
        return answer();
      }
      const body = JSON.parse(req.postData() || '{}');
      places.push(body);
      stored = body.position > 0 ? { position: body.position, duration: body.duration } : null;
      const answer = () => req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ saved: true }) });
      if (heldPost) { heldPost(answer); return; }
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
      // The fixture clip is two seconds long and would end under the test: a
      // video that ends clears the place, which is correct behaviour and the
      // wrong thing for this harness to be measuring here.
      video.pause();
      if (!video.dataset.held) {
        video.dataset.held = '1';
        video.addEventListener('play', () => video.pause());
      }
    });
    const clock = () => page.evaluate(() => window.__fakeTime);
    const chip = () => page.evaluate(() => {
      const el = document.querySelector('#player-resumed');
      return { hidden: el.hidden, text: el.textContent.trim() };
    });

    // Watch a little, then pause: the place is written while playing and on pause.
    await page.click('.msg[data-id="412"] .play.video');
    await page.waitForFunction(() => document.querySelector('#player').open);
    await stubClock();
    await page.evaluate(() => { window.__fakeTime = 754; document.querySelector('#player-video').dispatchEvent(new Event('pause')); });
    await until(() => places.some((place) => place.position === 754));
    const written = places.filter((place) => place.position === 754);
    assert.ok(written.length >= 1, `pausing wrote the place: ${JSON.stringify(places)}`);
    assert.equal(written[written.length - 1].peer, 'user:1');
    assert.equal(written[written.length - 1].id, 412);

    // Closing writes it again, and nothing was resumed on a first open.
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#player').open);
    assert.equal((await page.evaluate(() => document.querySelector('#player-resumed').hidden)), true,
      'a first open shows no resume chip');

    // Reopening starts where it was left and says so.
    await page.click('.msg[data-id="412"] .play.video');
    await page.waitForFunction(() => document.querySelector('#player').open);
    await page.waitForFunction(() => window.__fakeTime > 0, { timeout: 5000 });
    const at = await clock();
    const resumed = await chip();
    assert.equal(at, 754, `the video resumed at 754 seconds, not ${at}`);
    assert.equal(resumed.hidden, false, 'the chip says the video was resumed');
    assert.match(resumed.text, /Resumed from 12:34/, `the chip names the place: ${resumed.text}`);
    assert.match(resumed.text, /Start over/, 'and offers the way back to the top');

    // Start over returns to the beginning and forgets the place.
    await page.click('#player-start-over');
    await until(() => places[places.length - 1].position === 0);
    assert.equal(await clock(), 0, 'start over seeks to the beginning');
    assert.equal((await chip()).hidden, true, 'and the chip goes away');
    const cleared = places[places.length - 1];
    assert.equal(cleared.position, 0, 'and the place is forgotten in the core');

    // A video that finished is not resumed: it starts at the top.
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#player').open);
    stored = { position: 1795, duration: 1800 };
    await page.click('.msg[data-id="412"] .play.video');
    await page.waitForFunction(() => document.querySelector('#player').open);
    await stubClock();
    await page.evaluate(() => new Promise((r) => setTimeout(r, 400)));
    assert.equal(await clock(), 0, 'the last ten seconds of a video are not a place to come back to');
    assert.equal((await chip()).hidden, true, 'and no chip claims otherwise');

    // A late answer never overrides what the person did while it was in flight.
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#player').open);
    stored = { position: 754, duration: 1800 };
    let releaseGet = null;
    heldGet = (answer) => { releaseGet = answer; };
    await page.click('.msg[data-id="412"] .play.video');
    await page.waitForFunction(() => document.querySelector('#player').open);
    await stubClock();
    await page.evaluate(() => { window.__fakeTime = 5; });
    await page.evaluate(() => document.querySelector('#player').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
    await page.evaluate(() => new Promise((r) => setTimeout(r, 100)));
    heldGet = null;
    if (releaseGet) releaseGet();
    await page.evaluate(() => new Promise((r) => setTimeout(r, 400)));
    const afterSeek = { at: await clock(), chip: await chip() };
    assert.equal(afterSeek.at, 10, `the seek stands when the late answer arrives: ${JSON.stringify(afterSeek)}`);
    assert.equal(afterSeek.chip.hidden, true, 'and no resume chip claims a place the person did not take');

    // A clear issued after a save is applied after it, even while the save is
    // still in flight: the last thing the person did is the place that stays.
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#player').open);
    // A real place, so the chip is on screen and Start over is a press a
    // person could actually make.
    stored = { position: 754, duration: 1800 };
    places.length = 0;
    let releasePost = null;
    heldPost = (answer) => { releasePost = answer; };
    await page.click('.msg[data-id="412"] .play.video');
    await page.waitForFunction(() => document.querySelector('#player').open);
    await stubClock();
    await page.waitForFunction(() => !document.querySelector('#player-resumed').hidden);
    await page.evaluate(() => { window.__fakeTime = 754; document.querySelector('#player-video').dispatchEvent(new Event('pause')); });
    await until(() => places.length === 1);
    heldPost = null;
    await page.click('#player-start-over');
    if (releasePost) releasePost();
    await until(() => places.length >= 2);
    await page.evaluate(() => new Promise((r) => setTimeout(r, 300)));
    assert.equal(places[places.length - 1].position, 0, `the clear is the last write: ${JSON.stringify(places)}`);
    assert.equal(stored, null, 'and the place is not restored by the earlier save');

    // Closing while the lookup is still out keeps the stored place: nothing has
    // played yet, so the clock reads 0 and writing it would erase the place the
    // person came back for before they ever saw it.
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#player').open);
    // The close above queues its own write; it has to land before this case
    // starts counting, or its 0 would be read as this case's.
    await page.evaluate(() => new Promise((r) => setTimeout(r, 500)));
    stored = { position: 754, duration: 1800 };
    places.length = 0;
    let releaseClose = null;
    heldGet = (answer) => { releaseClose = answer; };
    await page.click('.msg[data-id="412"] .play.video');
    await page.waitForFunction(() => document.querySelector('#player').open);
    await stubClock();
    await page.evaluate(() => new Promise((r) => setTimeout(r, 150)));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#player').open);
    heldGet = null;
    if (releaseClose) releaseClose();
    await page.evaluate(() => new Promise((r) => setTimeout(r, 400)));
    assert.deepEqual(places, [], `closing before the place arrived writes nothing: ${JSON.stringify(places)}`);
    assert.deepEqual(stored, { position: 754, duration: 1800 }, 'and the stored place is untouched');

    // The lookup for this same video waits for its own queued writes: asking
    // first would answer with the place from before the write that is on its way.
    places.length = 0;
    gets = 0;
    heldPost = (answer) => { heldAnswers.push(answer); };
    await page.click('.msg[data-id="412"] .play.video');
    await page.waitForFunction(() => document.querySelector('#player').open);
    await stubClock();
    await page.waitForFunction(() => window.__fakeTime > 0, { timeout: 5000 });
    const getsBeforeQueue = gets;
    await page.evaluate(() => { window.__fakeTime = 800; document.querySelector('#player-video').dispatchEvent(new Event('pause')); });
    await until(() => places.length >= 1);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#player').open);
    await page.click('.msg[data-id="412"] .play.video');
    await page.waitForFunction(() => document.querySelector('#player').open);
    await page.evaluate(() => new Promise((r) => setTimeout(r, 400)));
    assert.equal(gets, getsBeforeQueue, `the lookup waits for the queued write: ${gets} vs ${getsBeforeQueue}`);
    heldPost = null;
    heldAnswers.splice(0).forEach((answer) => answer());
    await page.waitForFunction(() => window.__fakeTime >= 800, { timeout: 5000 });
    assert.equal(await clock(), 800, 'and then answers with the place the write carried');

    assert.deepEqual(errors, []);
    console.log('Video resume: written, resumed, said out loud, forgotten when it should be, and never overriding what the person did.');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exit(1); });
