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
      const passwords = [];
      let backs = 0;
      const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
      const code = seconds => ({ status: { state: 'need_phone' }, image: { png, expires: Date.now() / 1000 + seconds } });
      const reply = body => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
      await page.setRequestInterception(true);
      page.on('request', req => {
        if (req.url().endsWith('/api/auth/password/back')) {
          assert.equal(req.method(), 'POST');
          assert.equal(req.postData(), '{}');
          backs++;
          return req.respond(reply({state:'need_phone'}));
        }
        if (req.url().endsWith('/api/auth/password')) {
          assert.equal(req.method(), 'POST');
          assert.deepEqual(JSON.parse(req.postData()), {password:'  fixture only  '});
          passwords.push(req);
          return;
        }
        if (!req.url().endsWith('/api/auth/qr')) return req.continue();
        assert.equal(req.method(), 'POST');
        assert.equal(req.postData(), '{}');
        calls++;
        if (calls === 3) { held = req; return; }
        if (calls === 5 || calls === 6) return req.respond(reply({ status: { state: 'need_password', password_hint: 'fixture' } }));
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
      const field = '#two-step-password';
      const submit = '#form-password .primary';
      await page.click(submit);
      assert.equal(await page.$eval(field, el => el.validity.valueMissing), true);
      await page.type(field, '  fixture only  ');
      const toggle = () => page.$eval('#pw-toggle', el =>
        [el.tagName, el.type, el.getAttribute('aria-label'), el.getAttribute('aria-pressed')]);
      const name = lang === 'ar' ? 'إظهار كلمة المرور' : 'Show password';
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'pw-toggle');
      assert.deepEqual(await toggle(), ['BUTTON', 'button', name, 'false']);
      await page.keyboard.press('Space');
      assert.deepEqual(await toggle(), ['BUTTON', 'button', name, 'true']);
      assert.equal(await page.$eval(field, el=>el.type), 'text');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Enter');
      assert.deepEqual(await toggle(), ['BUTTON', 'button', name, 'false']);
      assert.equal(await page.$eval(field, el=>el.type), 'password');
      await page.click('#pw-toggle');
      assert.equal(await page.$eval(field, el=>el.type), 'text');
      const send = async () => {
        const sent = page.waitForRequest(r => r.url().endsWith('/api/auth/password'));
        await page.click(submit);
        await sent;
        assert.deepEqual(await toggle(), ['BUTTON', 'button', name, 'false']);
        assert.deepEqual(await page.$eval(field, el=>[el.type,el.disabled]), ['password',true]);
        assert.equal(await page.$eval('#password-back', el=>el.disabled),true);
        await page.$eval('#form-password', f=>f.requestSubmit());
      };
      await send();
      await passwords[0].respond({...reply({error:'wait',retry_after:2}),status:429});
      await page.waitForFunction(()=>!document.querySelector('#two-step-password').disabled);
      assert.equal(await page.$eval(submit, el=>el.disabled),true);
      await page.$eval('#form-password', f=>f.requestSubmit());
      await page.waitForFunction(()=>!document.querySelector('#form-password .primary').disabled);
      assert.equal(passwords.length,1);
      await send();
      await passwords[1].respond({...reply({error:'that password is not correct'}),status:400});
      await page.waitForFunction(()=>!document.querySelector('#two-step-password').disabled);
      assert.match(await page.$eval('#login-error', el=>el.textContent), lang==='ar'?/غير صحيحة/:/not correct/);
      await send();
      await passwords[2].respond(reply({state:'need_phone'}));
      await page.waitForSelector('#form-phone',{visible:true});
      assert.deepEqual(await page.$eval(field, el=>[el.value,el.type]),['','password']);
      assert.equal(passwords.length,3);
      await page.click('#qr-start');
      await page.waitForSelector('#form-password', {visible:true,timeout:5000});
      await page.type(field,'discard this');
      await page.click('#pw-toggle');
      await page.click('#password-back');
      await page.waitForSelector('#form-phone',{visible:true});
      assert.equal(backs,1);
      assert.equal(passwords.length,3);
      assert.deepEqual(await page.$eval(field, el=>[el.value,el.type]),['','password']);
      assert.equal(await page.$eval('#password-hint', el=>el.textContent),'');
      assert.equal(await page.$eval('#form-phone input', el=>el===document.activeElement),true);
      assert.deepEqual(errors, []);
      await page.close();
      console.log('PASS', lang, 'QR expiry, cancellation, stale reply, password masking, flood wait, refusal and cleanup');
    }
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
