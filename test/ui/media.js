const puppeteer = require('puppeteer-core');

// A photo in a chat has to render as a photo and open at full size. The stub
// serves a real PNG and a message carrying it, so this is exercised rather than
// assumed.
const URL = process.argv[2] || 'http://127.0.0.1:8874/#peer=user:1';
const SHOT_DIR = process.env.SHOT_DIR || '/downloads';
const results = [];
// Every verdict prints the moment it is made: a runner that dies mid-harness
// leaves the last printed line as the place to look, not a silent end.
function check(name, ok, detail) { results.push({ name, ok, detail: detail || '' }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + (detail || '') + ']' : ''}`); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A silent death inside this harness has to still say where it was. The
// watchdog survives a blocked renderer (node's own timers keep running) and
// exits nonzero, so the job fails with the step named instead of hanging.
const WATCHDOG = setTimeout(() => {
  console.error(`TIMEOUT: media.js made no progress for 120s; last verdict: "${results.length ? results[results.length - 1].name : 'none yet'}"`);
  process.exit(42);
}, 120000);
WATCHDOG.unref();

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: 'new',
    // This is the only harness that plays video: the decoders' shared memory
    // has to go to /tmp or the runner's small /dev/shm kills Chrome mid-play,
    // and the job dies with it before any verdict is printed.
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--force-prefers-reduced-motion', '--disable-dev-shm-usage'],
    defaultViewport: { width: 1200, height: 800 },
  });
  const page = await browser.newPage();
  await page.goto(URL, { waitUntil: 'networkidle2', timeout: 20000 });
  await page.waitForSelector('.msg', { timeout: 10000 });
  await sleep(700);

  // The card loads its picture when it comes near the viewport, and the list
  // opens at the bottom: anything above the list's visible top is clipped and
  // nothing loads there, however close to the viewport it sits. A quote block
  // above the photo is enough to put it there, so the photo is brought into
  // view before it is judged - and what state it started in is printed, because
  // a photo that was already loaded would make the wait below prove nothing.
  const started = await page.evaluate(() => {
    const card = document.querySelector('.bubble .shot');
    const list = document.querySelector('#messages');
    if (!card || !list) return null;
    const c = card.getBoundingClientRect(), l = list.getBoundingClientRect();
    return { offscreen: c.bottom <= l.top || c.top >= l.bottom, top: Math.round(c.top), height: Math.round(c.height), listTop: Math.round(l.top) };
  });
  if (started) console.log(`photo card at load: top ${started.top}, height ${started.height}, list top ${started.listTop}, offscreen ${started.offscreen}`);
  await page.evaluate(() => {
    const card = document.querySelector('.bubble .shot');
    if (card) card.scrollIntoView({ block: 'center' });
  });
  await sleep(200);

  // Pictures arrive encoded over the window's pipe, so the page turns them
  // into data URLs: what the image asked for is in data-media, and src is the
  // decoded picture. Both are checked, because a page that only sets src
  // would pass a check that never looked at what it asked for.
  await page.waitForFunction(() => {
    const el = document.querySelector('.bubble .shot img');
    return el && el.naturalWidth > 0;
  }, { timeout: 5000 }).catch(() => {});
  const imgs = await Promise.race([
    page.$$eval('.bubble .shot img', (els) => els.map((e) => ({ src: e.getAttribute('src'), media: e.dataset.media || '', w: e.naturalWidth }))),
    new Promise((_, rej) => setTimeout(() => rej(new Error('thumbnail listing did not answer in 15s')), 15000)),
  ]).catch((err) => { check('the page answered the thumbnail listing', false, err.message); return []; });
  check('a photo renders as an image, not a file card', imgs.length === 1 && imgs[0].w > 0, JSON.stringify(imgs));
  check('the list loads the thumbnail', imgs.length === 1 && /thumb=1/.test(imgs[0].media || ''), imgs[0] && imgs[0].media);
  check('the picture arrives as bytes the page can draw', imgs.length === 1 && /^data:image\//.test(imgs[0].src || ''), imgs[0] && (imgs[0].src || '').slice(0, 30));

  await page.click('.bubble .shot img', { timeout: 10000 });
  await sleep(500);
  check('clicking a photo opens the viewer', await page.$eval('#viewer', (el) => !el.hidden));
  const full = await page.$eval('#viewer-img', (el) => el.getAttribute('src') || '');
  check('the viewer asks for the full size, not the thumbnail', full && !/thumb=1/.test(full), full);
  await page.screenshot({ path: `${SHOT_DIR}/viewer.png` });
  await page.keyboard.press('Escape');
  await sleep(300);
  check('escape closes the viewer', await page.$eval('#viewer', (el) => el.hidden));

  // Playback. The card must turn into a real player, the player must point at
  // the URL the core handed out (never at uno://, which the web view refuses
  // for media), and the file must actually load: a player element that never
  // gets a duration is a player that never played.
  const cards = await page.$$eval('.play', (els) => els.map((e) => ({ kind: e.dataset.kind, id: e.dataset.id })));
  check('a video and a voice note render as play cards', cards.length === 2, JSON.stringify(cards));

  const videoCard = await page.$('.play[data-kind="video"] .poster');
  if (videoCard) await videoCard.click({ timeout: 10000 });
  await page.waitForSelector('#player[open]', { visible: true }).catch(() => {});
  await sleep(1200);
  // An ordinary video is watched in the player window, so that is where the
  // element that has to be real lives.
  const player = await page.$eval('#player-video', (v) => ({ src: v.getAttribute('src') || '', dur: v.duration, ready: v.readyState })).catch(() => null);
  check('pressing play turns the card into a video player', !!player, JSON.stringify(player));
  check('the player points at the core\'s loopback server, not uno://', !!player && /^http:\/\/127\.0\.0\.1:\d+\//.test(player.src), player && player.src);
  check('the video actually loaded and knows its duration', !!player && player.dur > 0 && player.ready >= 1, JSON.stringify(player));
  check('clicking the video poster does not open the photo viewer', await page.$eval('#viewer', (el) => el.hidden));
  // The window is modal: it goes away before the next card is pressed.
  await page.click('#player-close').catch(() => {});
  await page.waitForFunction(() => !document.querySelector('#player').open, { timeout: 5000 }).catch(() => {});

  const voiceCard = await page.$('.play[data-kind="voice"]');
  if (voiceCard) await voiceCard.click({ timeout: 10000 });
  await sleep(900);
  const audio = await page.$eval('.bubble audio.player', (a) => ({ src: a.getAttribute('src') || '', dur: a.duration })).catch(() => null);
  check('a voice note becomes an audio player', !!audio, JSON.stringify(audio));

  await page.screenshot({ path: `${SHOT_DIR}/playback.png` });
  // Say the verdict before shutting down: a video or voice player left open
  // can keep Chrome from ever exiting, and a close() that hangs must not
  // swallow the report. Unload the media, give close a deadline, and always
  // exit on purpose.
  let failed = 0;
  for (const r of results) { if (!r.ok) failed++; }
  console.log(`${results.length - failed}/${results.length} passed (media)`);
  clearTimeout(WATCHDOG);
  await page.evaluate(() => {
    document.querySelectorAll('video, audio').forEach((m) => { m.pause(); m.removeAttribute('src'); m.load(); });
  }).catch(() => {});
  await Promise.race([browser.close().catch(() => {}), sleep(15000)]);
  process.exit(failed ? 1 : 0);
})();
