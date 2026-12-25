const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

const url = process.argv[2] || 'http://127.0.0.1:8901/#peer=user:1';
const key = 'uno-shell-chat-list-width';
const selector = '#chat-list-divider';
const width = (page) => page.$eval('#chat-list-pane', (el) => Math.round(el.getBoundingClientRect().width));
const waitWidth = (page, target) => page.waitForFunction((target) =>
  Math.round(document.querySelector('#chat-list-pane').getBoundingClientRect().width) === target &&
  Number(document.querySelector('#chat-list-divider').getAttribute('aria-valuenow')) === target, {}, target);
const readWidth = (page) => page.evaluate((key) => localStorage.getItem(key), key);
const settle = (page) => page.evaluate(() => new Promise((resolve) =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const chatSelector = '#chat-pane .msg';
// Which panes are actually present. Below the breakpoint that is a thing a
// person can check by looking; two widths that add up are not.
const panes = (page) => page.evaluate(() => {
  const display = sel => getComputedStyle(document.querySelector(sel)).display;
  return { sidebar: display('#sidebar'), list: display('#chat-list-pane'),
    chat: display('#chat'), divider: display('#chat-list-divider') };
});
const watchRequest = (request) => /^\/api\/(?:messages|read(?:-partial)?)$/.test(new URL(request.url()).pathname);

async function start(browser, lang, viewport, saved, side = false) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  try {
    const requests = [];
    const errors = [];
    page.on('request', (request) => { if (watchRequest(request)) requests.push(request.url()); });
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setViewport(viewport);
    await page.evaluateOnNewDocument((lang, saved, side, key) => {
      localStorage.setItem('uno-lang', lang);
      if (side) localStorage.setItem('uno-folder-position', 'side');
      if (saved !== null && !sessionStorage.getItem('shell-layout-fixture-initialized')) {
        localStorage.setItem(key, saved);
        sessionStorage.setItem('shell-layout-fixture-initialized', '1');
      }
      const fetchOriginal = window.fetch.bind(window);
      window.fetch = async (input, options) => {
        const response = await fetchOriginal(input, options);
        const path = new URL(typeof input === 'string' ? input : input.url, location.origin).pathname;
        // Explicitly use a synthetic profile without inheriting fixture details.
        if (path !== '/api/state' || !response.ok) return response;
        const state = await response.json();
        return Response.json({ ...state, self: { id: 41, first_name: 'Fixture', username: 'fixture' } });
      };
    }, lang, saved, side, key);
    await page.goto(url, { waitUntil: 'networkidle2' });
    await page.waitForSelector(chatSelector, { visible: true });
    return { context, page, requests, errors };
  } catch (error) {
    await context.close().catch(() => {});
    throw error;
  }
}

async function pointer(page, delta, cancel = false) {
  const rect = await page.locator(selector).waitHandle().then(async (handle) => {
    try { return await handle.boundingBox(); } finally { await handle.dispose(); }
  });
  const x = rect.x + rect.width / 2;
  const y = rect.y + rect.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + delta, y, { steps: 5 });
  await settle(page);
  if (cancel) await page.keyboard.press('Escape');
  await page.mouse.up();
}

async function noScrollMeasurement(page) {
  const hits = await page.evaluate(async () => {
    // What must not happen is a scroll asking the shell for geometry. The unread
    // scan deliberately measures the message list and its rows on every scroll
    // while a jump is active, and that is the message list's own business, so
    // this watches the shell's elements rather than every read the page makes.
    //
    // It used to count reads whose stack named this file, which made the answer
    // depend on how the runner names the evaluation script: the same app code
    // counted as zero here and as seven on the hosted runner, because there an
    // unread jump was active and the scan measured six rows and the list.
    const shell = () => [
      document.getElementById('app'),
      document.getElementById('chatlist'),
      document.getElementById('chat-list-divider'),
      document.getElementById('folder-rail'),
      document.querySelector('.list'),
    ].filter(Boolean);
    const seen = [];
    const count = (el, kind) => {
      if (!(el instanceof Element)) return;
      if (!shell().includes(el)) return;
      seen.push(`${kind} ${el.id || el.className}`);
    };
    const desc = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth');
    const railWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
    const rect = Element.prototype.getBoundingClientRect;
    const style = window.getComputedStyle;
    Object.defineProperty(Element.prototype, 'clientWidth', { ...desc, get() { count(this, 'clientWidth'); return desc.get.call(this); } });
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { ...railWidth, get() { count(this, 'offsetWidth'); return railWidth.get.call(this); } });
    Element.prototype.getBoundingClientRect = function (...args) { count(this, 'getBoundingClientRect'); return rect.apply(this, args); };
    window.getComputedStyle = function (el, ...args) { count(el, 'getComputedStyle'); return style.call(this, el, ...args); };
    try {
      for (const id of ['chatlist', 'messages']) {
        document.getElementById(id).dispatchEvent(new Event('scroll'));
      }
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return seen;
    } finally {
      Object.defineProperty(Element.prototype, 'clientWidth', desc);
      Object.defineProperty(HTMLElement.prototype, 'offsetWidth', railWidth);
      Element.prototype.getBoundingClientRect = rect;
      window.getComputedStyle = style;
    }
  });
  assert.deepEqual(hits, [], 'scroll does not ask the shell to measure layout');
}

async function testEnglish(browser) {
  const { context, page, requests, errors } = await start(browser, 'en', { width: 1366, height: 768 }, '336px');
  try {
    await waitWidth(page, 320);
    assert.equal(await page.$eval(selector, (el) => el.getAttribute('aria-label')), 'Resize chat list');
    assert.equal(await page.$eval(selector, (el) => el.getAttribute('aria-orientation')), 'vertical');
    const settledRequests = requests.length;
    const openMessage = await page.$eval(chatSelector, (el) => el.dataset.id);

    await page.focus('#btn-me');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'chat-list-divider');
    await page.keyboard.press('ArrowRight');
    await waitWidth(page, 336);
    assert.equal(await readWidth(page), '336');
    await pointer(page, 64);
    await waitWidth(page, 400);
    assert.equal(await readWidth(page), '400');
    await pointer(page, -64, true);
    await waitWidth(page, 400);
    assert.equal(await readWidth(page), '400', 'escape aborts drag without persisting the preview');
    await page.keyboard.press('Home');
    await waitWidth(page, 240);
    await page.keyboard.press('End');
    await waitWidth(page, 544);

    assert.equal(requests.length, settledRequests, 'moving the divider triggers no extra message fetch or read receipt');
    assert.equal(await page.$eval(chatSelector, (el) => el.dataset.id), openMessage, 'conversation remains open');
    await noScrollMeasurement(page);

    await page.setViewport({ width: 901, height: 720 });
    await page.waitForFunction(() =>
      document.getElementById('chat').getBoundingClientRect().width >= 360 &&
      document.getElementById('chat-list-pane').getBoundingClientRect().width < 544);
    assert.equal(await readWidth(page), '544', 'clamping does not destroy the saved preference');

    // Below the desktop breakpoint exactly one pane is present, so the divider
    // has nothing left to divide. Reading view: the conversation, full width.
    await page.setViewport({ width: 900, height: 720 });
    await page.waitForSelector(selector, { hidden: true });
    assert.deepEqual(await panes(page), { sidebar: 'none', list: 'none', chat: 'flex', divider: 'none' },
      'reading view below the breakpoint is the conversation alone');
    assert.equal(await page.$eval('#chat', (el) => Math.round(el.getBoundingClientRect().width)), 900);
    // List view: the list alone, and no chat pane left at zero width to focus.
    await page.click('#chat-back');
    await page.waitForFunction(() => !document.querySelector('#app').classList.contains('reading'));
    assert.deepEqual(await panes(page), { sidebar: 'flex', list: 'flex', chat: 'none', divider: 'none' },
      'list view below the breakpoint is the list alone');

    await page.setViewport({ width: 1920, height: 1080 });
    await waitWidth(page, 544);
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector(chatSelector, { visible: true });
    await waitWidth(page, 544);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

async function testArabic(browser) {
  // Browser layout proxy for 1920×1080 at 125%; not native Windows DPI proof.
  const { context, page, requests, errors } = await start(browser, 'ar',
    { width: 1536, height: 864, deviceScaleFactor: 1.25 }, null, true);
  try {
    await waitWidth(page, 320);
    assert.equal(await page.$eval('html', (el) => el.dir), 'rtl');
    // The folder-position attribute went with the strip; what still matters in
    // RTL is that the sidebar mirrors to the right edge.
    assert.equal(await page.$eval('#sidebar', (el) => Math.round(el.getBoundingClientRect().right) >= innerWidth - 1), true,
      'the sidebar mirrors to the right in RTL');
    assert.equal(await page.$eval(selector, (el) => el.getAttribute('aria-label')), 'تغيير عرض قائمة المحادثات');
    assert.ok(await page.$eval(selector, (el) => el.getAttribute('aria-valuetext').includes('بكسل')));
    assert.equal(await width(page), 320);
    const settledRequests = requests.length;
    const edges = await page.evaluate(() => [
      document.querySelector('#chat-list-divider').getBoundingClientRect().right,
      document.querySelector('#chat-list-pane').getBoundingClientRect().right,
    ]);
    assert.ok(edges[0] < edges[1], 'RTL divider sits on physical left of the chat list');
    await page.focus(selector);
    await page.keyboard.press('ArrowLeft');
    await waitWidth(page, 336);
    await pointer(page, -64);
    await waitWidth(page, 400);
    await page.keyboard.press('ArrowRight');
    await waitWidth(page, 384);
    assert.equal(requests.length, settledRequests, 'RTL resize makes no extra chat reads');

    await page.setViewport({ width: 1093, height: 614, deviceScaleFactor: 1.25 });
    await waitWidth(page, 384);
    await page.setViewport({ width: 380, height: 570, deviceScaleFactor: 1.25 });
    await page.waitForSelector(selector, { hidden: true });
    assert.equal(await page.$eval('#chat-list-pane', (el) => getComputedStyle(el).display), 'none');
    assert.equal(await readWidth(page), '384');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

// Drive the published CSS contract, not a second implementation of the rail.
async function testSidebarWidthContract(browser, lang) {
  const { context, page, requests, errors } = await start(browser, lang,
    { width: 901, height: 720 }, '528', true);
  try {
    await page.focus(selector);
    const baselineRequests = requests.length;
    const before = await page.$eval(chatSelector, el => el.dataset.id);
    // The sidebar replaced the rail and kept its two widths, so the contract
    // that mattered survives: whatever width the shell is told, the sidebar and
    // the grid column that holds it agree, and nothing is fetched to prove it.
    const verify = async (sidebarWidth) => {
      await page.$eval('#app', (app, px) => app.style.setProperty('--uno-sidebar-width', px + 'px'), sidebarWidth);
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      const layout = await page.evaluate(() => {
        const widthOf = sel => Math.round(document.querySelector(sel).getBoundingClientRect().width);
        const app = getComputedStyle(document.querySelector('#app'));
        return { sidebar: widthOf('#app > .sidebar'), column: app.gridTemplateColumns.split(' ')[0],
          active: document.activeElement.id };
      });
      assert.equal(layout.sidebar, sidebarWidth, lang + ': the sidebar takes the width it is given');
      assert.equal(parseFloat(layout.column), sidebarWidth, lang + ': and the grid column follows it');
      assert.equal(layout.active, 'chat-list-divider', lang + ': resizing keeps the divider focused');
      assert.equal(await readWidth(page), '528', lang + ': clamping must not overwrite the preference');
    };
    await verify(184);
    await verify(60);
    await verify(184);
    assert.equal(requests.length, baselineRequests, 'sidebar width does not fetch history or send a read receipt');
    assert.equal(await page.$eval(chatSelector, el => el.dataset.id), before);
    await page.$eval('#app', app => app.style.removeProperty('--uno-sidebar-width'));
    await settle(page);
    await page.setViewport({ width: 1366, height: 768 });
    await settle(page);
    console.log('1366 state: ' + JSON.stringify(await page.evaluate(() => ({
      list: Math.round(document.querySelector('#chat-list-pane').getBoundingClientRect().width),
      now: document.querySelector('#chat-list-divider').getAttribute('aria-valuenow'),
      sidebar: Math.round(document.querySelector('#sidebar').getBoundingClientRect().width),
      stored: Object.keys(localStorage).filter(k => k.includes('divider')).map(k => k + '=' + localStorage.getItem(k)),
    }))));
    await waitWidth(page, 528);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

async function testBreakpointFocus(browser, lang) {
  const { context, page, requests, errors } = await start(browser,lang,
    {width:901,height:720,deviceScaleFactor:1.25},'400');
  const results = [];
  try {
    const readFocus = () => page.evaluate(() => ({
      active: document.activeElement.id || document.activeElement.tagName,
      visible: document.activeElement.getClientRects().length > 0,
      viewport: innerWidth, dpr: devicePixelRatio,
      reading: document.querySelector('#app').classList.contains('reading'),
    }));
    for (const reading of [true,false]) {
      if (!reading) {
        await page.click('#chat-back');
        await page.waitForFunction(() => !document.querySelector('#app').classList.contains('reading'));
        await page.setViewport({width:901,height:720,deviceScaleFactor:1.25});
        await page.waitForSelector(selector,{visible:true});
      }
      await settle(page);
      const before = requests.length;
      await page.focus(selector);
      assert.equal((await readFocus()).active, 'chat-list-divider');
      await page.setViewport({width:900,height:720,deviceScaleFactor:1.25});
      await page.waitForSelector(selector,{hidden:true});
      await settle(page);
      const after = await readFocus();
      results.push({lang,reading,after,expected:reading?'chat-back':'btn-notifications',
        extraChatRequests:requests.length-before,stored:await readWidth(page)});
    }
    // A real focus move to another visible control wins. Deliberately
    // leaving the divider while desktop is still visible also clears ownership.
    await page.setViewport({width:901,height:720,deviceScaleFactor:1.25});
    await page.waitForSelector(selector,{visible:true});
    await page.focus(selector);
    await page.focus('#btn-me');
    await page.setViewport({width:900,height:720,deviceScaleFactor:1.25});
    await page.waitForSelector(selector,{hidden:true});
    await settle(page);
    assert.equal((await readFocus()).active, 'btn-me', lang + ': resize does not steal unrelated focus');
    await page.setViewport({width:901,height:720,deviceScaleFactor:1.25});
    await page.waitForSelector(selector,{visible:true});
    await page.focus(selector);
    await page.$eval(selector, el=>el.blur());
    assert.notEqual((await readFocus()).active,'chat-list-divider');
    await page.setViewport({width:900,height:720,deviceScaleFactor:1.25});
    await page.waitForSelector(selector,{hidden:true});
    await settle(page);
    assert.notEqual((await readFocus()).active,'btn-notifications', lang + ': deliberate blur does not trigger fallback');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
  return results;
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    await testEnglish(browser);
    await testArabic(browser);
    for (const lang of ['en', 'ar']) await testSidebarWidthContract(browser, lang);
    console.log('desktop chat divider: EN/AR pointer, keyboard, bounds, persistence, narrow layout and read isolation passed');
    const results = [];
    for (const lang of ['en','ar']) results.push(...await testBreakpointFocus(browser,lang));
    console.log('breakpoint focus ' + JSON.stringify(results));
    assert.ok(results.every(r=>r.after.active===r.expected && r.after.visible && r.extraChatRequests===0 && r.stored==='400'),
      'divider focus handoff at narrow breakpoint');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
