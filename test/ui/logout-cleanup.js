const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    for (const [lang, savedSignInPending] of [['en', false], ['ar', false], ['en', true], ['ar', true]]) {
      const context = await browser.createBrowserContext();
      try {
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', err => errors.push(err.message));
        const scope = (lang === 'en' ? 'a' : 'b').repeat(32);
        const active = lang === 'en' ? 'primary' : 'b'.repeat(32);
        await page.evaluateOnNewDocument((lang, scope, active, savedSignInPending) => {
          localStorage.setItem(active === 'primary' ? 'uno-lang' : 'uno-profile:' + active + ':uno-lang', lang);
          const log = [];
          window.logoutRequests = log;
          window.releaseCleanup = null;
          const partial = {
            state: 'need_phone', configured: true, logout_cleanup_pending: true,
            logout_session_cleanup_pending: savedSignInPending, sign_out_unconfirmed: savedSignInPending,
          };
          window.confirm = () => true;
          window.ipc = { postMessage(raw) {
            const req = JSON.parse(raw);
            const reply = (status, body) => queueMicrotask(() => window.__unoReply(req.id, status, body, req.account_scope));
            if (req.path === '/api/accounts/bootstrap') return reply(200, { active, scope, profiles: [{ id: active }] });
            if (req.account_scope !== scope) return reply(409, { error: 'fixture stale view' });
            if (req.path === '/api/auth/logout') {
              log.push({ path: req.path, scope: req.account_scope, method: req.method });
              if (log.length === 1) return reply(502, { error: 'Could not confirm Telegram sign-out. The local cache was not cleared.' });
              return reply(200, partial);
            }
            if (req.path === '/api/auth/logout-cleanup') {
              log.push({ path: req.path, scope: req.account_scope, method: req.method });
              if (log.length === 3) {
                window.releaseCleanup = () => reply(200, partial);
                return;
              }
              return reply(200, { state: 'need_phone', configured: true, sign_out_unconfirmed: savedSignInPending });
            }
            if (req.path === '/api/state') return reply(200, { state: 'ready', configured: true, self: { id: 42, first_name: 'Fixture' } });
            if (req.path === '/api/dialogs') return reply(200, { dialogs: [] });
            return reply(200, {});
          } };
        }, lang, scope, active, savedSignInPending);
        await page.goto(process.argv[2] || 'http://127.0.0.1:8901/', { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#btn-settings', { visible: true });
        await page.click('#btn-settings');
        await page.click('#settings-tab-account');
        await page.click('#btn-logout');
        const failure = lang === 'en' ? 'Could not confirm Telegram sign-out.' : 'تعذّر تأكيد تسجيل الخروج';
        await page.waitForFunction(text => document.querySelector('#toasts').textContent.includes(text), {}, failure);
        assert.equal(await page.$eval('#app', el => el.hidden), false, 'unconfirmed sign-out left the ready account');
        assert.equal(await page.$eval('#logout-cleanup', el => el.hidden), true);
        await page.waitForFunction(() => !document.querySelector('#toasts').textContent.trim());

        await page.click('#btn-logout');
        await page.waitForSelector('#logout-cleanup-retry', { visible: true });
        assert.equal(await page.$eval('html', el => el.lang), lang);
        assert.equal(await page.$eval('#app', el => el.hidden), true);
        const warning = await page.$eval('#logout-cleanup-copy', el => el.textContent);
        if (savedSignInPending) {
          // Enforce the guidance, not one sentence structure: the saved
          // sign-in remains, login is blocked, and both restart and account
          // switching must wait until the user tries cleanup here.
          const notice = lang === 'en'
            ? [/could not remove this profile’s saved sign-in/, /signing in cannot start/, /retry here/i, /do not restart.*or switch accounts/]
            : [/إزالة تسجيل الدخول المحفوظ/, /لا يمكن بدء تسجيل الدخول/, /أعد المحاولة من هنا/, /لا تعد التشغيل.*لا تبدّل الحساب/];
          for (const guidance of notice) assert.match(warning, guidance, `${lang}: saved sign-in cleanup guidance`);
          const note = await page.$eval('#logout-unconfirmed', el => el.textContent);
          assert.match(note, lang === 'en' ? /^Telegram could not be told/ : /^تعذّر إبلاغ تيليجرام/);
        } else {
          assert.match(warning, lang === 'en'
            ? /You’re signed out, but Uno couldn’t clear all cached chats and media/
            : /تم تسجيل خروجك.*لم يتمكّن من إزالة/);
        }

        await page.click('#logout-cleanup-retry');
        await page.waitForFunction(() => Boolean(window.releaseCleanup));
        assert.equal(await page.$eval('#logout-cleanup-retry', el => el.disabled), true);
        await page.evaluate(() => window.releaseCleanup());
        const pending = savedSignInPending
          ? (lang === 'en' ? 'may still have the saved sign-in' : 'قد يظل تسجيل الدخول محفوظًا')
          : (lang === 'en' ? 'You are still signed out.' : 'لم يكتمل المسح المحلي');
        await page.waitForFunction(text => document.querySelector('#logout-cleanup-error').textContent.includes(text), {}, pending);
        await page.click('#logout-cleanup-retry');
        await page.waitForSelector('#logout-cleanup', { hidden: true });
        await page.waitForSelector('#form-phone', { visible: true });
        if (savedSignInPending) {
          const note = await page.$eval('#logout-unconfirmed', el => el.textContent);
          assert.match(note, lang === 'en' ? /^Signed out on this device/ : /^سُجّل الخروج على هذا الجهاز/);
        }
        assert.deepEqual(await page.evaluate(() => window.logoutRequests), ['logout', 'logout', 'logout-cleanup', 'logout-cleanup']
          .map(path => ({ path: '/api/auth/' + path, scope, method: 'POST' })));
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    }
    console.log('Sign-out distinguishes an unconfirmed Telegram result from a signed-out profile with incomplete local cleanup; scoped local retry and both languages passed.');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
