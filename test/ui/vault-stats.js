const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');
const { overflow } = require('./overflow');

const url = process.argv[2] || 'http://127.0.0.1:8908/#peer=user:1';
const result = (posts, variants = posts, known = 1024, unknown = 1, scanned = true) => ({
  indexed_posts: posts, indexed_variants: variants, known_bytes: known, unknown_size_variants: unknown,
  scan_completed: scanned,
});

async function usePage(browser, lang, test) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  try {
    await page.setViewport({ width: lang === 'ar' ? 380 : 1120, height: 760 });
    await page.evaluateOnNewDocument((lang) => {
      localStorage.setItem('uno-lang', lang);
      const fetchOriginal = window.fetch.bind(window);
      const stats = window.fixtureStats = [];
      const scans = window.fixtureScans = [];
      window.fetch = (input, options) => {
        const u = new URL(typeof input === 'string' ? input : input.url, location.origin);
        if (u.pathname === '/api/vault/stats' || u.pathname === '/api/vault/scan') {
          const fixture = u.pathname.endsWith('/stats') ? stats : scans;
          const pick = fixture === stats ? u.searchParams.get('peer') : JSON.parse(options.body).peer;
          return new Promise((resolve) => {
            fixture.push({ peer: pick, finish: (body, status = 200) => resolve(Response.json(body, { status })) });
          });
        }
        return fetchOriginal(input, options);
      };
    }, lang);
    await page.goto(url, { waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg');
    await test(page);
    assert.deepEqual(errors, [], 'no browser script errors');
  } finally {
    await page.close();
  }
}

const count = (page) => page.evaluate(() => window.fixtureStats.length);
const waitCount = (page, n) => page.waitForFunction((n) => window.fixtureStats.length === n, {}, n);
const send = (page, n, body, status) => page.evaluate(({ n, body, status }) => {
  window.fixtureStats[n].finish(body, status);
}, { n, body, status });
const value = (page, selector) => page.$eval(selector, (node) => node.textContent);
const waitValue = (page, selector, text) => page.waitForFunction((selector, text) =>
  document.querySelector(selector).textContent === text, {}, selector, text);
const open = async (page) => {
  await page.click('#btn-vault');
  await page.waitForSelector('#vault-index-toggle', { visible: true });
};

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    args: ['--no-sandbox'], headless: true,
  });
  try {
    await usePage(browser, 'en', async (page) => {
      assert.equal(await count(page), 0, 'opening a chat does not read the index summary');
      await open(page);
      assert.equal(await count(page), 0, 'opening Vault does not request stats');
      assert.equal(await page.$eval('#vault-index-toggle', (el) => el.getAttribute('aria-expanded')), 'false');
      await page.focus('#vault-index-toggle');
      await page.keyboard.press('Enter');
      await waitCount(page, 1);
      assert.equal(await page.evaluate(() => window.fixtureStats[0].peer), 'user:1');
      await waitValue(page, '#vault-index-status', 'Reading the Vault index…');
      await page.keyboard.press('Enter'); // collapse, then re-open during the same request
      await page.keyboard.press('Enter');
      assert.equal(await count(page), 1, 'rapid re-open shares the pending read');
      await send(page, 0, result(3, 4, 1024, 2));
      await waitValue(page, '#vault-index-posts', '3');
      assert.equal(await value(page, '#vault-index-variants'), '4');
      assert.match(await value(page, '#vault-index-bytes'), /1\s*kB/i);
      assert.equal(await value(page, '#vault-index-unknown'), '2');
      await page.click('#vault-index-toggle');
      await page.click('#vault-index-toggle');
      assert.equal(await count(page), 1, 'read totals are cached only in this open Vault');

      // Starting the scan immediately clears old numbers and makes no
      // parallel stats request. An open summary refreshes after the scan.
      await page.click('#vault-scan');
      await page.waitForFunction(() => window.fixtureScans.length === 1);
      await waitValue(page, '#vault-index-status', 'Waiting for the channel scan to finish…');
      assert.equal(await value(page, '#vault-index-posts'), '');
      assert.equal(await count(page), 1);
      await page.evaluate(() => window.fixtureScans[0].finish({ scanned: 8 }));
      await waitCount(page, 2);
      await page.click('#vault-index-toggle');
      await send(page, 1, result(98));
      await page.waitForFunction(() => vaultIndexView.pending === null);
      assert.equal(await value(page, '#vault-index-posts'), '', 'a dismissed read does not fill hidden totals');
      await page.click('#vault-index-toggle');
      await waitCount(page, 3);
      await send(page, 2, { error: 'internal details' }, 500);
      await waitValue(page, '#vault-index-status', 'Uno could not read the Vault index.');
      await page.click('#vault-index-retry');
      await waitCount(page, 4);
      await send(page, 3, result(7, 9, 0, 9));
      await waitValue(page, '#vault-index-posts', '7');
      assert.equal(await value(page, '#vault-index-unknown'), '9');

      // Hold an old request while the real application's channel navigation
      // opens another peer and another stats view.
      await page.click('#vault-close');
      await open(page);
      await page.click('#vault-index-toggle');
      await waitCount(page, 5);
      await page.evaluate(() => openPeer('user:2'));
      assert.equal(await page.$eval('#vault', (el) => el.hidden), true);
      assert.equal(await count(page), 5, 'channel navigation did not read stats');
      await open(page);
      await page.click('#vault-index-toggle');
      await waitCount(page, 6);
      assert.equal(await page.evaluate(() => window.fixtureStats[5].peer), 'user:2');
      await send(page, 4, result(77));
      await waitValue(page, '#vault-index-status', 'Reading the Vault index…');
      await send(page, 5, result(12));
      await waitValue(page, '#vault-index-posts', '12');

      // The production account-status event closes and invalidates the open
      // Vault. Reopen the same peer label with a different synthetic account.
      await page.click('#vault-close');
      await open(page);
      await page.click('#vault-index-toggle');
      await waitCount(page, 7);
      await page.evaluate(() => handleEvent('state', {
        ...state.status, self: { ...state.status.self, id: 7422, first_name: 'Demo' },
      }));
      assert.equal(await page.$eval('#vault', (el) => el.hidden), true);
      await send(page, 6, result(81));
      assert.equal(await value(page, '#vault-index-posts'), '');
      // The switch retired the conversation and the header with it, so the Vault
      // button is not on screen until a chat is open again. Reopen it rather than
      // assume the old chat survived - it must not survive, that is the rule.
      await page.waitForSelector('#chatlist .row[data-peer="user:1"]', { timeout: 8000 });
      await page.click('#chatlist .row[data-peer="user:1"]');
      await page.waitForSelector('#btn-vault', { visible: true, timeout: 8000 });
      await open(page);
      await page.click('#vault-index-toggle');
      await waitCount(page, 8);
      await send(page, 7, result(2));
      await waitValue(page, '#vault-index-posts', '2');

      // A read already in flight when Scan starts belongs to the old index.
      await page.click('#vault-close');
      await open(page);
      await page.click('#vault-index-toggle');
      await waitCount(page, 9);
      await page.click('#vault-scan');
      await page.waitForFunction(() => window.fixtureScans.length === 2);
      await send(page, 8, result(90));
      await waitValue(page, '#vault-index-status', 'Waiting for the channel scan to finish…');
      assert.equal(await value(page, '#vault-index-posts'), '');
      await page.evaluate(() => window.fixtureScans[1].finish({ scanned: 7 }));
      await waitCount(page, 10);
      await send(page, 9, result(4));
      await waitValue(page, '#vault-index-posts', '4');

      // A scan does not introduce a background stats read when the user
      // chose to keep the disclosure collapsed.
      await page.click('#vault-index-toggle');
      await page.click('#vault-scan');
      await page.waitForFunction(() => window.fixtureScans.length === 3);
      await page.evaluate(() => window.fixtureScans[2].finish({ scanned: 0 }));
      await page.waitForFunction(() => !document.querySelector('#vault-scan').disabled);
      assert.equal(await count(page), 10);
    });

    await usePage(browser, 'en', async (page) => {
      const cue = () => page.$eval('#vault-index-toggle', (el) => getComputedStyle(el, '::after').transform);
      const hidden = () => page.$eval('#vault-index-totals', (el) => el.hidden);
      await open(page);
      assert.equal(await count(page), 0, 'opening Vault still does not read the summary');
      const closedCue = await cue();
      await page.click('#vault-index-toggle');
      await waitCount(page, 1);
      assert.equal(await page.$eval('#vault-index-toggle', (el) => el.getAttribute('aria-expanded')), 'true');
      const openCue = await cue();
      assert.notEqual(closedCue, 'none', 'collapsed state shows a chevron');
      assert.notEqual(openCue, 'none', 'expanded state shows a chevron');
      assert.notEqual(openCue, closedCue, 'chevron changes with the disclosure state');
      await send(page, 0, result(0, 0, 0, 0, false));
      await waitValue(page, '#vault-index-status', 'No scan has finished for this channel yet.');
      assert.equal(await hidden(), true, 'unscanned zeroes are not shown as a result');
      assert.equal(await value(page, '#vault-index-posts'), '');

      await page.click('#vault-scan');
      await page.waitForFunction(() => window.fixtureScans.length === 1);
      await page.evaluate(() => window.fixtureScans[0].finish({ scanned: 0 }));
      await waitCount(page, 2);
      await send(page, 1, result(0, 0, 0, 0));
      await waitValue(page, '#vault-index-status', 'No posts are indexed here.');
      assert.equal(await hidden(), false, 'a completed empty index displays its totals');
      assert.equal(await value(page, '#vault-index-posts'), '0');

      await page.click('#vault-close');
      await open(page);
      await page.click('#vault-index-toggle');
      await waitCount(page, 3);
      await send(page, 2, result(2, 3, 1024, 1, false));
      await waitValue(page, '#vault-index-status', 'Showing indexed posts before a scan has finished.');
      assert.equal(await hidden(), false, 'partial rows stay visible');
      assert.equal(await value(page, '#vault-index-posts'), '2');
    });

    await usePage(browser, 'ar', async (page) => {
      assert.equal(await page.$eval('html', (el) => el.dir), 'rtl');
      await open(page);
      assert.equal(await value(page, '#vault-index-toggle'), 'المفهرس هنا');
      await page.click('#vault-index-toggle');
      await waitCount(page, 1);
      await send(page, 0, result(1, 2, 1024, 1, false));
      await waitValue(page, '#vault-index-status', 'تُعرض المنشورات المفهرسة قبل اكتمال الفحص.');
      await page.waitForFunction(() => !document.querySelector('#vault-index-totals').hidden);
      const terms = await page.$$eval('#vault-index-totals dt', (els) => els.map((el) => el.textContent));
      assert.deepEqual(terms, ['المنشورات المفهرسة', 'النُسخ المفهرسة', 'إجمالي الأحجام المعروفة', 'النُسخ مجهولة الحجم']);
      assert.equal(await value(page, '#vault-index-posts'), '1');
      const panel = await overflow(page, '#vault-index-panel');
      assert.equal(panel.horizontal, false,
        'readable without horizontal overflow at 380px: ' + JSON.stringify(panel));
    });
    console.log('ok Vault stats: on demand, cached, new scan, retry, stale channel/account, 380px Arabic');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
