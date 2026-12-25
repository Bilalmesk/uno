// What the engine spends on a scroll, read from its own counters.
//
// This is the manual measurement behind scripts/check-css-has-anchors.py. The
// check knows which selectors are expensive by construction; this says what a
// page actually spent, which is the only way to tell whether a change moved
// anything. Run it by hand before merging a change that touches the message
// list, on a quiet machine, against the same page before and after.
//
// It is deliberately not in run-all.sh: it needs a long chat, a quiet box and a
// fixed window size, and a flaky red on a smoothness number teaches people to
// ignore the number.
//
// Usage: node test/ui/css-recalc-cost.js [--url URL] [--peer KEY] [--reps N]
//        node test/ui/css-recalc-cost.js --compare URL_A URL_B
//
//   --url     page to measure, default http://127.0.0.1:8099
//   --peer    conversation key in the hash, default peer:1
//   --reps    scrolls to run, default 3
//   --compare two pages, measured alternately so the machine's own drift lands
//             on both sides rather than on one
//
// The page must have a long conversation open and its message list in #messages,
// the way the app builds it. What to read:
//
//   recalc_ms   style recalculation over the scroll. This is the number that
//               moves when a selector is expensive: one :has() anchored on
//               .chat-pane measured 65.6-70.1 ms against 12-22 ms with the
//               message area's :has() rules removed, at 250 rows in the DOM.
//   recalc_count  how many recalculations that was spread over, so the two
//               numbers can be read together
//   layout_ms   forced layout over the same scroll
//   p95, max    frame times, for what a person would feel. Blunter than recalc:
//               a single rule's cost hides inside the frame noise at this size.
//
// A reference run, 10,000 messages loaded, 250 rows in the DOM, 60 steps of
// 260 px on a 1280x900 window: recalc 65.6-70.1 ms over 93-95 recalculations,
// layout 14-16 ms, p50 16.6-16.7 ms, p95 24.1-27.3 ms.
const puppeteer = require('puppeteer-core');

function parse(argv) {
  const out = { url: 'http://127.0.0.1:8099', peer: 'peer:1', reps: 3, compare: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--url') out.url = argv[++i];
    else if (a === '--peer') out.peer = argv[++i];
    else if (a === '--reps') out.reps = Number(argv[++i]);
    else if (a === '--compare') { out.compare = [argv[++i], argv[++i]]; }
  }
  return out;
}

async function measure(browser, url, peer) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  await page.goto(url + '/#peer=' + encodeURIComponent(peer), { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#messages .msg', { timeout: 20000 });
  // The app opens the conversation from the hash; wait until it has painted.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const cdp = await page.target().createCDPSession();
  await cdp.send('Performance.enable');
  const read = async () => Object.fromEntries(
    (await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  const before = await read();
  const scroll = await page.evaluate(async () => {
    const box = document.querySelector('#messages');
    box.scrollTop = box.scrollHeight;
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const frames = [];
    for (let i = 0; i < 60; i++) {
      const started = performance.now();
      box.scrollTop = Math.max(0, box.scrollTop - 260);
      await new Promise((done) => requestAnimationFrame(done));
      frames.push(performance.now() - started);
    }
    return { frames, rows: document.querySelectorAll('#messages .msg').length };
  });
  const after = await read();
  await page.close();
  const delta = (name) => +(((after[name] || 0) - (before[name] || 0)) * 1000).toFixed(1);
  const sorted = [...scroll.frames].sort((a, b) => a - b);
  return {
    rows: scroll.rows,
    recalc_ms: delta('RecalcStyleDuration'),
    recalc_count: after.RecalcStyleCount - before.RecalcStyleCount,
    layout_ms: delta('LayoutDuration'),
    layout_count: after.LayoutCount - before.LayoutCount,
    p50: +sorted[Math.floor(0.5 * sorted.length)].toFixed(1),
    p95: +sorted[Math.floor(0.95 * sorted.length)].toFixed(1),
    max: +sorted[sorted.length - 1].toFixed(1)
  };
}

function line(label, m) {
  return `${label}: recalc ${m.recalc_ms} ms over ${m.recalc_count} recalcs, ` +
    `layout ${m.layout_ms} ms, rows ${m.rows}, p50 ${m.p50}, p95 ${m.p95}, max ${m.max}`;
}

(async () => {
  const opts = parse(process.argv.slice(2));
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--window-size=1280,900']
  });
  try {
    if (opts.compare.length === 2) {
      // Alternate, so a machine that speeds up or slows down mid-run lands on
      // both sides instead of flattering one of them.
      for (let i = 0; i < opts.reps; i++) {
        console.log(line(`A rep ${i + 1}`, await measure(browser, opts.compare[0], opts.peer)));
        console.log(line(`B rep ${i + 1}`, await measure(browser, opts.compare[1], opts.peer)));
      }
    } else {
      for (let i = 0; i < opts.reps; i++) {
        console.log(line(`rep ${i + 1}`, await measure(browser, opts.url, opts.peer)));
      }
    }
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error('recalc cost: ' + (error && error.message));
  process.exit(1);
});
