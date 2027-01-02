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
      const deliveries = [];
      let textCode = false;
      const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
      const code = seconds => ({ status: { state: 'need_phone' }, image: { png, expires: Date.now() / 1000 + seconds } });
      const reply = body => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
      await page.setRequestInterception(true);
      page.on('request', req => {
        if (req.url().endsWith('/api/auth/phone')) {
          if (textCode) return req.respond(reply({state:'need_code',code_channel:'word',code_beginning:'T'}));
          return req.respond(reply({state:'need_code',code_channel:'app',can_call:true,resend_at:Date.now()+2500}));
        }
        if (/\/api\/auth\/(call|resend|code)$/.test(req.url())) {
          deliveries.push(req);
          return;
        }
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
      await page.type('#form-phone input', '+0000000');
      await page.click('#form-phone .primary');
      await page.waitForSelector('#code-wait', {visible:true,timeout:5000});
      assert.match(await page.$eval('#code-wait', el=>el.textContent),lang==='ar'?/رمز/:/another code/);
      assert.equal(await page.$eval('#resend-code', el=>el.disabled),true);
      assert.equal(await page.$eval('#call-code', el=>el.disabled),true);
      await page.type('#form-code input','123');
      await page.waitForFunction(()=>!document.querySelector('#call-code').disabled,{timeout:6000});
      assert.equal(deliveries.length,0);
      const call = page.waitForRequest(r=>r.url().endsWith('/api/auth/call'));
      await page.click('#call-code');
      await call;
      assert.equal(await page.$eval('#resend-code', el=>el.disabled),true);
      await page.$eval('#form-code', form=>form.requestSubmit());
      await deliveries[0].respond(reply({state:'need_code',code_channel:'sms'}));
      await page.waitForFunction(()=>document.querySelector('#call-code').hidden && !document.querySelector('#resend-code').disabled);
      assert.equal(await page.$eval('#form-code input', el=>el.value),'');
      assert.equal(deliveries.length,1);
      const resend = page.waitForRequest(r=>r.url().endsWith('/api/auth/resend'));
      await page.click('#resend-code');
      await resend;
      await deliveries[1].respond({...reply({error:'wait',retry_after:2}),status:429});
      await page.waitForFunction(()=>!document.querySelector('#form-code input').disabled);
      assert.equal(await page.$eval('#resend-code', el=>el.disabled),true);
      assert.equal(await page.$eval('#form-code .primary', el=>el.disabled),true);
      await page.waitForFunction(()=>!document.querySelector('#resend-code').disabled);
      const retry = page.waitForRequest(r=>r.url().endsWith('/api/auth/resend'));
      await page.click('#resend-code');
      await retry;
      await deliveries[2].respond(reply({state:'need_code',resend_at:Date.now()+60000}));
      await page.waitForSelector('#code-wait',{visible:true});
      await page.waitForFunction(()=>!document.querySelector('#form-code input').disabled);
      await page.type('#form-code input','12345');
      const signIn = page.waitForRequest(r=>r.url().endsWith('/api/auth/code'));
      await page.click('#form-code .primary');
      await signIn;
      assert.deepEqual(JSON.parse(deliveries[3].postData()),{code:'12345'});
      await deliveries[3].respond(reply({state:'need_password'}));
      await page.waitForSelector('#form-password',{visible:true});
      assert.equal(await page.$eval('#form-code input', el=>el.value),'');
      textCode = true;
      await page.click('#password-back');
      await page.waitForSelector('#form-phone',{visible:true});
      await page.type('#form-phone input','+0000000');
      await page.click('#form-phone .primary');
      const entry = '#form-code input';
      await page.waitForSelector(entry,{visible:true});
      assert.deepEqual(await page.$eval(entry, el=>[el.inputMode,el.dir,el.autocomplete]),['text','auto','one-time-code']);
      assert.match(await page.$eval('#code-label', el=>el.textContent),lang==='ar'?/الكلمة/:/Secret word/);
      await page.type(entry,'wrong');
      await page.click('#form-code .primary');
      assert.equal(await page.$eval(entry, el=>el.validity.customError),true);
      assert.equal(deliveries.length,4);
      const change = page.waitForRequest(r=>r.url().endsWith('/api/auth/resend'));
      await page.click('#resend-code');
      await change;
      await deliveries[4].respond(reply({state:'need_code',code_channel:'phrase',code_beginning:'Tree'}));
      await page.waitForFunction(()=>document.querySelector('#code-channel').textContent.includes('Tree'));
      assert.equal(await page.$eval(entry, el=>el.value),'');
      assert.match(await page.$eval('#code-label', el=>el.textContent),lang==='ar'?/العبارة/:/Secret phrase/);
      await page.type(entry,' tree  house ');
      await page.$eval(entry, el=>{
        el.dispatchEvent(new CompositionEvent('compositionstart'));
        el.form.requestSubmit();
        el.dispatchEvent(new CompositionEvent('compositionend'));
      });
      assert.equal(await page.$eval(entry, el=>el.disabled),false);
      const phrase = page.waitForRequest(r=>r.url().endsWith('/api/auth/code'));
      await page.click('#form-code .primary');
      await phrase;
      assert.deepEqual(JSON.parse(deliveries[5].postData()),{code:'tree  house'});
      await deliveries[5].respond({...reply({error:'invalid code'}),status:400});
      await page.waitForFunction(()=>!document.querySelector('#form-code input').disabled);
      assert.equal(await page.$eval(entry, el=>el.value),' tree  house ');
      assert.equal(deliveries.length,6);
      assert.deepEqual(errors, []);
      await page.close();
      console.log('PASS', lang, 'QR expiry, cancellation, stale reply, password masking, flood wait, refusal, cleanup and code resend deadlines');
    }
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
