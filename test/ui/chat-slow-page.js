// What a person sees while a page is in flight on a slow link, and the proof
// that the link was actually slow.
//
// The core here answers the live history page after 800ms, which is a bad
// network rather than a broken one. A reader scrolling up through a long chat
// must keep reading: the rows already on screen stay, and the list does not park
// them at the top of the history with nothing to read while a page is coming.
// The cached read is never held, so this measures paging, not opening.
//
// Two things this harness refuses to do, because the first version did both:
// it does not clear the delay before the case that depends on the delay, and it
// does not accept "the reader kept reading" as evidence that the fixture held
// anything. The fixture counts the live pages it holds; this asserts on that
// count against the requests the browser actually made.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const puppeteer = require('puppeteer-core');

// SLOW_MS can be lowered for a control run that proves the held-page assertion
// can go red: at 0 the fixture holds nothing and the case must fail on the
// count, not pass quietly.
const SLOW_MS = Number(process.env.SLOW_MS || 800);
const SHOT_DIR = process.env.SHOT_DIR || path.join(os.tmpdir(), 'uno-slow-page');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The knob, and the failure when the fixture does not take it. A harness that
// ignores this answer reports numbers that are conditional on a setting nobody
// checked.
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

// Every live history page the browser asks for. The cached read is not counted:
// in the real core that is local SQLite and is never the slow part.
function countLiveRequests(page) {
  const counter = { n: 0 };
  page.on('request', (req) => {
    const url = req.url();
    if (url.includes('/api/messages') && !url.includes('cached=1')) counter.n += 1;
  });
  return counter;
}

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
    let stall = 0;
    let blank = 0;
    for (let i = 1; i < frames.length; i += 1) {
      const delta = frames[i].t - frames[i - 1].t;
      if (!frames[i].visible) blank += delta;
      if (frames[i].hasMore && frames[i].top <= 0) stall += delta;
    }
    const last = frames[frames.length - 1] || {};
    return {
      samples: frames.length,
      stallMs: Math.round(stall),
      blankMs: Math.round(blank),
      count: last.count || 0,
      hasMore: last.hasMore === true,
      top: last.top === undefined ? -1 : last.top,
      first: last.first === undefined ? null : last.first,
    };
  });
}

// The reading position, as a person would see it: which row is under the top of
// the pane, and how far the pane has been scrolled.
async function anchor(page) {
  return page.evaluate(() => {
    const box = document.querySelector('#messages');
    const pane = box.getBoundingClientRect();
    const row = [...box.querySelectorAll('.msg')].find((r) => r.getBoundingClientRect().bottom > pane.top);
    return {
      top: Math.round(box.scrollTop),
      first: row ? Number(row.dataset.id) : null,
      count: state.messages.length,
    };
  });
}

const raf = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));

async function run(page) {
  await page.setViewport({ width: 1280, height: 800 });
  await page.goto(process.argv[2] || 'http://127.0.0.1:8934/#peer=user:1', { waitUntil: 'networkidle2' });
  await page.waitForSelector('.msg');

  const live = countLiveRequests(page);

  // Setup, not measurement: fill the list at full speed so the reader has
  // somewhere to walk. Nothing in this block is asserted on as a timing.
  const ready = await page.evaluate(async () => {
    const box = document.querySelector('#messages');
    const deadline = performance.now() + 20000;
    while (performance.now() < deadline && state.messages.length < 300) {
      const before = state.messages.length;
      box.dispatchEvent(new WheelEvent('wheel', { deltaY: -12, bubbles: true }));
      box.scrollTop = 0;
      box.dispatchEvent(new Event('scroll'));
      while (performance.now() < deadline && state.messages.length === before) {
        await new Promise((r) => requestAnimationFrame(r));
      }
    }
    return state.messages.length;
  });
  assert.ok(ready >= 300, `the fixture served enough history to walk through (${ready} messages)`);

  // 1. The knob takes, and it starts with nothing held.
  const set = await setDelay(page, SLOW_MS);
  assert.equal(set.holds, 0, 'the fixture had already held a live page before the walk began');

  // The hold is measured, not just counted: the live read has to actually take
  // the time, and the cached read has to not take it. A counter alone would
  // pass against a fixture that kept the count and dropped the sleep.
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
  // Those two reads are setup for the measurement; the counter starts again.
  const reset = await setDelay(page, SLOW_MS);
  assert.equal(reset.holds, 0, 'the fixture counted a hold before the walk began');

  // 2. Walk up with the browser's own wheel. main gates its prefetch lead on a
  // trusted gesture, and a synthetic WheelEvent is not one - a harness that
  // fakes the gesture measures the 160px fallback and calls it the app.
  await page.evaluate(() => {
    const box = document.querySelector('#messages');
    box.scrollTop = Math.round(box.clientHeight * 3.5);
  });
  await startSampling(page);
  const liveBeforeWalk = live.n;
  const centre = await page.evaluate(() => {
    const r = document.querySelector('#messages').getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  });
  await page.mouse.move(centre.x, centre.y);
  // A wheel notch a person would actually turn, so the walk crosses more than
  // one page: a case that only ever asks for a single page is not a paging case.
  for (let i = 0; i < 500; i += 1) {
    await page.mouse.wheel({ deltaY: -24 });
    await raf(page);
  }
  const walk = await stopSampling(page);
  const liveDuringWalk = live.n - liveBeforeWalk;
  await sleep(SLOW_MS * 2);
  const held = await readDelay(page);

  // 3. The link was slow, proved from both ends: the browser asked for N live
  // pages, and the fixture held N of them. Without this the case would pass on a
  // fixture that held nothing at all.
  assert.ok(liveDuringWalk >= 2,
    `the walk asked for ${liveDuringWalk} live page(s); one page is not a paging case`);
  assert.equal(held.holds, liveDuringWalk,
    `the walk asked for ${liveDuringWalk} live page(s) and the fixture held ${held.holds}`);
  // What the person sees, asserted rather than printed. Parked for a whole hold
  // at the top of the history means the page was only asked for on arrival at
  // the edge; blank means there was nothing to read while it came.
  assert.equal(walk.blankMs, 0, `the pane went blank for ${walk.blankMs}ms while a page was in flight`);
  assert.ok(walk.stallMs < SLOW_MS,
    `the reader sat at the top of the history for ${walk.stallMs}ms on a ${SLOW_MS}ms link, `
    + 'which is a page asked for at the edge rather than ahead of it');

  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const shot = path.join(SHOT_DIR, 'slow-page.png');
  await page.screenshot({ path: shot });

  // 4. A reader who stops moving must fetch nothing, and the delay stays on for
  // this case - it is the case that would chain if a prepend kept asking.
  const before = await anchor(page);
  const liveBeforeRest = live.n;
  await sleep(1200);
  const after = await anchor(page);
  const liveDuringRest = live.n - liveBeforeRest;
  assert.equal(liveDuringRest, 0, `a reader who stopped moving asked for ${liveDuringRest} more live page(s)`);
  assert.equal(after.count, before.count, `a reader who stopped moving gained ${after.count - before.count} row(s)`);
  assert.equal(after.top, before.top, 'the pane moved while the reader sat still');
  assert.equal(after.first, before.first, 'the row under the reader changed while they sat still');

  // 5. One history, no duplicates and no hole in it.
  const ids = await page.evaluate(() => state.messages.map((m) => Number(m.msg_id)));
  const unique = new Set(ids).size;
  assert.equal(unique, ids.length, `${ids.length - unique} duplicate row id(s) in the loaded history`);
  const sorted = [...ids].sort((a, b) => a - b);
  assert.equal(sorted[sorted.length - 1] - sorted[0], sorted.length - 1,
    'the loaded history has a hole in it, so a page was merged out of order');
  // Sorting first would hide a wrong order, so the order on screen is asserted
  // on its own: a page merged into the wrong place can still sort into a run.
  const ascending = ids.every((id, i) => i === 0 || id > ids[i - 1]);
  assert.ok(ascending, 'the loaded history is out of order on screen');

  // 6. Downwards, on the same slow link. A fresh open already holds every row
  // below the reader, so this walks inside loaded history: it asserts the pane
  // stays readable and that any live page it does ask for is held. The downward
  // boundary fetch is a different case (an unread landing or a jump into older
  // history) and is not exercised here.
  await page.evaluate(() => {
    const box = document.querySelector('#messages');
    box.scrollTop = box.scrollHeight;
  });
  await startSampling(page);
  const liveBeforeDown = live.n;
  for (let i = 0; i < 120; i += 1) {
    await page.mouse.wheel({ deltaY: 120 });
    await raf(page);
  }
  const down = await stopSampling(page);
  const liveDown = live.n - liveBeforeDown;
  await sleep(SLOW_MS * 2);
  const heldDown = await readDelay(page);
  assert.equal(down.blankMs, 0, `the pane went blank for ${down.blankMs}ms walking down a slow link`);
  assert.equal(heldDown.holds - held.holds, liveDown,
    `the downward walk asked for ${liveDown} live page(s) and the fixture held ${heldDown.holds - held.holds}`);
  assert.ok(liveDown === 0 || heldDown.holds > held.holds,
    'the downward walk asked for a page the fixture never held');

  // 7. Keyboard traversal: the same pane, moved by the key a person would use.
  await page.evaluate(() => document.querySelector('#messages').focus());
  await startSampling(page);
  for (let i = 0; i < 30; i += 1) {
    await page.keyboard.press('PageUp');
    await raf(page);
  }
  const keys = await stopSampling(page);
  assert.equal(keys.blankMs, 0, `the pane went blank for ${keys.blankMs}ms under PageUp`);

  // 8. The end of what is loaded: further scrolling must ask the core for
  // nothing and leave the pane readable. This is the readable-edge half of
  // Dot's missing-edge case; the oldest-edge half needs a fixture small enough
  // to reach the oldest row on a held link, and is not in this file yet.
  // Walk to the bottom rather than setting it once: the pane can grow under the
  // scroll while the newest rows mount.
  await page.evaluate(async () => {
    const box = document.querySelector('#messages');
    const deadline = performance.now() + 5000;
    while (performance.now() < deadline) {
      box.scrollTop = box.scrollHeight;
      await new Promise((r) => requestAnimationFrame(r));
      if (box.scrollHeight - box.scrollTop - box.clientHeight <= 1) break;
    }
  });
  const atNewest = await page.evaluate(() => {
    const box = document.querySelector('#messages');
    const rows = [...box.querySelectorAll('.msg')];
    const last = rows[rows.length - 1];
    const newest = state.messages[state.messages.length - 1];
    return {
      fromBottom: Math.round(box.scrollHeight - box.scrollTop - box.clientHeight),
      lastId: last ? Number(last.dataset.id) : null,
      newestId: newest ? Number(newest.msg_id) : null,
    };
  });
  assert.ok(atNewest.fromBottom <= 4,
    `the pane is ${atNewest.fromBottom}px from the bottom, so the newest row is not on screen`);
  assert.equal(atNewest.lastId, atNewest.newestId,
    'the last row on screen is not the newest message, so "no more to ask for" is not the case being measured');
  const liveBeforeEdge = live.n;
  await startSampling(page);
  for (let i = 0; i < 60; i += 1) {
    await page.mouse.wheel({ deltaY: 120 });
    await raf(page);
  }
  const edge = await stopSampling(page);
  const liveAtEdge = live.n - liveBeforeEdge;
  assert.equal(liveAtEdge, 0, `at the newest row the reader asked for ${liveAtEdge} more live page(s)`);
  assert.equal(edge.blankMs, 0, `the pane went blank for ${edge.blankMs}ms at the newest row`);

  fs.writeFileSync(path.join(SHOT_DIR, 'slow-page.json'), `${JSON.stringify({
    held: held.holds,
    liveDuringWalk,
    liveDuringRest,
    liveDown,
    liveAtEdge,
    walk,
    down,
    keys,
    edge,
    timing,
    open: [
      'the oldest edge on a held link needs a fixture small enough to reach it',
      'an account switch with a held response needs a long chat on two accounts',
      'the trusted downward boundary fetch is not exercised here',
    ],
    shot,
  }, null, 2)}\n`);

  console.log(`slow page: ${walk.count} messages, ${liveDuringWalk} live page(s) held ${held.holds}, `
    + `${walk.stallMs}ms parked at the top, ${walk.blankMs}ms blank over ${walk.samples} frames; `
    + `still reader fetched ${liveDuringRest}; down ${down.blankMs}ms blank; keys ${keys.blankMs}ms blank; `
    + `newest edge asked ${liveAtEdge}; live ${timing.live}ms, cached ${timing.cached}ms; shot ${shot}`);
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
  // The knob is put back whatever happened, including when a case threw.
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
  console.error('FAILED: node test/ui/chat-slow-page.js', err);
  process.exit(1);
});
