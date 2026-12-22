// The sidebar is the only proof that the folder sidebar exists: one list at two
// widths, a collapse that survives a reload per profile, counts on the rows, a
// hover label in the compact width, a footer that stays put while the list
// scrolls, one Tab stop with the arrows moving between rows, and the whole
// thing mirrored in Arabic.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

const SIDEBAR = '#sidebar';
const ROW = '#folders .chip';

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const url = process.argv[2] || 'http://127.0.0.1:8916/#peer=user:1';
  try {
    const open = async (lang, width = 1200) => {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      await page.setViewport({ width, height: 800 });
      await page.evaluateOnNewDocument((l) => {
        // Clear once per tab, not on every navigation: the reload below has to
        // see what the previous load stored, which is the whole point of it.
        if (!sessionStorage.getItem('sidebar-seeded')) {
          localStorage.clear();
          sessionStorage.setItem('sidebar-seeded', '1');
        }
        localStorage.setItem('uno-lang', l);
      }, lang);
      await page.goto(url, { waitUntil: 'networkidle2' });
      await page.waitForSelector(ROW, { visible: true });
      return { page, errors, context };
    };
    const box = (page, selector) => page.$eval(selector, (el) => {
      const b = el.getBoundingClientRect();
      return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) };
    });
    const widthOf = async (page) => (await box(page, SIDEBAR)).w;
    const stored = (page) => page.evaluate(() => localStorage.getItem(profileKey('uno-sidebar-width')));
    const rowState = (page) => page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('#folders .chip'));
      return rows.map((el) => ({
        folder: el.dataset.folder,
        tab: el.tabIndex,
        badge: el.querySelector('.folder-badge')?.hidden === false
          ? el.querySelector('.folder-badge').textContent : '',
        tip: el.querySelector('.folder-tip')?.textContent || '',
        unread: el.dataset.unread,
      }));
    });

    // 1. Expanded: 184px, one Tab stop, counts painted on the rows.
    const en = await open('en');
    assert.equal(await widthOf(en.page), 184, 'the expanded sidebar is 184px wide');
    assert.equal(await en.page.$eval('#app', (el) => el.dataset.sidebar), 'expanded', 'the app knows which width it has');
    const rows = await rowState(en.page);
    assert.ok(rows.length >= 4, `the sidebar lists the built-in folders, saw ${rows.length}`);
    assert.equal(rows.filter((r) => r.tab === 0).length, 1, 'exactly one row is in the Tab order');
    const counted = rows.filter((r) => r.unread === '1');
    assert.ok(counted.length > 0, 'the fixture has unread chats, so some row carries a count');
    assert.ok(counted.every((r) => /^\d+\+?$/.test(r.badge)), `a counted row shows a number, saw ${JSON.stringify(counted.map((r) => r.badge))}`);

    // 2. Collapse: 60px, stored per profile, and it survives a reload.
    await en.page.click('#btn-sidebar-collapse');
    await en.page.waitForFunction(() => document.querySelector('#sidebar').dataset.width === 'compact');
    assert.equal(await widthOf(en.page), 60, 'the compact sidebar is 60px wide');
    assert.equal(await stored(en.page), 'compact', 'the collapsed width is stored for this profile');
    assert.equal(await en.page.$eval('#btn-sidebar-collapse', (el) => el.getAttribute('aria-expanded')), 'false',
      'the collapse control says it is collapsed');
    await en.page.reload({ waitUntil: 'networkidle2' });
    await en.page.waitForSelector(ROW, { visible: true });
    assert.equal(await widthOf(en.page), 60, 'a reload keeps the collapsed width');
    assert.equal(await en.page.$eval('#app', (el) => el.dataset.sidebar), 'compact', 'the app opens compact after a reload');

    // 3. Compact keeps the name reachable: every row carries a hover/focus label.
    const compact = await rowState(en.page);
    assert.ok(compact.every((r) => r.tip.trim().length > 0),
      `every compact row carries its name for hover and focus, saw ${JSON.stringify(compact.map((r) => r.tip))}`);
    const withCount = compact.filter((r) => r.unread === '1');
    assert.ok(withCount.every((r) => /\d/.test(r.tip)), 'a counted compact row carries the count in its label too');

    // 4. The footer stays put while the list scrolls.
    const beforeFooter = { settings: await box(en.page, '#btn-settings'), account: await box(en.page, '#btn-me') };
    await en.page.evaluate(() => { document.querySelector('#folders').scrollTop = 400; });
    const afterFooter = { settings: await box(en.page, '#btn-settings'), account: await box(en.page, '#btn-me') };
    assert.deepEqual(afterFooter, beforeFooter, 'Settings and the account do not move when the folder list scrolls');

    // 5. One Tab stop, arrows move between rows in the reading direction.
    await en.page.evaluate(() => document.querySelector('#folders .chip[tabindex="0"]').focus());
    const focused = () => en.page.evaluate(() => document.activeElement?.dataset?.folder || '');
    const first = await focused();
    await en.page.keyboard.press('ArrowDown');
    const second = await focused();
    assert.notEqual(second, first, 'ArrowDown moves to the next row');
    await en.page.keyboard.press('End');
    const last = await focused();
    await en.page.keyboard.press('Home');
    assert.equal(await focused(), first, 'Home returns to the first row');
    assert.notEqual(last, second, 'End reaches a different row from ArrowDown');
    assert.deepEqual((await rowState(en.page)).filter((r) => r.tab === 0).map((r) => r.folder), [first],
      'the Tab stop follows the row the arrows landed on');
    assert.deepEqual(en.errors, [], `no page errors: ${en.errors.join(' | ')}`);
    await en.context.close();

    // 6. Arabic: the sidebar is on the reading end, which is the right, and the
    //    arrows follow the reading direction.
    const ar = await open('ar');
    const side = await box(ar.page, SIDEBAR);
    assert.equal(side.x + side.w, 1200, 'the Arabic sidebar sits on the right edge');
    await ar.page.evaluate(() => document.querySelector('#folders .chip[tabindex="0"]').focus());
    const arFirst = await ar.page.evaluate(() => document.activeElement?.dataset?.folder || '');
    await ar.page.keyboard.press('ArrowLeft');
    const arNext = await ar.page.evaluate(() => document.activeElement?.dataset?.folder || '');
    assert.notEqual(arNext, arFirst, 'in Arabic the left arrow moves forward through the list');
    assert.equal((await rowState(ar.page)).filter((r) => r.tab === 0).length, 1, 'Arabic keeps one Tab stop too');
    assert.deepEqual(ar.errors, [], `no page errors in Arabic: ${ar.errors.join(' | ')}`);
    await ar.context.close();

    console.log('Sidebar: two widths, per-profile collapse that survives a reload, row counts, compact hover labels, a pinned footer, one Tab stop with the arrows, and the Arabic mirror passed.');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
