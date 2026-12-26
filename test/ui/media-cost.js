// What opening a chat full of media costs, and what scrolling it costs.
//
// The plain-text fixtures cannot answer this: a photo row is a decode, a layout
// at a real aspect ratio and a swap from the blurred stripped preview to the
// full picture, none of which a text bubble does. This measures the page
// against the stub's `app-heavy` mode, whose first screen is 1600x1200 photos.
//
// Usage: node test/ui/media-cost.js [--url URL] [--peer KEY] [--reps N]
//        node test/ui/media-cost.js --compare URL_A URL_B --reps 5
//
// Read it like this:
//   fcp_ms        first contentful paint, from the page's own paint entries
//   first_row_ms  first message row in the DOM after navigation started
//   thumb_ms      the first photo box painted with its blurred stripped preview
//   full_ms       the same box holding the full decode (0 if it never arrived)
//   worst_gap_ms  the longest frame gap in the second and a half after the first
//                 row: the decode a person would feel as a hitch on open
//   recalc_ms, layout_ms, p95, max  the same scroll numbers as css-recalc-cost
//
// A single rep is not a finding: run five at least, and alternate two pages with
// --compare so the machine's own drift lands on both.
const puppeteer = require('puppeteer-core');

function parse(argv) {
  const out = { url: 'http://127.0.0.1:8099', peer: 'user:1', reps: 3, compare: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--url') out.url = argv[++i];
    else if (a === '--peer') out.peer = argv[++i];
    else if (a === '--reps') out.reps = Number(argv[++i]);
    else if (a === '--compare') out.compare = [argv[++i], argv[++i]];
  }
  return out;
}

async function measure(browser, url, peer) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  const started = Date.now();
  await page.goto(url + '/#peer=' + encodeURIComponent(peer), { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#messages .msg', { timeout: 30000 });
  const firstRow = Date.now() - started;
  const opening = await page.evaluate(async () => {
    const fcp = (performance.getEntriesByType('paint').find((e) => e.name === 'first-contentful-paint') || {}).startTime || 0;
    const gaps = [];
    let last = performance.now();
    // Two moments worth telling apart: the photo box painted (it carries the
    // blurred stripped preview when it has one), and the box reaching
    // data-state="ready" with the full decode in it. The gap between them is
    // what a person sees as the picture sharpening, and the decode is what can
    // drop a frame.
    let thumbAt = 0, fullAt = 0;
    const deadline = performance.now() + 1500;
    await new Promise((resolve) => {
      const tick = () => {
        const now = performance.now();
        gaps.push(now - last);
        last = now;
        if (!thumbAt && document.querySelector('#messages .msg .shot')) thumbAt = now;
        if (!fullAt && document.querySelector('#messages .msg .shot[data-state="ready"]')) fullAt = now;
        if (now < deadline) requestAnimationFrame(tick);
        else resolve();
      };
      requestAnimationFrame(tick);
    });
    return { fcp, thumb: thumbAt, full: fullAt, worstGap: Math.max(...gaps) };
  });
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
      const t0 = performance.now();
      box.scrollTop = Math.max(0, box.scrollTop - 260);
      await new Promise((done) => requestAnimationFrame(done));
      frames.push(performance.now() - t0);
    }
    return { frames, rows: document.querySelectorAll('#messages .msg').length,
      photos: document.querySelectorAll('#messages .msg .shot').length };
  });
  const after = await read();
  await page.close();
  const delta = (name) => +(((after[name] || 0) - (before[name] || 0)) * 1000).toFixed(1);
  const sorted = [...scroll.frames].sort((a, b) => a - b);
  return {
    fcp: Math.round(opening.fcp),
    firstRow,
    thumb: Math.round(opening.thumb || 0),
    full: Math.round(opening.full || 0),
    worstGap: +opening.worstGap.toFixed(1),
    rows: scroll.rows,
    photos: scroll.photos,
    recalc: delta('RecalcStyleDuration'),
    layout: delta('LayoutDuration'),
    p50: +sorted[Math.floor(0.5 * sorted.length)].toFixed(1),
    p95: +sorted[Math.floor(0.95 * sorted.length)].toFixed(1),
    max: +sorted[sorted.length - 1].toFixed(1)
  };
}

function line(label, m) {
  return `${label}: fcp ${m.fcp} ms, first row ${m.firstRow} ms, thumb ${m.thumb} ms, full ${m.full} ms, ` +
    `worst gap ${m.worstGap} ms | scroll recalc ${m.recalc} ms, layout ${m.layout} ms, ` +
    `rows ${m.rows}, photos ${m.photos}, p50 ${m.p50}, p95 ${m.p95}, max ${m.max}`;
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
  console.error('media cost: ' + (error && error.message));
  process.exit(1);
});
