// Exercises the real sign-in screen against the anonymous login fixture.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    for (const lang of ['en', 'ar']) {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.setViewport({ width: 390, height: 560 });
      await page.evaluateOnNewDocument(language => localStorage.setItem('uno-lang', language), lang);
      let calls = 0, held;
      const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
      const code = seconds => ({ status: { state: 'need_phone' }, image: { png, expires: Date.now() / 1000 + seconds } });
      const reply = body => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
      await page.setRequestInterception(true);
      page.on('request', req => {
        if (!req.url().endsWith('/api/auth/qr')) return req.continue();
        assert.equal(req.method(), 'POST');
        assert.equal(req.postData(), '{}');
        calls++;
        if (calls === 3) { held = req; return; }
        if (calls === 5) return req.respond(reply({ status: { state: 'need_password', password_hint: 'fixture' } }));
        return req.respond(reply(code(calls === 1 ? 1 : 60)));
      });
      await page.goto(process.argv[2], { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#qr-start', { visible: true });
      assert.equal(await page.evaluate(() => document.documentElement.lang), lang);
      assert.equal(calls, 0);
      const visibleCode = () => page.waitForFunction(() => {
        const img = document.querySelector('#qr-image');
        return !img.hidden && img.naturalWidth > 0;
      }, { timeout: 5000 });
      await page.click('#qr-start');
      await visibleCode();
      await page.waitForResponse(r => r.url().endsWith('/api/auth/qr'), { timeout: 5000 });
      await visibleCode();
      assert.equal(calls, 2);
      assert.equal(await page.evaluate(() => document.activeElement.id), 'qr-back');
      const next = page.waitForRequest(r => r.url().endsWith('/api/auth/qr'));
      await page.evaluate(() => window.__unoEvent('qr_refresh', {}));
      await next;
      await page.click('#qr-back');
      const late = page.waitForResponse(r => r.url().endsWith('/api/auth/qr'));
      await held.respond(reply(code(60)));
      await late;
      await page.waitForSelector('#form-phone', { visible: true });
      assert.equal(await page.$eval('#qr-image', el => el.hasAttribute('src')), false);
      assert.equal(await page.evaluate(() => JSON.stringify(localStorage).includes('iVBORw0KGgo')), false);
      await page.click('#qr-start');
      await visibleCode();
      await page.evaluate(() => window.__unoEvent('qr_refresh', {}));
      await page.waitForSelector('#form-password', { visible: true, timeout: 5000 });
      assert.equal(await page.$eval('#qr-image', el => el.hasAttribute('src')), false);
      assert.match(await page.$eval('#password-hint', el => el.textContent), /fixture/);
      assert.deepEqual(errors, []);
      await page.close();
      console.log('PASS', lang, 'QR expiry, cancel during refresh, stale reply, and password challenge');
    }
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
