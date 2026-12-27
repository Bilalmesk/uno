const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

const url = process.argv[2] || 'http://127.0.0.1:8908/#peer=user:1';
const busy = 'This channel is already scanning. Wait for it to finish and try again.';
const rawError = 'fixture-private-upstream-detail';
const series = [{ key: 'fixture-title', title: 'Fixture title', seasons: [] }];

async function testPage(browser, lang) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  try {
    await page.setViewport({ width: lang === 'ar' ? 380 : 1120, height: 760 });
    await page.evaluateOnNewDocument((lang) => {
      localStorage.setItem('uno-lang', lang);
      const fetchOriginal = window.fetch.bind(window);
      window.fixtureSubtitle = [];
      window.fetch = (input, options) => {
        const path = new URL(typeof input === 'string' ? input : input.url, location.origin).pathname;
        if (path !== '/api/vault' && path !== '/api/vault/scan') return fetchOriginal(input, options);
        return new Promise((resolve) => window.fixtureSubtitle.push({
          path, finish: (body, status) => resolve(Response.json(body, { status })),
        }));
      };
    }, lang);
    await page.goto(url, { waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg');
    assert.equal(await page.$eval('html', (el) => el.dir), lang === 'ar' ? 'rtl' : 'ltr');
    const expect = (en, ar, selector = '#vault-sub') => page.waitForFunction((expected, selector) =>
      document.querySelector(selector)?.textContent === expected, {}, lang === 'ar' ? ar : en, selector);
    // The index is fetched with a shape rather than a sentence: a wait is drawn,
    // not written, so the panel's own words start when it has an answer.
    const expectWaiting = (selector = '#vault-sub') => page.waitForFunction((sel) => {
      const el = document.querySelector(sel);
      return !!el && !!el.querySelector('.waiting-shape') && el.textContent.trim() === '';
    }, {}, selector);
    const send = async (index, path, body, status = 200) => {
      await page.waitForFunction((n) => window.fixtureSubtitle.length > n, {}, index);
      const actual = await page.evaluate(({ index, body, status }) => {
        const request = window.fixtureSubtitle[index];
        request.finish(body, status);
        return request.path;
      }, { index, body, status });
      assert.equal(actual, path, 'unexpected Vault request');
    };
    const open = () => page.click('#btn-vault');
    const close = () => page.click('#vault-close');
    const scan = async () => {
      await page.waitForFunction(() => !document.querySelector('#vault-scan').disabled);
      await page.click('#vault-scan');
      await expect('Scanning this channel for the Vault…', 'جارٍ فحص هذه القناة للخزنة…');
    };
    const vault = '/api/vault', scanPath = '/api/vault/scan';
    await open();
    await expectWaiting();
    await send(0, vault, { series: [] });
    await expect('Nothing indexed here yet. Select Scan channel.', 'لم تُفهرس أي منشورات هنا بعد. اختر «فحص القناة».');
    await expect('No series in this index yet.', 'لا توجد مسلسلات في هذا الفهرس بعد.', '#vault-body .vault-empty');

    await scan();
    await send(1, scanPath, { error: busy }, 502);
    await expect(busy, 'يجري فحص هذه القناة بالفعل. انتظر انتهاء الفحص ثم حاول مجددًا.');
    await scan();
    await send(2, scanPath, { error: rawError }, 502);
    await expect('Uno could not scan this channel. Try again.', 'تعذّر فحص هذه القناة. حاول مجددًا.');
    await scan();
    await send(3, scanPath, { scanned: 1234 });
    await send(4, vault, { series, scan: { complete: true, watermark_id: 23456 } });
    const formatted = await page.evaluate((lang) =>
      new Intl.NumberFormat(lang === 'ar' ? 'ar-u-nu-latn' : []).format(1234), lang);
    await expect(
      `Posts indexed in this scan: ${formatted}. Index saved through message 23456. Indexed series: 1.`,
      `عدد المنشورات التي فُهرست في هذا الفحص: ${formatted}. حُفظ الفهرس حتى الرسالة 23456. عدد المسلسلات المفهرسة: 1.`,
    );

    await close();
    await open();
    await send(5, vault, { series, scan: { complete: false } });
    await expect('Indexed series so far: 1. Select Scan channel to continue.',
      'عدد المسلسلات المفهرسة حتى الآن: 1. اختر «فحص القناة» للمتابعة.');
    await close();
    await open();
    await send(6, vault, { series: [], scan: { complete: true, watermark_id: 0 } });
    await expect('Last scan finished. Indexed series: 0.', 'اكتمل آخر فحص. عدد المسلسلات المفهرسة: 0.');
    await close();
    await open();
    await send(7, vault, { error: rawError }, 500);
    await expect('Uno could not read the Vault index.', 'تعذّرت قراءة فهرس الخزنة.');
    // A scan that hits its own deadline with a saved checkpoint is a pause, not
    // a failure: it says so, keeps the rows it saved, and offers Resume as the
    // only way on. Nothing retries by itself.
    await close();
    await open();
    await send(8, vault, { series, scan: { complete: false, watermark_id: 23456 } });
    await scan();
    await send(9, scanPath, { paused: true, reason: 'deadline', scanned: 42 });
    await page.waitForFunction(() => window.fixtureSubtitle.length === 11);
    // The catalogue GET is deliberately held, then fails: the POST already
    // proved a saved pause, so neither delay nor failure can erase it.
    await expect('Scan paused. Progress saved.', 'توقف الفحص. تم حفظ التقدم.');
    await expect('Resume scan', 'استئناف الفحص', '#vault-scan');
    await page.waitForFunction(() => !document.querySelector('#vault-scan').disabled);
    const savedRows = await page.$eval('#vault-body', el => el.innerHTML);
    await send(10, vault, { error: rawError }, 500);
    await expect('Scan paused. Progress saved. Uno could not read the Vault index.',
      'توقف الفحص. تم حفظ التقدم. تعذّرت قراءة فهرس الخزنة.');
    await expect('Resume scan', 'استئناف الفحص', '#vault-scan');
    assert.equal(await page.$eval('#vault-body', el => el.innerHTML), savedRows, 'saved rows remain visible');
    assert.equal(await page.evaluate(() => window.fixtureSubtitle.length), 11, 'no implicit retry');
    await scan();
    await send(11, scanPath, { paused: true, reason: 'deadline', scanned: 42 });
    await send(12, vault, { series, scan: { complete: false, watermark_id: 23456 } });
    await expect('Scan paused. Progress saved.', 'توقف الفحص. تم حفظ التقدم.');
    await expect('Resume scan', 'استئناف الفحص', '#vault-scan');
    await scan();
    await send(13, scanPath, { paused: true, reason: 'deadline', scanned: 42 });
    await page.waitForFunction(() => window.fixtureSubtitle.length === 15);
    await expect('Resume scan', 'استئناف الفحص', '#vault-scan');
    await scan();
    await page.waitForFunction(() => window.fixtureSubtitle.length === 16);
    await send(14, vault, { error: rawError }, 500);
    await expect('Scanning this channel for the Vault…', 'جارٍ فحص هذه القناة للخزنة…');
    await send(15, scanPath, { scanned: 7 });
    await send(16, vault, { series, scan: { complete: true, watermark_id: 23456 } });
    await expect('Posts indexed in this scan: 7. Index saved through message 23456. Indexed series: 1.',
      'عدد المنشورات التي فُهرست في هذا الفحص: 7. حُفظ الفهرس حتى الرسالة 23456. عدد المسلسلات المفهرسة: 1.');
    await expect('Scan channel', 'فحص القناة', '#vault-scan');
    // A late failed read of the old peer cannot carry its pause onto a
    // different peer, even before the new peer's own catalogue is available.
    await scan();
    await send(17, scanPath, { paused: true, reason: 'deadline', scanned: 42 });
    await page.waitForFunction(() => window.fixtureSubtitle.length === 19);
    await expect('Resume scan', 'استئناف الفحص', '#vault-scan');
    await page.evaluate(() => { void openVault('channel:777'); });
    await expect('Scan channel', 'فحص القناة', '#vault-scan');
    await expectWaiting();
    await send(19, vault, { series: [], scan: { complete: true, watermark_id: 0 } });
    await expect('Last scan finished. Indexed series: 0.', 'اكتمل آخر فحص. عدد المسلسلات المفهرسة: 0.');
    await send(18, vault, { error: rawError }, 500);
    await page.waitForFunction(() => !document.querySelector('#vault-scan').disabled);
    await expect('Last scan finished. Indexed series: 0.', 'اكتمل آخر فحص. عدد المسلسلات المفهرسة: 0.');
    await expect('Scan channel', 'فحص القناة', '#vault-scan');
    assert.deepEqual(errors, [], 'no browser script errors');
  } finally {
    await page.close();
  }
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    args: ['--no-sandbox'], headless: true,
  });
  try {
    for (const lang of ['en', 'ar']) await testPage(browser, lang);
    console.log('ok Vault subtitle: EN/AR opening, scan, scoped retry copy, index states and localized counts');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
