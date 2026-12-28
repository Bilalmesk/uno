const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// A playback that stalls after it started is waiting for bytes, not broken.
// The element knows and says so with its own events; these checks hold that the
// player turns that into a state on the stage, that the state goes when the
// bytes arrive, and that it never appears while the picture is playing.
const stage = '#player-stage';

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    args: ['--no-sandbox'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1100, height: 720 });
  const failures = [];
  const check = (label, ok, detail) => {
    console.log((ok ? 'ok ' : 'FAIL ') + label + ' ' + JSON.stringify(detail === undefined ? '' : detail));
    if (!ok) failures.push(label);
  };
  await page.goto(process.argv[2] || 'http://127.0.0.1:8907/#peer=user:1', { waitUntil: 'networkidle2' });
  await page.waitForSelector('.msg[data-id="412"] .play.video', { visible: true });
  await page.click('.msg[data-id="412"] .play.video');
  await page.waitForSelector('#player[open]', { visible: true });

  const state = () => page.evaluate(sel => {
    const el = document.querySelector(sel);
    return {
      buffering: el.classList.contains('is-buffering'),
      waiting: el.classList.contains('is-waiting'),
      progress: el.style.getPropertyValue('--wait-progress'),
      poster: document.querySelector('#player-poster').hidden ? 'hidden' : 'shown',
    };
  }, stage);

  // Wait for the picture: a player still fetching its first frame is honestly
  // in the buffering state, and this check is about a player that has one.
  await page.waitForFunction(() => document.querySelector('#player-video').readyState >= 2, { timeout: 12000 });
  await new Promise(resolve => setTimeout(resolve, 100));
  // Nothing waiting now: no state on the stage.
  const idle = await state();
  check('a player that is not waiting carries no wait state', !idle.buffering && !idle.waiting, idle);

  const bigPlay = () => page.evaluate(() => {
    const button = document.querySelector('#player-big');
    const style = getComputedStyle(button);
    return { opacity: style.opacity, pointer: style.pointerEvents, hidden: button.hidden };
  });

  // Paused, so the chrome is up and the big play button would otherwise be in
  // the middle of the picture - which is where the ring goes.
  await page.evaluate(() => document.querySelector('#player-video').pause());
  await new Promise(resolve => setTimeout(resolve, 100));
  const shown = await bigPlay();
  check('the big play button is in the middle before the stall', shown.opacity === '1', shown);

  // The element stalls, which is what a seek past the downloaded part does.
  await page.evaluate(() => document.querySelector('#player-video').dispatchEvent(new Event('waiting')));
  let s = await state();
  // A stall with no number is the turning ring, not the filling one: the two
  // states say different things and the harness names which is which.
  check('a stall draws the turning ring and not the filling one', s.waiting && !s.buffering, s);
  // The big play button sits in the middle, where the ring is, and there is
  // nothing to play while the bytes are missing: it gives the middle up.
  const gone = await bigPlay();
  check('the big play button gives up the middle while the player waits',
    gone.opacity === '0' && gone.pointer === 'none', gone);

  // The bytes arrive and playback continues.
  await page.evaluate(() => document.querySelector('#player-video').dispatchEvent(new Event('playing')));
  s = await state();
  check('the wait goes when playback continues', !s.waiting && !s.buffering, s);
  const back = await bigPlay();
  check('the big play button comes back when the wait is over', back.opacity !== '0', back);

  // A second stall shows the same state again rather than a filling ring.
  await page.evaluate(() => document.querySelector('#player-video').dispatchEvent(new Event('waiting')));
  s = await state();
  check('a second stall draws the turning ring again', s.waiting && !s.buffering, s);

  await page.evaluate(() => document.querySelector('#player-video').dispatchEvent(new Event('canplay')));
  s = await state();
  check('a stall ends when the element can play again', !s.waiting && !s.buffering, s);

  await browser.close();
  if (failures.length) {
    console.error('failed: ' + failures.join(', '));
    process.exit(1);
  }
})().catch(err => { console.error(err); process.exit(1); });
