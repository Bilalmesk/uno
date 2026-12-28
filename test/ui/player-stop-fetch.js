const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// Closing the player stops the fetch behind it.
//
// Playing a video pulls the whole file, so a person who closes the player at ten
// seconds should not be paying for the rest of it. The page is the only thing
// that knows the player closed, so it has to say so: exactly one stop for the
// video that was open, and none before the player closes.
(async () => {
  const url = process.argv[2] || 'http://127.0.0.1:8907/#peer=user:1';
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--autoplay-policy=no-user-gesture-required'],
    headless: 'new', defaultViewport: { width: 1100, height: 760 },
  });
  const stops = [];
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const plays = [];
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const parsed = new URL(req.url());
      if (parsed.pathname === '/api/play') {
        // One play, one token: the page has to hand back the token it was
        // given, so a close cannot stop a fetch that belongs to a later play.
        plays.push(parsed.searchParams.get('id'));
        const play = 'play-' + plays.length;
        return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({
          url: new URL('/clip.mp4', parsed).href, mime: 'video/mp4', size: 18754, play,
        }) });
      }
      if (parsed.pathname !== '/api/media-stop') return req.continue();
      stops.push({ method: req.method(), body: req.postData() || '' });
      return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ stopped: true, present: 0 }) });
    });
    await page.goto(url, { waitUntil: 'networkidle2' });
    const card = '.msg[data-id="412"] .play.video';
    await page.waitForSelector(card, { visible: true });
    await page.click(card);
    await page.waitForFunction(() => document.querySelector('#player').open);
    // Watching is not a reason to stop: the fetch keeps going while the player
    // is open, and the page says nothing until it closes.
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(stops.length, 0, 'the page asked the core to stop before the player was closed');

    await page.click('#player-close');
    await page.waitForFunction(() => !document.querySelector('#player').open);
    const deadline = Date.now() + 5000;
    while (!stops.length && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(stops.length, 1, 'closing the player did not ask the core to stop the fetch');
    assert.equal(stops[0].method, 'POST', 'the stop was not sent as a POST');
    // The video that was open, not whatever the page is looking at now: the
    // request has to name the file the fetch belongs to.
    assert.deepEqual(JSON.parse(stops[0].body), { peer: 'user:1', msg_id: 412, play: 'play-1' },
      'the stop named a different video, or a different play, than the one that was open');

    // A close that runs twice asks once. The second click lands on a player that
    // is already gone, and a second stop would be a request for nothing.
    await page.evaluate(() => document.querySelector('#player-close').click());
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(stops.length, 1, 'a second close asked the core to stop again');

    // Opening and closing again asks again: every close says which fetch it is
    // ending, so a video reopened after a pause is stopped when it is closed.
    await page.click(card);
    await page.waitForFunction(() => document.querySelector('#player').open);
    await page.click('#player-close');
    await page.waitForFunction(() => !document.querySelector('#player').open);
    const second = Date.now() + 5000;
    while (stops.length < 2 && Date.now() < second) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(stops.length, 2, 'reopening and closing a video did not ask the core to stop its fetch');
    // The second close names the second play: reusing the first token would stop
    // the wrong fetch at the core, which refuses a stop for a play that is over.
    assert.deepEqual(JSON.parse(stops[1].body), { peer: 'user:1', msg_id: 412, play: 'play-2' });

    assert.deepEqual(errors, [], 'the page threw while closing the player');
    console.log('ok closing the player stops the fetch behind it');
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
