const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// When an episode ends, the one after it is offered by name and only an
// explicit press starts it. The offer is the point: a player that takes over the
// screen the moment a file ends is worse than one that asks, and a parser-derived
// candidate is not proof of identity, so a countdown that guessed could open the
// wrong show. Nothing starts without a press.
(async () => {
  const url = process.argv[2] || 'http://127.0.0.1:8908/#peer=user:1';
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--autoplay-policy=no-user-gesture-required'],
    headless: 'new', defaultViewport: { width: 1100, height: 760 },
  });
  const plays = [];
  let nextAnswer = { next: { id: 413, episode: 2, episode_end: 0, season: 1, quality: '1080p', title: 'The Gift', series: 'The Gift' } };
  // The next-episode answer can be held, so a reply that arrives after the
  // person has taken the transport back is tested as it really happens.
  let holdNext = false;
  let heldNext = null;
  const releaseHeldNext = () => {
    const held = heldNext;
    heldNext = null;
    if (held) held.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(nextAnswer) });
  };
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const parsed = new URL(req.url());
      if (parsed.pathname === '/api/play') plays.push(parsed.searchParams.get('id'));
      if (parsed.pathname === '/api/playback/next') {
        if (holdNext) { heldNext = req; return; }
        return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(nextAnswer) });
      }
      if (parsed.pathname === '/api/playback') {
        return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ position: 0, duration: 0 }) });
      }
      return req.continue();
    });
    await page.goto(url, { waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg');

    const openPlayer = async () => {
      await page.click('.msg[data-id="412"] .play.video');
      await page.waitForFunction(() => document.querySelector('#player').open);
      await page.evaluate(() => {
        const video = document.querySelector('#player-video');
        video.pause();
        video.dispatchEvent(new Event('ended'));
      });
    };
    const bar = () => page.evaluate(() => {
      const el = document.querySelector('#player-next');
      return {
        hidden: el.hidden,
        label: document.querySelector('#player-next-label').textContent.trim(),
        title: document.querySelector('#player-next-title').textContent.trim(),
        play: document.querySelector('#player-next-play').textContent.trim(),
      };
    });

    // A next episode is offered and named - season, episode, quality, title -
    // with one press to start it.
    await openPlayer();
    await page.waitForFunction(() => !document.querySelector('#player-next').hidden);
    const offered = await bar();
    assert.equal(offered.label, 'Season 1 · E2 · 1080p', `the offer names the episode and quality: ${offered.label}`);
    assert.equal(offered.title, 'The Gift', 'and the title it will play');
    assert.equal(offered.play, 'Play next', `and asks rather than announcing a countdown: ${offered.play}`);

    // Cancelling closes the offer and starts nothing.
    await page.click('#player-next-cancel');
    assert.equal((await bar()).hidden, true, 'cancel closes the offer');
    assert.equal(plays.length, 1, 'and nothing else was opened');

    // Pressing play starts the next episode in the same player.
    await page.evaluate(() => document.querySelector('#player-video').dispatchEvent(new Event('ended')));
    await page.waitForFunction(() => !document.querySelector('#player-next').hidden);
    await page.click('#player-next-play');
    await page.waitForFunction(() => document.querySelector('#player').open);
    await page.evaluate(() => new Promise((r) => setTimeout(r, 300)));
    assert.ok(plays.includes('413'), `the next episode was asked for: ${JSON.stringify(plays)}`);
    assert.equal((await bar()).hidden, true, 'and the offer goes away when it is taken');

    // Left alone, nothing starts. The offer waits for a press, however long the
    // player sits on it, because a candidate the app cannot prove is the right
    // show must never open by itself.
    const beforeIdle = plays.filter((id) => id === '413').length;
    await page.evaluate(() => {
      const video = document.querySelector('#player-video');
      video.pause();
      video.dispatchEvent(new Event('ended'));
    });
    await page.waitForFunction(() => !document.querySelector('#player-next').hidden);
    await page.evaluate(() => new Promise((r) => setTimeout(r, 6500)));
    assert.equal(plays.filter((id) => id === '413').length, beforeIdle,
      `nothing opened by itself while the offer sat there: ${JSON.stringify(plays)}`);
    assert.equal((await bar()).hidden, false, 'and the offer is still there to take');

    // A seek back into the episode takes the offer away: the person is not done
    // with this one, and the countdown must not open the next behind their back.
    // The fixture clip is two seconds long, so its clock is stubbed to behave
    // like an episode before anything seeks in it.
    await page.evaluate(() => {
      const video = document.querySelector('#player-video');
      window.__fakeTime = 1795;
      Object.defineProperty(video, 'duration', { configurable: true, get: () => 1800 });
      Object.defineProperty(video, 'currentTime', { configurable: true, get: () => window.__fakeTime, set: (v) => { window.__fakeTime = Number(v) || 0; } });
      video.dispatchEvent(new Event('ended'));
    });
    await page.waitForFunction(() => !document.querySelector('#player-next').hidden);
    const beforeSeek = plays.length;
    await page.evaluate(() => document.querySelector('#player').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })));
    await page.evaluate(() => new Promise((r) => setTimeout(r, 300)));
    assert.equal((await bar()).hidden, true, 'a seek back closes the offer');
    await page.evaluate(() => new Promise((r) => setTimeout(r, 6000)));
    assert.equal(plays.length, beforeSeek, `and nothing is opened behind their back: ${JSON.stringify(plays)}`);

    // An answer that arrives after a seek is dropped. The offer here is asked
    // for while the episode ends and the answer is held back until after the
    // person steps back into it: the same person, the same episode, so only the
    // fact that they touched the transport can keep the offer down.
    holdNext = true;
    await page.evaluate(() => {
      const video = document.querySelector('#player-video');
      video.pause();
      video.dispatchEvent(new Event('ended'));
    });
    await page.evaluate(() => new Promise((r) => setTimeout(r, 200)));
    await page.evaluate(() => document.querySelector('#player').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })));
    holdNext = false;
    releaseHeldNext();
    await page.evaluate(() => new Promise((r) => setTimeout(r, 600)));
    assert.equal((await bar()).hidden, true, 'a held answer cannot raise an offer after a seek');

    // A video with nothing after it gets no offer at all.
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#player').open);
    nextAnswer = { next: null };
    await openPlayer();
    await page.evaluate(() => new Promise((r) => setTimeout(r, 500)));
    assert.equal((await bar()).hidden, true, 'the last episode offers nothing');

    assert.deepEqual(errors, []);
    console.log('Next episode: offered by name, only taken when pressed, dismissable, and absent at the end of a season.');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exit(1); });
