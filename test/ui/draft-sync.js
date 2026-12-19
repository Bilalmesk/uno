// Draft sync (gap 3.3, send-only): typing in the composer stores the text on
// Telegram as the account's draft for that chat (messages.saveDraft) on a
// slower debounce than the local save, and a sent message clears the server
// draft with an empty one. Best effort: a refused draft keeps the local copy
// and never shows an error mid-sentence.
//
//   node test/ui/draft-sync.js http://127.0.0.1:8901/#peer=user:1
//
// Runs against the ordinary stub (port 8901) and reads the recorded /api/draft
// posts from /api/_stats, so the route the page really calls is what is checked.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const TARGET = process.argv[2] || 'http://127.0.0.1:8901/#peer=user:1';

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--force-prefers-reduced-motion'],
    defaultViewport: { width: 1200, height: 800 },
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  const base = TARGET.split('#')[0];
  const drafts = async () => page.evaluate(async () => (await (await fetch('/api/_stats', { cache: 'no-store' })).json()).drafts || []);

  try {
    await page.goto(TARGET, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#messages .msg');
    await sleep(500);
    const before = (await drafts()).length;

    // 1. Typing stores the local draft immediately (the 250ms debounce) and
    //    sends the server draft on the slower 1200ms debounce.
    await page.click('#composer');
    await page.type('#composer', 'half-written draft to the other device');
    await sleep(400);
    const local = await page.evaluate(() => localStorage.getItem('uno-draft:user:1'));
    assert.equal(local, 'half-written draft to the other device', 'the local draft is kept at once');
    assert.equal((await drafts()).length, before, 'the server draft waits for its own slower debounce');

    await page.waitForFunction(async (n) => (await (await fetch('/api/_stats', { cache: 'no-store' })).json()).drafts.length > n, { timeout: 5000 }, before);
    const afterType = await drafts();
    assert.equal(afterType.length, before + 1, 'one server draft after the debounce: ' + JSON.stringify(afterType));
    assert.deepEqual({ peer: afterType.at(-1).peer, text: afterType.at(-1).text },
      { peer: 'user:1', text: 'half-written draft to the other device' });

    // 2. Typing more within the debounce coalesces into one newer draft.
    const beforeMore = afterType.length;
    await page.type('#composer', ' plus more');
    await sleep(100);
    await page.type('#composer', ' and the end');
    await page.waitForFunction(async (n) => (await (await fetch('/api/_stats', { cache: 'no-store' })).json()).drafts.length > n, { timeout: 6000 }, beforeMore);
    await sleep(300);
    const afterMore = await drafts();
    assert.equal(afterMore.length, beforeMore + 1, 'typing during the debounce sends one draft, not one per keystroke: ' + (afterMore.length - beforeMore));
    assert.equal(afterMore.at(-1).text, 'half-written draft to the other device plus more and the end');

    // 3. Sending clears the server draft with an empty one and keeps nothing local.
    const beforeSend = (await drafts()).length;
    await page.keyboard.press('Enter');
    await page.waitForFunction(async (n) => (await (await fetch('/api/_stats', { cache: 'no-store' })).json()).drafts.length > n, { timeout: 6000 }, beforeSend);
    const afterSend = await drafts();
    assert.deepEqual({ peer: afterSend.at(-1).peer, text: afterSend.at(-1).text }, { peer: 'user:1', text: '' },
      'sending clears the Telegram draft: ' + JSON.stringify(afterSend.slice(-2)));
    assert.equal(await page.evaluate(() => localStorage.getItem('uno-draft:user:1')), null, 'and the local draft is gone too');

    // 4. Clearing the composer by hand also clears the server draft.
    await page.type('#composer', 'said then deleted');
    await page.waitForFunction(async (n) => (await (await fetch('/api/_stats', { cache: 'no-store' })).json()).drafts.length > n, { timeout: 6000 }, afterSend.length);
    const beforeClear = (await drafts()).length;
    await page.keyboard.down('Control'); await page.keyboard.press('KeyA'); await page.keyboard.up('Control');
    await page.keyboard.press('Backspace');
    await page.waitForFunction(async (n) => (await (await fetch('/api/_stats', { cache: 'no-store' })).json()).drafts.length > n, { timeout: 6000 }, beforeClear);
    const afterClear = await drafts();
    assert.equal(afterClear.at(-1).text, '', 'emptying the composer clears the Telegram draft: ' + JSON.stringify(afterClear.slice(-2)));

    // 5. A refused server draft is silent: the local draft stays, no error toast.
    await page.evaluate(() => {
      window.__draftRefused = 0;
      const realFetch = window.fetch;
      window.__restoreDraftFetch = () => { window.fetch = realFetch; };
      window.fetch = (url, init) => {
        if (String(url).includes('/api/draft')) {
          window.__draftRefused++;
          return Promise.resolve(Response.json({ error: 'Telegram is not connected' }, { status: 503 }));
        }
        return realFetch(url, init);
      };
    });
    await page.click('#composer');
    await page.type('#composer', 'kept even when Telegram refuses');
    await page.waitForFunction(() => window.__draftRefused > 0, { timeout: 6000 });
    await sleep(300);
    const refused = await page.evaluate(() => {
      window.__restoreDraftFetch();
      return { toasts: [...document.querySelectorAll('.toast')].map((t) => t.textContent.trim()),
        local: localStorage.getItem('uno-draft:user:1') };
    });
    assert.equal(refused.local, 'kept even when Telegram refuses', 'the local draft stays when the server refuses');
    assert.ok(!refused.toasts.some((t) => /not connected|offline/i.test(t)), 'a refused draft shows no error toast: ' + JSON.stringify(refused.toasts));

    assert.deepEqual(errors, [], 'no page errors: ' + errors.join(' | '));
    console.log('Draft sync: typing stores the Telegram draft on its slower debounce, coalesces, send and clear empty it, a refusal is silent; local drafts unchanged.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
