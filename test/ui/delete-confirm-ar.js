const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// Deleting one message asks a confirmation, and that confirmation follows the
// interface language. It used to be a bare English string for Arabic windows;
// the selection-bar confirm was already translated, the single-message one was
// not.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const TARGET = process.argv[2] || 'http://127.0.0.1:8902/#peer=user:1';
  try {
    for (const [lang, own] of [['ar', false], ['ar', true], ['en', false]]) {
      const page = await browser.newPage();
      await page.setViewport({ width: 1000, height: 760 });
      if (lang === 'ar') await page.evaluateOnNewDocument(() => localStorage.setItem('uno-lang', 'ar'));
      else await page.evaluateOnNewDocument(() => localStorage.removeItem('uno-lang'));
      // Exercise the fallback separately from Chromium's native light dismiss.
      if (own) await page.evaluateOnNewDocument(() => { delete HTMLDialogElement.prototype.closedBy; });
      await page.goto(TARGET, { waitUntil: 'networkidle2' });
      await page.waitForSelector('.msg[data-id="405"]', { visible: true });
      await page.waitForFunction(() => state.status?.state === 'ready');
      // Pick an incoming message for "for me" and the own 406 for "for everyone".
      // Delete lives in the message sheet the row's ellipsis opens now.
      const rowID = own ? '406' : '405';
      const selector = `#message-menu [data-message-menu-action="${own ? 'delete' : 'delete_me'}"]`;
      const bubble = own ? '.msg[data-id="406"] .bubble' : '.msg[data-id="405"] .bubble';
      await page.$eval(bubble, (el) => el.scrollIntoView({ block: 'center' }));
      await page.hover(bubble);
      await page.click(`.msg[data-id="${rowID}"] .msg-actions [data-act="menu"]`);
      await page.waitForSelector(selector, { visible: true, timeout: 4000 });
      await page.click(selector);
      await page.setViewport({ width: 320, height: 560 });
      const message = await page.$eval('#action-confirm[open] #action-confirm-description', el => el.textContent);
      assert.equal(await page.evaluate(() => document.activeElement.id), 'action-confirm-cancel');
      assert.ok(await page.$eval('#action-confirm', el => el.scrollWidth <= el.clientWidth));
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'action-confirm-approve');
      await page.evaluate(() => document.querySelector('#action-confirm-approve').click());
      assert.ok(await page.$('#action-confirm[open]'));
      if (own) {
        const padding = await page.$eval('#action-confirm', el => {
          el.removeAttribute('closedby');
          const rect = el.getBoundingClientRect();
          return { x: rect.left + rect.width / 2, y: rect.top + 6 };
        });
        await page.mouse.click(padding.x, padding.y);
        assert.ok(await page.$('#action-confirm[open]'), 'padding does not count as the backdrop');
        await page.mouse.move(padding.x, padding.y);
        await page.mouse.down();
        await page.mouse.move(3, 3);
        await page.mouse.up();
        assert.ok(await page.$('#action-confirm[open]'), 'dragging from inside does not dismiss');
        await page.mouse.click(3, 3);
      } else if (lang === 'ar') await page.mouse.click(3, 3);
      else await page.keyboard.press('Escape');
      await page.waitForSelector('#action-confirm', { hidden: true, timeout: 3000 });
      assert.ok(message, `${lang} own=${own}: the delete confirmation appeared`);
      if (lang === 'ar') {
        assert.match(message, /[\u0600-\u06ff]/, `${lang} own=${own}: the confirmation is Arabic: ${message}`);
        assert.ok(!/Delete this message/.test(message), `${lang} own=${own}: no English fallback: ${message}`);
      } else {
        assert.match(message, /Delete this message for you only\?/, `English confirmation: ${message}`);
      }
      await page.close();
    }
    console.log('Delete confirmation: the single-message prompt follows the interface language.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err.message); process.exit(1); });
