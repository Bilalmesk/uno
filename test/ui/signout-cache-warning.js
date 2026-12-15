const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const extra = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  try {
    for (const [lang, active, scope] of [['en', 'primary', 'a'.repeat(32)], ['ar', extra, 'b'.repeat(32)]]) {
      const context = await browser.createBrowserContext();
      try {
        const page = await context.newPage();
        await page.evaluateOnNewDocument((lang, active, scope, extra) => {
          const pref = active === 'primary' ? 'uno-lang' : 'uno-profile:' + active + ':uno-lang';
          localStorage.setItem(pref, lang);
          window.logoutRequests = [];
          window.ipc = { postMessage(raw) {
            const req = JSON.parse(raw);
            const reply = (status, body) => queueMicrotask(() => window.__unoReply(req.id, status, body, req.account_scope));
            if (req.path === '/api/accounts/bootstrap') {
              return reply(200, { active, scope, profiles: [{ id: 'primary' }, { id: extra }] });
            }
            if (req.path === '/api/auth/logout') {
              window.logoutRequests.push({ scope: req.account_scope, method: req.method });
              return reply(200, { state: 'need_phone', configured: true });
            }
            if (req.account_scope !== scope) return reply(409, { error: 'stale profile' });
            if (req.path === '/api/state') {
              return reply(200, { state: 'ready', configured: true, self: { id: active === 'primary' ? 30 : 31, first_name: 'Fixture' } });
            }
            if (req.path === '/api/dialogs') return reply(200, { dialogs: [] });
            return reply(200, {});
          } };
        }, lang, active, scope, extra);
        await page.goto(process.argv[2] || 'http://127.0.0.1:8901/', { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#btn-settings', { visible: true });
        await page.click('#btn-settings');
        await page.click('#settings-tab-account');
        await page.waitForSelector('#btn-logout', { visible: true });
        assert.equal(await page.$eval('html', node => node.lang), lang);

        const warning = lang === 'en'
          ? /clears this profile's cached chats and media/i : /يمسح المحادثات والوسائط المخزّنة محليًا لهذا الحساب/;
        const kept = lang === 'en'
          ? /does not delete Telegram messages or files you saved separately/i : /لا يحذف رسائل تيليجرام أو الملفات التي حفظتها بشكل منفصل/;
        const note = await page.$eval('#btn-logout', el => el.closest('.setting-row').querySelector('p').textContent);
        assert.match(note, warning);
        assert.match(note, kept);
        assert.equal(await page.$eval('#btn-logout', el => el.getAttribute('aria-describedby')), 'logout-note');

        const confirmText = async (accept) => {
          const answered = new Promise(resolve => page.once('dialog', async (dialog) => {
            const result = { type: dialog.type(), message: dialog.message() };
            await (accept ? dialog.accept() : dialog.dismiss());
            resolve(result);
          }));
          await page.click('#btn-logout');
          return answered;
        };
        const cancelled = await confirmText(false);
        assert.equal(cancelled.type, 'confirm');
        assert.match(cancelled.message, lang === 'en'
          ? /clear this profile's cached chats and media/i : /مسح المحادثات والوسائط المخزّنة محليًا لهذا الحساب/);
        assert.match(cancelled.message, lang === 'en'
          ? /Telegram messages and files you saved separately will not be deleted/i : /لن تُحذف رسائل تيليجرام أو الملفات التي حفظتها بشكل منفصل/);
        assert.deepEqual(await page.evaluate(() => window.logoutRequests), []);
        assert.equal(await page.$eval('#settings', el => el.open), true);

        assert.deepEqual(await confirmText(true), cancelled);
        await page.waitForSelector('#form-phone', { visible: true });
        assert.deepEqual(await page.evaluate(() => window.logoutRequests), [{ scope, method: 'POST' }]);
      } finally {
        await context.close();
      }
    }
    console.log('Sign out warns about local cache cleanup in English and Arabic, Cancel sends nothing, and Confirm signs out only the active profile.');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
