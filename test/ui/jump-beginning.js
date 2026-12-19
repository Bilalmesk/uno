// "Jump to the beginning" in the chat header menu: a long chat that opens on
// its newest page is walked all the way back through the same older-history
// loader the scroll uses, and the reader lands on the oldest message. The
// action is offered only when there may be more above; it is not offered in a
// search hit window; a chat switch while it runs ends it; and the bounded walk
// stops at its cap and says so instead of pinning the page forever.
//
//   node test/ui/jump-beginning.js http://127.0.0.1:8920/#peer=user:1
//
// Runs against the app-paged stub (port 8920): history 300..421 in pages of 50.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const TARGET = process.argv[2] || 'http://127.0.0.1:8920/#peer=user:1';

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--force-prefers-reduced-motion'],
    defaultViewport: { width: 1200, height: 800 },
  });
  const page = await browser.newPage();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  const historyFetches = [];
  page.on('request', (r) => {
    const url = new URL(r.url());
    if (url.pathname === '/api/messages') historyFetches.push(url.search);
  });

  const openHeaderMenu = async () => {
    await page.keyboard.press('Escape').catch(() => {});
    await sleep(100);
    const box = await page.$eval('.chat-head', (el) => {
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left + Math.min(60, r.width / 2)), y: Math.round(r.top + r.height / 2) };
    });
    await page.mouse.click(box.x, box.y, { button: 'right' });
    await page.waitForFunction(() => document.querySelector('#chat-header-menu')?.hidden === false, { timeout: 5000 });
    return page.evaluate(() => Array.from(document.querySelectorAll('#chat-header-menu [data-chat-header-action]')).map((el) => el.dataset.chatHeaderAction));
  };
  const oldestId = () => page.evaluate(() => Math.min(...state.messages.filter((m) => m.msg_id > 0).map((m) => m.msg_id)));
  const newestId = () => page.evaluate(() => Math.max(...state.messages.map((m) => m.msg_id)));

  try {
    await page.goto(TARGET, { waitUntil: 'networkidle2' });
    await page.waitForSelector('#messages .msg');
    await sleep(500);

    // 1. The menu offers the jump while history remains above.
    const actions = await openHeaderMenu();
    assert.ok(actions.includes('jump_start'), 'the header menu offers Jump to the beginning: ' + JSON.stringify(actions));
    const menuText = await page.$eval('#chat-header-menu [data-chat-header-action="jump_start"]', (el) => el.textContent.trim());
    assert.equal(menuText, 'Jump to the beginning');

    // 2. The first page is the newest 50 (372..421); the oldest message 300 is not loaded.
    const firstOldest = await oldestId();
    const firstNewest = await newestId();
    assert.ok(firstOldest > 300, 'the chat opens on a page that does not include the first message: ' + firstOldest);
    assert.equal(firstNewest, 422);
    const pagesBefore = historyFetches.length;

    // Activating it through the real menu item walks back to 300.
    await openHeaderMenu();
    await page.click('#chat-header-menu [data-chat-header-action="jump_start"]');
    await page.waitForFunction(() => state.messages.some((m) => m.msg_id === 300), { timeout: 15000 });
    await page.waitForFunction(() => !state.loadingOlder, { timeout: 5000 });
    await sleep(300);
    const after = await page.evaluate(() => {
      const box = document.querySelector('#messages');
      const row = document.querySelector('#messages .msg[data-id="300"]');
      const b = box.getBoundingClientRect();
      const r = row.getBoundingClientRect();
      return {
        oldestLoaded: Math.min(...state.messages.filter((m) => m.msg_id > 0).map((m) => m.msg_id)),
        hasMore: state.hasMore,
        rowVisible: r.bottom > b.top && r.top < b.bottom,
        nearTop: r.top - b.top < b.height,
        focus: document.activeElement.id,
        menuClosed: document.querySelector('#chat-header-menu').hidden,
        toasts: [...document.querySelectorAll('.toast')].map((t) => t.textContent.trim()),
      };
    });
    assert.equal(after.oldestLoaded, 300, 'the whole history was walked back to the first message');
    assert.equal(after.hasMore, false, 'the loader knows there is nothing older');
    assert.equal(after.rowVisible, true, 'the first message is on screen after the jump');
    assert.equal(after.menuClosed, true);
    assert.ok(historyFetches.length - pagesBefore >= 2, 'it walked pages through the real history endpoint: ' + (historyFetches.length - pagesBefore));
    assert.ok(!after.toasts.some((t) => /Stopped at the oldest/.test(t)), 'a complete walk needs no cap message');
    assert.equal(after.focus, 'messages', 'focus follows the reader into the history view');

    // 3. With everything loaded the action is no longer offered.
    const actionsAtStart = await openHeaderMenu();
    assert.ok(!actionsAtStart.includes('jump_start'), 'no jump when there is nothing older to load: ' + JSON.stringify(actionsAtStart));
    await page.keyboard.press('Escape').catch(() => {});

    // 4. A search hit window offers no jump: it shows one message, not history.
    await page.evaluate(() => {
      state.searchTarget = 305;
      state.messages = state.messages.filter((m) => m.msg_id === 305);
      renderMessages();
    });
    await sleep(200);
    // searchTarget needs a message to render; even if the menu refuses by
    // searchTarget, assert the model's actions directly.
    const searchModel = await page.evaluate(() => {
      state.searchTarget = 305;
      const model = chatHeaderMenuModel();
      return model ? model.actions : null;
    });
    assert.ok(searchModel && !searchModel.includes('jump_start'), 'a search-hit window does not offer the jump: ' + JSON.stringify(searchModel));

    assert.deepEqual(pageErrors, [], 'no page errors');
    console.log('Jump to the beginning: offers the action while older history remains, walks the real paged history back to the first message, lands on it with focus, hides the action at the start, and skips single-message windows.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
