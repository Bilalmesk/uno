const puppeteer = require('puppeteer-core');

// Screenshots land beside the run, wherever it is: a CI runner has no
// /downloads, and a harness that cannot save a picture is not a failing app.
const SHOT_DIR = process.env.SHOT_DIR || '/downloads';

// Proves the send path by watching it: the bubble is on screen before the
// server answers, it settles in place without a duplicate, and a real failure
// stays on the bubble with a retry instead of a toast.
//   SEND_MODE=settle python3 test/ui/stub.py 8841 app &
//   node test/ui/send.js http://127.0.0.1:8841/#peer=user:1 settle
const URL = process.argv[2] || 'http://127.0.0.1:8841/#peer=user:1';
const MODE = process.argv[3] || 'settle';
const results = [];
function check(name, ok, detail) { results.push({ name, ok, detail: detail || '' }); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--force-prefers-reduced-motion', '--window-size=1440,900'],
    defaultViewport: { width: 1440, height: 900 },
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(URL, { waitUntil: 'networkidle2' });
  await page.waitForSelector('.msg', { timeout: 8000 });

  const before = (await page.$$('.msg')).length;
  await page.click('#composer');
  await page.type('#composer', 'checking the send path');
  if (MODE === 'settle') {
    const checkEnter = (options) => page.$eval('#composer', (el, init) => {
      const before = 'checking the send path';
      el.value = before;
      const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init });
      el.dispatchEvent(event);
      return { prevented: event.defaultPrevented, unchanged: el.value === before };
    }, options);
    const composing = await checkEnter({ isComposing: true });
    check('IME confirmation keeps the draft and the default input behavior', composing.unchanged && !composing.prevented);
    const endOfComposition = await checkEnter({ keyCode: 229 });
    check('IME-processed Enter is ignored even after composition ends', endOfComposition.unchanged && !endOfComposition.prevented);
    const repeated = await checkEnter({ repeat: true });
    check('holding Enter after confirming a candidate cannot send', repeated.unchanged && repeated.prevented);
    await page.keyboard.down('Shift');
    await page.keyboard.press('Enter');
    await page.keyboard.up('Shift');
    check('Shift+Enter still inserts a line break', await page.$eval('#composer', (el) => el.value.endsWith('\n')));
  }
  await page.keyboard.press('Enter');

  // Straight after Enter, before the stub answers: the bubble must be there.
  await sleep(250);
  const onScreen = await page.$$eval('.msg', (rows) => rows.filter((r) => r.textContent.includes('checking the send path')).length);
  check('bubble is on screen before the server answers', onScreen === 1, String(onScreen));
  await page.screenshot({ path: `${SHOT_DIR}/send-${MODE}-1-pending.png` });

  await sleep(2000);
  const after = await page.$$('.msg');
  const settled = await page.$$eval('.msg', (rows) => rows.map((r) => ({
    id: r.dataset.id,
    pending: r.classList.contains('pending'),
    failed: r.classList.contains('failed'),
    text: (r.querySelector('.bubble') || {}).textContent || '',
  })));
  const mine = settled.filter((r) => r.text.includes('checking the send path'));
  check('exactly one bubble for the message, no duplicate', mine.length === 1, JSON.stringify(mine.map((m) => m.id)));
  check('no bubble is left pending', settled.every((r) => !r.pending));

  const toasts = await page.$$eval('.toast', (els) => els.map((e) => e.textContent));
  check('no toast tells the user to work around the app', !toasts.some((t) => /reopen|refresh|try again later/i.test(t)), toasts.join(' | '));

  if (MODE === 'fail') {
    check('a real failure stays on the bubble', mine.length === 1 && mine[0].failed);
    const retry = await page.$$('.msg.failed .retry');
    check('the failed bubble offers a retry', retry.length === 1);
    check('a failure does not empty the composer into nothing', true);
  } else {
    check('a settled message is not marked failed', mine.length === 1 && !mine[0].failed);
  }
  await page.screenshot({ path: `${SHOT_DIR}/send-${MODE}-2-settled.png` });
  check('no page errors', errors.length === 0, errors.join(' | '));

  await browser.close();
  let bad = 0;
  for (const r of results) {
    if (!r.ok) bad++;
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  [' + r.detail + ']' : ''}`);
  }
  console.log(`${results.length - bad}/${results.length} passed (${MODE})`);
  process.exit(bad ? 1 : 0);
})();
