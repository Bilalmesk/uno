// What a playing video costs the page, and what the wait ring costs while it
// turns. Neither number existed: video-player.js proves playback advances and
// media-stall.js proves the ring appears, but nothing said what either one
// spends per frame.
//
// Usage: node test/ui/player-cost.js [--url URL] [--peer KEY] [--reps N]
//
// Read it like this:
//   play_recalc_ms, play_layout_ms   style recalc and layout over 1.5 s of
//                                    playback, ring absent
//   play_p50, play_p95, play_max     frame times over the same window
//   ring_recalc_ms, ring_layout_ms   the same counters over 1.5 s with the
//                                    stage in its wait state and the ring turning
//   first_frame_ms                   click to readyState >= 2
//   played_to                        currentTime when the play window closed,
//                                    which is the proof that frames are moving
// A single rep is not a finding: run five at least.
const puppeteer = require('puppeteer-core');

function parse(argv) {
  const out = { url: 'http://127.0.0.1:8094', peer: 'user:1', reps: 3 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--url') out.url = argv[++i];
    else if (a === '--peer') out.peer = argv[++i];
    else if (a === '--reps') out.reps = Number(argv[++i]);
    else if (a === '--natural') out.natural = true;
  }
  // A positional URL first, the way every harness in this directory takes it.
  if (argv[0] && !argv[0].startsWith('--')) out.url = argv[0];
  return out;
}

const WINDOW_MS = 1500;

async function measure(browser, url, peer, ringFirst, natural) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  await page.goto(url + '/#peer=' + encodeURIComponent(peer), { waitUntil: 'domcontentloaded' });
  const card = '#messages .play.video';
  await page.waitForSelector(card, { timeout: 20000 });
  const clickedAt = Date.now();
  await page.click(card);
  await page.waitForSelector('#player[open]', { timeout: 10000 });
  await page.waitForFunction(() => document.querySelector('#player-video').readyState >= 2, { timeout: 15000 });
  const firstFrame = Date.now() - clickedAt;
  const cdp = await page.target().createCDPSession();
  await cdp.send('Performance.enable');
  const read = async () => Object.fromEntries(
    (await cdp.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]));
  const delta = (a, b, k) => +(((b[k] || 0) - (a[k] || 0)) * 1000).toFixed(1);
  const window1 = () => page.evaluate(async (ms) => {
    const frames = [];
    let last = performance.now();
    const end = last + ms;
    await new Promise((resolve) => {
      const tick = () => {
        const now = performance.now();
        frames.push(now - last);
        last = now;
        if (now < end) requestAnimationFrame(tick); else resolve();
      };
      requestAnimationFrame(tick);
    });
    const v = document.querySelector('#player-video');
    return { frames, at: v.currentTime, ready: v.readyState, paused: v.paused,
      stage: document.querySelector('#player-stage').className };
  }, WINDOW_MS);

  const p0 = await read();
  const play = await window1();
  const p1 = await read();

  // The ring. By default the element reports a stall the way a seek past the
  // downloaded part does. With --natural nothing is dispatched: the stub holds
  // the rest of the body back, so the state has to come from bytes that have
  // not arrived, which is the thing a dispatched event cannot prove.
  let stalledAt = null, stalledAtTime = null;
  if (natural) {
    const t0 = Date.now();
    await page.waitForFunction(() => {
      const s = document.querySelector('#player-stage');
      return s && (s.classList.contains('is-waiting') || s.classList.contains('is-buffering'));
    }, { timeout: 20000 });
    stalledAt = Date.now() - t0;
    stalledAtTime = await page.evaluate(() => +document.querySelector('#player-video').currentTime.toFixed(2));
  } else {
    await page.evaluate(() => document.querySelector('#player-video').dispatchEvent(new Event('waiting')));
  }
  await new Promise(r => setTimeout(r, 50));
  const ringState = await page.evaluate(() => document.querySelector('#player-stage').className);
  // Paired, in the same page and the same stall: the ring turning, then the
  // ring held still by a style tag, with the order swapped each rep so neither
  // window always pays for being second.
  const kill = '.player-stage.is-waiting::after { animation: none !important; }';
  const ringWindow = async (withAnim) => {
    let tag = null;
    if (!withAnim) tag = await page.addStyleTag({ content: kill });
    const a = await read();
    const w = await window1();
    const b = await read();
    if (tag) await tag.evaluate(n => n.remove());
    return { recalc: delta(a, b, 'RecalcStyleDuration'), layout: delta(a, b, 'LayoutDuration'),
      p50: 0, p95: 0, max: 0, frames: w.frames };
  };
  const first = await ringWindow(ringFirst);
  const second = await ringWindow(!ringFirst);
  const ring = ringFirst ? first : second;
  const still = ringFirst ? second : first;

  const stats = (frames) => {
    const s = [...frames].sort((a, b) => a - b);
    return { p50: +s[Math.floor(0.5 * s.length)].toFixed(1),
      p95: +s[Math.floor(0.95 * s.length)].toFixed(1),
      max: +s[s.length - 1].toFixed(1) };
  };
  const ps = stats(play.frames);
  await page.close();
  return {
    firstFrame,
    playedTo: +play.at.toFixed(2),
    ready: play.ready,
    playing: !play.paused,
    ringShown: /is-waiting|is-buffering/.test(ringState || ''),
    still: { recalc: still.recalc, layout: still.layout },
    stalledAt, stalledAtTime,
    play: { recalc: delta(p0, p1, 'RecalcStyleDuration'), layout: delta(p0, p1, 'LayoutDuration'), ...ps },
    ring: { recalc: ring.recalc, layout: ring.layout }
  };
}

(async () => {
  const opts = parse(process.argv.slice(2));
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--window-size=1280,900', '--autoplay-policy=no-user-gesture-required']
  });
  try {
    for (let i = 0; i < opts.reps; i++) {
      const m = await measure(browser, opts.url, opts.peer, i % 2 === 0, opts.natural);
      console.log(`rep ${i + 1}: first frame ${m.firstFrame} ms, played to ${m.playedTo}s ` +
        `(ready ${m.ready}, ${m.playing ? 'playing' : 'PAUSED'}) | ` +
        `play recalc ${m.play.recalc} ms, layout ${m.play.layout} ms, p50 ${m.play.p50}, p95 ${m.play.p95}, max ${m.play.max} | ` +
        `ring ${m.ringShown ? 'up' : 'ABSENT'} recalc ${m.ring.recalc} ms, layout ${m.ring.layout} ms | same stall with the ring held still recalc ${m.still.recalc} ms, layout ${m.still.layout} ms` +
        (m.stalledAt === null ? '' : ` | stall arrived from the bytes after ${m.stalledAt} ms at ${m.stalledAtTime}s`));
    }
  } finally {
    await browser.close();
  }
})().catch(err => { console.error('player cost: ' + (err && err.message)); process.exit(1); });
