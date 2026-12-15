const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

const url = process.argv[2] || 'http://127.0.0.1:8940/#peer=user:1';
const first = '.msg[data-id="408"] .inline-key[data-inline-proof]';
const link = '.msg[data-id="408"] .inline-key[data-inline-url]';

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const page = await browser.newPage();
    const stats = () => page.evaluate(async () => (await fetch('/api/stats')).json());
    await page.goto(url, { waitUntil: 'networkidle2' });
    await page.waitForSelector(first);
    const openPages = (await browser.pages()).length;
    const labels = await page.$$eval('.msg[data-id="408"] .inline-key', (els) => els.map((b) => b.textContent));
    assert.deepEqual(labels, ['Choose <A>', 'Open reference', 'الرجوع إلى القائمة الرئيسية ومتابعة تصفّح الأقسام']);
    assert.equal(await page.$$eval('.msg[data-id="408"] .inline-key-row', (els) => els.length), 2);
    assert.deepEqual((await stats()).bot_buttons || [], []);
    assert.deepEqual((await stats()).links || [], []);

    // DOM script clicks must not activate a bot. Real keyboard activation does.
    await page.$eval(first, (b) => b.click());
    assert.deepEqual((await stats()).bot_buttons || [], []);
    await page.focus(first);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('#toasts')?.textContent.includes('Choice saved'));
    const notice = await page.$$eval('#toasts .toast', (items) => {
      const last = items.at(-1);
      return { text: last.textContent, children: last.children.length };
    });
    assert.deepEqual(notice, { text: 'Choice saved <b>details</b>', children: 0 });

    assert.deepEqual((await stats()).bot_buttons, [{
      peer: 'user:1', msg_id: 408, row: 0, col: 1, proof: 'a'.repeat(64),
    }]);
    assert.equal((await browser.pages()).length, openPages);

    await page.click(link);
    await page.waitForFunction(async () => (await (await fetch('/api/stats')).json()).links?.length === 1);
    assert.deepEqual((await stats()).links, ['https://t.me/reference/12']);
    assert.equal(new URL(page.url()).origin, new URL(url).origin);
    await page.setViewport({ width: 390, height: 820 });
    await page.evaluate(() => { localStorage.setItem(profileKey('uno-lang'), 'ar'); });
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector(first);
    const rtl = await page.$eval('.msg[data-id="408"] .inline-keyboard', (board) => {
      const box = board.getBoundingClientRect();
      const rows = Array.from(board.querySelectorAll('.inline-key-row'), (row) =>
        Array.from(row.querySelectorAll('button'), (b) => b.getBoundingClientRect()));
      return {
        direction: getComputedStyle(board).direction,
        label: board.getAttribute('aria-label'),
        failure: t('The bot did not answer.'),
        rowSizes: rows.map((row) => row.length),
        contained: rows.flat().every((b) => b.width > 0 && b.left >= box.left - 1 && b.right <= box.right + 1),
        firstRowRTL: rows[0][0].left >= rows[0][1].right - 1 && Math.abs(rows[0][0].top - rows[0][1].top) < 1,
      };
    });
    assert.deepEqual(rtl, {
      direction: 'rtl', label: 'أزرار الرسالة', failure: 'لم يستجب البوت.',
      rowSizes: [2, 1], contained: true, firstRowRTL: true,
    });
    console.log('PASS inline menu rows, deliberate clicks, plain-text replies, and narrow RTL');
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
