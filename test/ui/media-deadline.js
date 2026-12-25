const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// A media request that never answers used to leave the card on "Loading
// preview…" for ever, which is the bug that started all of this. The deadline is
// what turns that into something a person can see, so it is exercised here
// rather than inspected.
//
// The deadline lives on the window's pipe, not on the fetch fallback a plain
// browser uses, so this harness installs the pipe over the stub: every request is
// answered from the stub except the media one, which is either never answered or
// answered late.
const DEADLINE_MS = 1200;
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

// Runs inside the page before any script: the pipe, and the mode it answers in.
function pipe(deadline, png, mode) {
  globalThis.__unoMediaDeadlineMs = deadline;
  window.ipc = { postMessage(raw) {
    const req = JSON.parse(raw);
    const path = String(req.path || '');
    if (path.startsWith('/api/media-b64')) {
      if (mode === 'hang') return; // never answered, on purpose
      setTimeout(() => window.__unoReply(req.id, 200, { mime: 'image/png', data: png }, req.account_scope), 300);
      return;
    }
    fetch(path, { method: req.method || 'GET' })
      .then((r) => r.json().catch(() => ({})).then((body) => window.__unoReply(req.id, r.status, body, req.account_scope)))
      .catch(() => window.__unoReply(req.id, 500, {}, req.account_scope));
  } };
}

// The card loads when it comes near the viewport, so the test has to put it
// there - and has to start it away from the viewport first, or a list that
// happens to keep the card in view would make this test pass without ever
// exercising the approach. Scrolling to the top of a real list leaves the
// media cards far below, which is the state this test is about.
async function cardInView(page) {
  await page.evaluate(() => {
    const list = document.querySelector('#messages');
    if (list) list.scrollTop = 0;
  });
  await new Promise((r) => setTimeout(r, 50));
  const outOfView = await page.evaluate(() => {
    const card = document.querySelector('.msg .inline-preview');
    if (!card) return null;
    const box = card.getBoundingClientRect();
    return box.top >= innerHeight + 240 || box.bottom <= -240;
  });
  assert.equal(outOfView, true,
    'the preview card starts out of view, so what follows measures loading on approach');
  await page.evaluate(() => {
    const card = document.querySelector('.msg .inline-preview');
    if (card) card.scrollIntoView({ block: 'center' });
  });
}

async function open(browser, url, mode) {
  const page = await browser.newPage();
  const warnings = [];
  page.on('console', (m) => { if (m.type() === 'warning' || m.type() === 'warn') warnings.push(m.text()); });
  await page.evaluateOnNewDocument(pipe, DEADLINE_MS, PNG, mode);
  await page.goto(url, { waitUntil: 'networkidle2' });
  return { page, warnings };
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const url = process.argv[2];

    // 1. A request that never answers fails at the deadline, by name.
    const hanging = await open(browser, url, 'hang');
    await hanging.page.waitForSelector('.msg .inline-preview');
    await cardInView(hanging.page);
    await hanging.page.waitForFunction(
      () => document.querySelector('.msg .inline-preview[data-state="failed"]'),
      { timeout: DEADLINE_MS + 8000 });
    assert.equal(await hanging.page.evaluate(() =>
      document.querySelectorAll('.msg .inline-preview[data-state="loading"]').length), 0,
    'a request that never answers must not leave the card loading for ever');
    const named = hanging.warnings.filter((w) => /did not answer within/.test(w));
    assert.equal(named.length > 0, true, 'the deadline names the request instead of failing silently');
    assert.match(named[0], /\/api\/media-b64 user:\d+\/\d+ .*did not answer within 1s/,
      'the warning names the route, the chat, the message and the deadline');

    // 2. A request that answers late, but inside the deadline, still renders.
    const late = await open(browser, url, 'late');
    await late.page.waitForSelector('.msg .inline-preview');
    await cardInView(late.page);
    await late.page.waitForFunction(
      () => document.querySelector('.msg .inline-preview[data-state="ready"]'),
      { timeout: DEADLINE_MS + 8000 });
    assert.equal(late.warnings.filter((w) => /did not answer within/.test(w)).length, 0,
      'an answer inside the deadline must not produce the deadline error');

    console.log(`Media deadline: a request that never answers fails by name at ${DEADLINE_MS}ms, and a late answer inside the deadline still renders.`);
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
