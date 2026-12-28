const puppeteer = require('puppeteer-core');

// A player that stalls because the bytes are not here yet, with nothing
// dispatched by the harness. media-stall.js proves the state machine answers a
// `waiting` event; this proves late bytes produce the same state and that
// arriving bytes clear it, which is the thing the shipped media server is for.
//
//   python3 test/ui/stub.py 8094 app-stall
//   node test/ui/media-stall-bytes.js http://127.0.0.1:8094/#peer=user:1
//
// The `app-stall` mode is the media fixture with a clip longer than the player's
// buffer and a gate on how much of it has arrived: two seconds of video are
// buffered end to end before the first frame, so there is nothing to run out of.
// run-all.sh generates that clip, because a 200 KB binary does not belong in the
// repository. The recipe, and the parameters that have to stay pinned for the
// stall to land in the same place every run:
//
//   ffmpeg -y -f lavfi -i testsrc=size=320x180:rate=15 -t 30 -c:v libx264 \
//     -preset veryfast -b:v 60k -pix_fmt yuv420p -g 15 -movflags +faststart \
//     -fflags +bitexact -flags:v +bitexact -map_metadata -1 test/ui/clip-long.mp4
//
// What matters: the rate and duration (15 fps, 30 s) fix how many frames there
// are; `-b:v 60k` with `-preset veryfast` fixes the byte rate, which is what
// puts the stall in the middle of the video; `-g 15` keeps a keyframe every
// second so the element can start decoding from what it has; `+faststart` puts
// the metadata first, without which nothing plays until the file is whole; and
// `+bitexact`/`-map_metadata -1` keep the bytes free of build stamps. Two runs
// of that line on ffmpeg 8.1.3 produced the same file, sha256 for sha256.
// The gate is a fraction of the file rather than a byte offset, so an encoder
// that makes the file a few percent larger still stalls at the same point in
// the video.
(async () => {
  const args = process.argv.slice(2);
  const opt = { url: 'http://127.0.0.1:8094', peer: 'user:1', stallMs: 20000, recoverMs: 25000 };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--url') opt.url = args[++i];
    else if (args[i] === '--peer') opt.peer = args[++i];
    else if (args[i] === '--stall-ms') opt.stallMs = Number(args[++i]);
    else if (args[i] === '--recover-ms') opt.recoverMs = Number(args[++i]);
  }
  // The suite passes the URL positionally, as it does for every harness here;
  // --url stays for a hand run.
  if (args[0] && !args[0].startsWith('--')) opt.url = args[0];
  const failures = [];
  const check = (label, ok, detail) => {
    console.log((ok ? 'ok ' : 'FAIL ') + label + ' ' + JSON.stringify(detail === undefined ? '' : detail));
    if (!ok) failures.push(label);
  };

  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--window-size=1280,900', '--autoplay-policy=no-user-gesture-required']
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    // The URL may already carry the fragment (run-all.sh passes one); appending
    // a second one leaves the page without a peer and with no messages at all,
    // which looks like a missing selector rather than a malformed address.
    const base = opt.url.split('#')[0].replace(/\/$/, '');
    await page.goto(base + '/#peer=' + encodeURIComponent(opt.peer), { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#messages .play.video', { timeout: 20000 });
    await page.click('#messages .play.video');
    await page.waitForSelector('#player[open]', { timeout: 10000 });

    const state = () => page.evaluate(() => {
      const v = document.querySelector('#player-video');
      const stage = document.querySelector('#player-stage');
      const ranges = [];
      for (let i = 0; i < v.buffered.length; i++) ranges.push([+v.buffered.start(i).toFixed(2), +v.buffered.end(i).toFixed(2)]);
      return { at: +v.currentTime.toFixed(2), ready: v.readyState, ranges,
        duration: isFinite(v.duration) ? +v.duration.toFixed(2) : null,
        waiting: stage.classList.contains('is-waiting'), buffering: stage.classList.contains('is-buffering'),
        progress: stage.style.getPropertyValue('--wait-progress').trim() };
    });

    // It has to play first, or a stall proves nothing about a player that had
    // something to play.
    await page.waitForFunction(() => document.querySelector('#player-video').currentTime > 0.5, { timeout: 20000 });
    await new Promise(r => setTimeout(r, 200));
    const playing = await state();
    check('playback starts before anything stalls', playing.at > 0.5, playing);

    // Nothing is dispatched here: the stub holds the rest of the body back.
    try {
      await page.waitForFunction(() => {
        const s = document.querySelector('#player-stage');
        return s && (s.classList.contains('is-waiting') || s.classList.contains('is-buffering'));
      }, { timeout: opt.stallMs });
    } catch (err) {
      console.log('FAIL no stall within ' + opt.stallMs + ' ms. If the clip is small enough for the player ' +
        'to buffer whole there is nothing to starve on: serve a longer one with CLIP_FILE and gate it with ' +
        'CLIP_PRESENT, as this file says at the top.');
      throw err;
    }
    const stalled = await state();
    check('the bytes running out puts the stage in the wait state with nothing dispatched',
      stalled.waiting || stalled.buffering, stalled);
    // Which of the two waits it names is not free: the app draws the turning
    // ring with a fill when it has a number to show and the plain ring when it
    // has none (paintPlayerProgress in web/static/app.js). Accepting either
    // state and stopping there is how a page that always picks the wrong one
    // passes.
    const percent = Number(stalled.progress);
    const hasNumber = stalled.progress !== '' && Number.isFinite(percent) && percent > 0 && percent < 100;
    check('the wait it picked matches whether it has a number to draw',
      stalled.buffering ? hasNumber : stalled.progress === '',
      { buffering: stalled.buffering, waiting: stalled.waiting, progress: stalled.progress });

    // A stall has to land in the middle of the video: near the start it would
    // mean the clip never played, and near the end it would mean the clip ran
    // out rather than the bytes. If the generated clip's parameters drift, this
    // is the check that says so instead of the harness passing on nothing.
    const duration = stalled.duration;
    check('the stall lands in the middle of the clip, not at its start or its end',
      duration > 0 && stalled.at > 1.5 && stalled.at < duration - 2 &&
        stalled.ranges.length && stalled.ranges[stalled.ranges.length - 1][1] < duration - 2,
      { stalled_at: stalled.at, duration, ranges: stalled.ranges });

    const shortOfData = await page.evaluate(() => document.querySelector('#player-video').readyState < 3);
    check('the element itself reports it is short of data', shortOfData, { ready: stalled.ready });
    // Two seconds, not a glance: a stage that flickers into the wait state and
    // straight back out would satisfy a shorter look while being exactly the
    // flicker this check exists to rule out.
    await new Promise(r => setTimeout(r, 2000));
    const held = await state();
    check('the picture stops while it waits', Math.abs(held.at - stalled.at) < 0.35,
      { stalled_at: stalled.at, later_at: held.at });
    check('and it is still waiting two seconds later', held.waiting || held.buffering, held);

    // The rest of the file lands and playback carries on, again with nothing
    // dispatched.
    await page.waitForFunction((from) => {
      const v = document.querySelector('#player-video');
      const s = document.querySelector('#player-stage');
      return v.currentTime > from + 0.3 && !s.classList.contains('is-waiting') && !s.classList.contains('is-buffering');
    }, { timeout: opt.recoverMs, polling: 100 }, stalled.at);
    const recovered = await state();
    check('playback carries on when the bytes arrive', recovered.at > stalled.at + 0.3, recovered);
    console.log('stalled at ' + stalled.at + 's holding ' + JSON.stringify(stalled.ranges) +
      ', recovered at ' + recovered.at + 's holding ' + JSON.stringify(recovered.ranges));
  } finally {
    await browser.close();
  }
  if (failures.length) {
    console.error('failed: ' + failures.join(', '));
    process.exit(1);
  }
})().catch(err => { console.error('media stall bytes: ' + (err && err.message)); process.exit(1); });
