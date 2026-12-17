const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'],
  });
  try {
    for (const [lang, width, height] of [['en', 1100, 720], ['ar', 360, 540]]) {
      const page = await browser.newPage();
      page.setDefaultTimeout(6000);
      await page.setViewport({ width, height });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.evaluateOnNewDocument(language => {
        localStorage.setItem('uno-lang', language);
        const original = window.fetch;
        window.calls = [];
        window.pending = [];
        window.fetch = (path, options) => {
          const url = new URL(path, location.href);
          if (url.pathname !== '/api/scheduled') return original(path, options);
          window.calls.push([url.search, options?.method || 'GET', options?.cache]);
          // Deliberately deliver late responses even after cancellation, as
          // a native reply already in flight can outlive the web request.
          return new Promise(resolve => window.pending.push((data, status) =>
            resolve(new Response(JSON.stringify(data), { status }))));
        };
      }, lang);
      await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
      await page.waitForSelector('.msg');
      const open = async () => {
        await page.focus('#btn-peer-profile');
        await page.keyboard.down('Shift');
        await page.keyboard.press('F10');
        await page.keyboard.up('Shift');
        const action = '[data-chat-header-action="scheduled"]';
        await page.waitForSelector(action, { visible: true });
        await page.focus(action);
        await page.keyboard.press('Enter');
        await page.waitForSelector('#scheduled[open]');
      };
      const count = () => page.evaluate(() => window.calls.length);
      const finish = async (data, status = 200) => {
        await page.evaluate((data, status) => window.pending.shift()(data, status), data, status);
        await page.waitForFunction(() => !document.querySelector('#scheduled-refresh').hasAttribute('aria-disabled'));
      };
      const read = sel => page.$eval(sel, el => el.textContent);
      const item = { date: 1900000000, preview: '<b>literal</b>', processing: false, repeats: true };
      const reply = { peer: 'user:1', items: [], partial: false };
      assert.equal(await count(), 0);
      await open();
      assert.equal(await read('#scheduled-title'), lang === 'ar' ? 'الرسائل المجدولة' : 'Scheduled messages');
      await page.click('#scheduled-refresh');
      assert.equal(await count(), 1);
      await finish({ ...reply, items: [item, { ...item, preview: '', date: 0x7ffffffe },
        { ...item, preview: '', processing: true }] });
      assert.equal(await read('#scheduled-items p'), item.preview);
      assert.equal(await page.$('#scheduled-items b'), null);
      assert.ok((await read('#scheduled-items')).includes(lang === 'ar' ? 'عند الاتصال بالإنترنت' : 'When online'));
      assert.ok((await read('#scheduled-items')).includes(lang === 'ar' ? 'جارٍ تجهيز الفيديو' : 'Processing video'));
      assert.ok(await page.$eval('#scheduled', box => box.scrollWidth <= box.clientWidth));
      await page.click('#scheduled-refresh');
      assert.equal(await read('#scheduled-items'), '');
      await finish({ ...reply, peer: 'user:2', items: [item] });
      assert.equal(await read('#scheduled-items'), '');
      const unavailable = await read('#scheduled-status');
      assert.ok(unavailable);
      await page.click('#scheduled-refresh');
      await finish({ error: 'private' }, 502);
      assert.equal(await read('#scheduled-status'), unavailable);
      await page.click('#scheduled-refresh');
      await finish(reply);
      assert.equal(await read('#scheduled-status'), lang === 'ar' ? 'لا توجد رسائل مجدولة في هذه المحادثة.' : 'No scheduled messages in this chat.');
      await page.click('#scheduled-refresh');
      await page.keyboard.press('Escape');
      await page.waitForSelector('#scheduled:not([open])');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-peer-profile');
      await open();
      await page.evaluate(data => window.pending.shift()(data, 200), { ...reply, items: [item] });
      assert.equal(await read('#scheduled-items'), '');
      await finish({ ...reply, partial: true });
      assert.equal(await read('#scheduled-status'), lang === 'ar' ? 'تعذّر عرض بعض الرسائل المجدولة.' : 'Some scheduled messages could not be shown.');
      await page.click('#scheduled-refresh');
      await page.evaluate(() => void openPeer('user:2'));
      await page.waitForSelector('#scheduled:not([open])');
      await page.evaluate(data => window.pending.shift()(data, 200), { ...reply, items: [item] });
      assert.equal(await read('#scheduled-items'), '');
      await page.evaluate(() => openPeer('user:1'));
      await open();
      await page.evaluate(() => setAccountSwitchBusy(true));
      await page.waitForSelector('#scheduled:not([open])');
      await page.evaluate(data => window.pending.shift()(data, 200), { ...reply, items: [item] });
      assert.equal(await read('#scheduled-items'), '');
      assert.equal(await read('#scheduled-peer'), '');
      for (const call of await page.evaluate(() => window.calls)) assert.deepEqual(call, ['?peer=user%3A1', 'GET', 'no-store']);
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log('Scheduled history: English and Arabic, keyboard, stale replies, account changes, partial and empty queues passed.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
