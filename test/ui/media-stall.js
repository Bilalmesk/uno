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

  // Nothing waiting yet: no state on the stage.
  check('a player that is not waiting carries no wait state',
    !(await state()).buffering && !(await state()).waiting, await state());

  // The element stalls, which is what a seek past the downloaded part does.
  await page.evaluate(() => document.querySelector('#player-video').dispatchEvent(new Event('waiting')));
  let s = await state();
  check('a stall shows a wait on the stage', s.waiting || s.buffering, s);

  // The bytes arrive and playback continues.
  await page.evaluate(() => document.querySelector('#player-video').dispatchEvent(new Event('playing')));
  s = await state();
  check('the wait goes when playback continues', !s.waiting && !s.buffering, s);

  // A stall after playback started, with no number to show, is still a wait:
  // it gets the turning ring rather than the frozen picture.
  await page.evaluate(() => document.querySelector('#player-video').dispatchEvent(new Event('waiting')));
  s = await state();
  check('a second stall shows a wait again', s.waiting || s.buffering, s);

  await page.evaluate(() => document.querySelector('#player-video').dispatchEvent(new Event('canplay')));
  s = await state();
  check('a stall ends when the element can play again', !s.waiting && !s.buffering, s);

  await browser.close();
  if (failures.length) {
    console.error('failed: ' + failures.join(', '));
    process.exit(1);
  }
})().catch(err => { console.error(err); process.exit(1); });
