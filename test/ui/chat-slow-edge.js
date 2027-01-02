// The oldest row of a chat, on a link that is slow but working.
//
// The main slow-link harness walks up through a history it never reaches the end
// of, so it cannot say what happens at the oldest row: whether the reader is
// left parked there, whether the page keeps asking for history that does not
// exist, or whether a request at the edge is answered from the cache. This runs
// against `app-small`, a history small enough to reach its oldest row while the
// link is held, and asserts the same things the main harness does: the reader
// keeps reading, and every live page the browser asks for is one the fixture
// actually held.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const puppeteer = require('puppeteer-core');

const SLOW_MS = Number(process.env.SLOW_MS || 800);
const SHOT_DIR = process.env.SHOT_DIR || path.join(os.tmpdir(), 'uno-slow-edge');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const raf = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));

async function setDelay(page, ms) {
  const out = await page.evaluate(async ({ url, value }) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ms: value }),
    });
    return { status: res.status, text: await res.text() };
  }, { url: '/test/messages-delay', value: ms });
  assert.equal(out.status, 200, `the fixture refused the delay knob at ${ms}ms: ${out.status} ${out.text}`);
  const body = JSON.parse(out.text);
  assert.equal(body.ms, ms, `the fixture set ${body.ms}ms when asked for ${ms}ms`);
  return body;
}

async function readDelay(page) {
  const out = await page.evaluate(async () => {
    const res = await fetch('/test/messages-delay');
    return { status: res.status, text: await res.text() };
  });
  assert.equal(out.status, 200, `the fixture would not report the delay knob: ${out.status} ${out.text}`);
  return JSON.parse(out.text);
}

// Every history request the page makes, kept in order, so a case can count the
// live ones and also prove that nothing at all was asked for after the moment it
// stopped sampling. The pathname and the peer are matched exactly: a substring
// test would count a request for another chat.
function recordRequests(page) {
  const list = [];
  page.on('request', (req) => {
    let url;
    try {
      url = new URL(req.url());
    } catch {
      return;
    }
    if (url.pathname !== '/api/messages') return;
    list.push({ cached: url.searchParams.get('cached') === '1', peer: url.searchParams.get('peer') });
  });
  return list;
}

const liveSince = (list, from) => list.slice(from).filter((r) => !r.cached).length;

async function startSampling(page) {
  await page.evaluate(() => {
    window.__frames = [];
    window.__sampling = true;
    const box = document.querySelector('#messages');
    const tick = () => {
      if (!window.__sampling) return;
      const pane = box.getBoundingClientRect();
      const rows = [...box.querySelectorAll('.msg')];
      const first = rows.find((row) => row.getBoundingClientRect().bottom > pane.top);
      const visible = rows.some((row) => {
        const r = row.getBoundingClientRect();
        return r.bottom > pane.top && r.top < pane.bottom;
      });
      window.__frames.push({
        t: performance.now(),
        top: Math.round(box.scrollTop),
        visible,
        first: first ? Number(first.dataset.id) : null,
        count: state.messages.length,
        hasMore: Boolean(state.hasMore),
      });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

async function stopSampling(page) {
  return page.evaluate(() => {
    window.__sampling = false;
    const frames = window.__frames || [];
    let blank = 0;
    let parked = 0;
    for (let i = 1; i < frames.length; i += 1) {
      const delta = frames[i].t - frames[i - 1].t;
      if (!frames[i].visible) blank += delta;
      if (frames[i].hasMore && frames[i].top <= 0) parked += delta;
    }
    const last = frames[frames.length - 1] || {};
    return {
      samples: frames.length,
      blankMs: Math.round(blank),
      parkedMs: Math.round(parked),
      count: last.count || 0,
      hasMore: last.hasMore === true,
      top: last.top === undefined ? -1 : last.top,
      first: last.first === undefined ? null : last.first,
    };
  });
}

async function run(page) {
  await page.setViewport({ width: 1280, height: 800 });
  await page.goto(process.argv[2] || 'http://127.0.0.1:8935/#peer=user:1', { waitUntil: 'networkidle2' });
  await page.waitForSelector('.msg');

  const requests = recordRequests(page);
  const set = await setDelay(page, SLOW_MS);
  assert.equal(set.holds, 0, 'the fixture had already held a live page before the walk began');

  // The hold is measured, not only counted: the live read takes the time and the
  // cached read does not.
  const timing = await page.evaluate(async () => {
    const cachedStart = performance.now();
    await fetch('/api/messages?peer=user:1&limit=50&cached=1');
    const cached = performance.now() - cachedStart;
    const liveStart = performance.now();
    await fetch('/api/messages?peer=user:1&limit=50');
    return { cached: Math.round(cached), live: Math.round(performance.now() - liveStart) };
  });
  assert.ok(timing.live >= SLOW_MS * 0.9,
    `the live page answered in ${timing.live}ms on a ${SLOW_MS}ms knob, so the fixture did not hold it`);
  assert.ok(timing.cached < SLOW_MS / 2,
    `the cached read took ${timing.cached}ms; the hold is meant to model the network, not the local read`);
  const reset = await setDelay(page, SLOW_MS);
  assert.equal(reset.holds, 0, 'the fixture counted a hold before the walk began');

  const centre = await page.evaluate(() => {
    const r = document.querySelector('#messages').getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  });
  await page.mouse.move(centre.x, centre.y);

  // Walk up to the oldest row with the browser's own wheel, sampling the pane
  // the whole way. The budget is generous: this fixture is three pages.
  await startSampling(page);
  const beforeWalk = requests.length;
  let steps = 0;
  for (; steps < 400; steps += 1) {
    await page.mouse.wheel({ deltaY: -40 });
    await raf(page);
    // The oldest row is reached when there is no more history and the pane is
    // at its top; a prepend anchors the reader, so those are two moments.
    const done = await page.evaluate(() => {
      const box = document.querySelector('#messages');
      return !state.hasMore && box.scrollTop <= 0;
    });
    if (done) break;
  }
  const walk = await stopSampling(page);
  const liveDuringWalk = liveSince(requests, beforeWalk);
  await sleep(SLOW_MS * 2);
  const held = await readDelay(page);

  assert.equal(walk.hasMore, false,
    `the walk did not reach the oldest row in ${steps} steps, so this fixture is not small enough`);
  assert.ok(liveDuringWalk >= 2, `reaching the oldest row asked for ${liveDuringWalk} live page(s)`);
  assert.equal(held.holds, liveDuringWalk,
    `the walk asked for ${liveDuringWalk} live page(s) and the fixture held ${held.holds}`);
  assert.equal(walk.blankMs, 0, `the pane went blank for ${walk.blankMs}ms while history was being fetched`);
  assert.ok(walk.parkedMs < SLOW_MS,
    `the reader sat at the top of the history for ${walk.parkedMs}ms on a ${SLOW_MS}ms link`);

  // At the oldest row: the oldest message is the first row on screen, and asking
  // again asks the core for nothing.
  const atOldest = await page.evaluate(() => {
    const box = document.querySelector('#messages');
    const rows = [...box.querySelectorAll('.msg')];
    const first = rows[0];
    return {
      top: Math.round(box.scrollTop),
      firstId: first ? Number(first.dataset.id) : null,
      ids: state.messages.map((m) => Number(m.msg_id)),
      hasMore: Boolean(state.hasMore),
    };
  });
  // The oldest id comes from the fixture, not from the loaded state: a route that
  // falsely marked a partial window complete would still have a smallest loaded
  // id that matched the first row on screen. `long_chat` numbers 1..N, and the
  // expected size is the fixture's own.
  const EXPECTED = Number(process.env.SMALL_CHAT || 120);
  assert.equal(atOldest.hasMore, false, 'the oldest row still claims there is more history above it');
  assert.equal(atOldest.ids.length, EXPECTED,
    `the fixture serves ${EXPECTED} messages and ${atOldest.ids.length} were loaded, so a partial window called itself complete`);
  assert.deepEqual(atOldest.ids, Array.from({ length: EXPECTED }, (_, i) => i + 1),
    'the loaded history is not the fixture\'s own 1..N in order');
  assert.equal(atOldest.firstId, 1,
    `the first row on screen is message ${atOldest.firstId}, and the fixture's oldest message is 1`);
  assert.ok(atOldest.top <= 4, `the pane is ${atOldest.top}px from the top, so the oldest row is not on screen`);

  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const shot = path.join(SHOT_DIR, 'slow-edge.png');
  await page.screenshot({ path: shot });

  // Every history request at the settled edge, cached ones included, and a
  // settle afterwards so a late one cannot slip past the sampling window.
  const beforeEdge = requests.length;
  await startSampling(page);
  for (let i = 0; i < 60; i += 1) {
    await page.mouse.wheel({ deltaY: -40 });
    await raf(page);
  }
  const edge = await stopSampling(page);
  await sleep(600);
  const atEdgeRequests = requests.length - beforeEdge;
  const liveAtEdge = liveSince(requests, beforeEdge);
  assert.equal(atEdgeRequests, 0,
    `at the oldest row the reader asked the core for ${atEdgeRequests} page(s), ${liveAtEdge} of them live`);
  assert.equal(edge.blankMs, 0, `the pane went blank for ${edge.blankMs}ms at the oldest row`);

  fs.writeFileSync(path.join(SHOT_DIR, 'slow-edge.json'), `${JSON.stringify({
    steps,
    expected: EXPECTED,
    liveDuringWalk,
    held: held.holds,
    liveAtEdge,
    timing,
    walk,
    edge,
    open: [
      'an account switch with a held response needs a two-account fixture',
      'the trusted downward boundary fetch needs a landing that starts mid-history',
    ],
    shot,
  }, null, 2)}\n`);

  console.log(`slow edge: reached the oldest row in ${steps} steps, ${liveDuringWalk} live page(s) held ${held.holds}, `
    + `${walk.parkedMs}ms parked at the top, ${walk.blankMs}ms blank over ${walk.samples} frames; `
    + `at the oldest row asked ${liveAtEdge}, ${edge.blankMs}ms blank; live ${timing.live}ms, cached ${timing.cached}ms; shot ${shot}`);
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const page = await browser.newPage();
  let bodyErr = null;
  try {
    await run(page);
  } catch (err) {
    bodyErr = err;
  }
  let restoreErr = null;
  try {
    await setDelay(page, 0);
    const after = await readDelay(page);
    assert.equal(after.ms, 0, 'the delay knob was left set');
  } catch (err) {
    restoreErr = err;
  }
  await browser.close();
  if (bodyErr || restoreErr) throw bodyErr || restoreErr;
})().catch((err) => {
  console.error('FAILED: node test/ui/chat-slow-edge.js', err);
  process.exit(1);
});
