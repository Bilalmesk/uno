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
  globalThis.__probeMedia = [];
  window.ipc = { postMessage(raw) {
    const req = JSON.parse(raw);
    const path = String(req.path || '');
    if (path.startsWith('/api/media-b64')) {
      globalThis.__probeMedia.push({path,mode});
      if (mode === 'hang') return; // never answered, on purpose
      setTimeout(() => window.__unoReply(req.id, 200, { mime: 'image/png', data: png }, req.account_scope), 300);
      return;
    }
    fetch(path, { method: req.method || 'GET' })
      .then((r) => r.json().catch(() => ({})).then((body) => window.__unoReply(req.id, r.status, body, req.account_scope)))
      .catch(() => window.__unoReply(req.id, 500, {}, req.account_scope));
  } };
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

    async function observe(page, label) {
      const snapshot = await page.evaluate(() => ({
        viewport: innerHeight, requests: globalThis.__probeMedia,
        rows: [...document.querySelectorAll('.msg .inline-preview')].map(el => {
          const r=el.getBoundingClientRect();
          return {id:el.closest('.msg').dataset.id,state:el.dataset.state,top:r.top,bottom:r.bottom};
        }),
      }));
      console.log(label+'_PROBE', JSON.stringify(snapshot));
    }
    async function prepare(page) {
      await page.waitForSelector('.msg .inline-preview');
      if (process.env.PROBE_SCROLL_PHOTO === '1') {
        await page.$eval('.msg[data-id="411"] .inline-preview', el => el.scrollIntoView({block:'center'}));
      }
    }
    let failure = null;
    const hanging = await open(browser, url, 'hang');
    try {
      await prepare(hanging.page);
      await hanging.page.waitForFunction(
        () => document.querySelector('.msg .inline-preview[data-state="failed"]'),
        { timeout: DEADLINE_MS + 8000 });
      assert.equal(await hanging.page.evaluate(() =>
        document.querySelectorAll('.msg .inline-preview[data-state="loading"]').length), 0);
      const named = hanging.warnings.filter((w) => /did not answer within/.test(w));
      assert.equal(named.length > 0, true);
      assert.match(named[0], /\/api\/media-b64 user:\d+\/\d+ .*did not answer within 1s/);
    } catch(err) {
      failure=err;
      console.log('HANG_ERROR', err.message);
    } finally {
      await observe(hanging.page,'HANG');
    }
    const late = await open(browser, url, 'late');
    try {
      await prepare(late.page);
      await late.page.waitForFunction(
        () => document.querySelector('.msg .inline-preview[data-state="ready"]'),
        { timeout: DEADLINE_MS + 8000 });
      assert.equal(late.warnings.filter((w) => /did not answer within/.test(w)).length, 0);
    } catch(err) {
      failure = failure || err;
      console.log('LATE_ERROR',err.message);
    } finally {
      await observe(late.page,'LATE');
    }
    if (failure) throw failure;

    console.log(`Media deadline: a request that never answers fails by name at ${DEADLINE_MS}ms, and a late answer inside the deadline still renders.`);
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
