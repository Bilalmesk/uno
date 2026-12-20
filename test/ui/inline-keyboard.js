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

    // A receipt only updates ticks. Also force a whole repaint to exercise
    // focus restoration when a genuine history change replaces the control.
    await page.focus(first);
    await page.evaluate(() => {
      window.beforeReadButton = document.activeElement;
      __unoEvent('read', {peer_key:'user:1',max_id:450});
    });
    assert.equal(await page.$eval(first, b => b === window.beforeReadButton && document.activeElement === b), true,
      'a read receipt rebuilt an unrelated keyboard');
    await page.evaluate(() => renderMessages());
    assert.equal(await page.$eval(first, b => b !== window.beforeReadButton), true);
    assert.equal(await page.$eval(first, b => document.activeElement === b), true,
      'a full repaint lost focus on the same callback button');
    assert.equal((await stats()).bot_buttons.length, 1);

    // An updated message row also replaces the link node. Re-find only the
    // same displayed link, without invoking navigation.
    await page.focus(link);
    await page.evaluate(() => {
      const original = state.messages.find(m => m.msg_id === 408);
      window.beforeRowUpdate = document.activeElement;
      __unoEvent('message', {peer_key:'user:1',message:{...original,text:'Updated synthetic message caption'}});
    });
    assert.equal(await page.$eval(link, b => b !== window.beforeRowUpdate && document.activeElement === b), true,
      'a row update lost focus on the same link button');
    assert.deepEqual((await stats()).links || [], []);
    await page.focus('#composer');
    await page.evaluate(() => { __unoEvent('read', {peer_key:'user:1',max_id:452}); renderMessages(); });
    assert.equal(await page.$eval('#composer', control => document.activeElement === control), true,
      'repainting an inline keyboard must not steal unrelated composer focus');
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
    // Hold actual browser requests while a normal message repaint replaces
    // the controls. A second trusted click must not have a second side effect.
    await page.evaluate(() => {
      window.heldBotCalls = [];
      window.savedFetch = window.fetch;
      window.fetch = (input, options) => {
        if (new URL(input, location.href).pathname !== '/api/bot-button') {
          return window.savedFetch(input, options);
        }
        return new Promise(resolve => window.heldBotCalls.push({
          body: JSON.parse(options.body), finish: message => resolve(Response.json({message})),
        }));
      };
    });
    await page.focus(first);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.heldBotCalls.length === 1);
    assert.ok(await page.$eval(first, b => document.activeElement === b && b.matches(':focus-visible')),
      'starting a callback stole keyboard focus');
    await page.evaluate(() => { __unoEvent('read', {peer_key:'user:1',max_id:451}); renderMessages(); });
    assert.equal(await page.$eval(first, b => document.activeElement === b && b.matches(':focus-visible')), true,
      'the pending button lost visible keyboard focus after repaint');
    await page.click(first);
    const callbackCount = await page.evaluate(() => window.heldBotCalls.length);
    assert.equal(callbackCount, 1, 'a repaint re-enabled an in-flight bot action');
    const pending = await page.$eval(first, (b) => ({
      busy: b.getAttribute('aria-busy'),
      disabled: b.getAttribute('aria-disabled'),
      status: b.closest('.inline-keyboard').querySelector('[role="status"]')?.textContent.trim(),
      visible: !b.closest('.inline-keyboard').querySelector('[role="status"]')?.hidden,
    }));
    assert.deepEqual(pending, { busy: 'true', disabled: 'true', status: 'بانتظار رد البوت…', visible: true });

    // A new bot keyboard can reuse the message and coordinates. Its old
    // answer no longer belongs to the new action, even in the same chat.
    await page.focus(first);
    await page.evaluate(() => {
      const message = state.messages.find(m => m.msg_id === 408);
      const rows = JSON.parse(message.inline_buttons);
      rows[0][0].proof = 'c'.repeat(64);
      rows[0][0].text = 'Different exact action';
      __unoEvent('message', {peer_key:'user:1',edited:true,
        message:{...message,inline_buttons:JSON.stringify(rows),edit_ts:(message.edit_ts||0)+1}});
      window.heldBotCalls[0].finish('Old keyboard result');
    });
    assert.equal(await page.$eval('.msg[data-id="408"]', row => document.activeElement === row), true,
      'a changed action falls back to the message, never the new button');
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => window.heldBotCalls.length), 1,
      'Enter on the fallback must not trigger the replacement action');
    await page.click(first);
    await page.waitForFunction(() => window.heldBotCalls.length === 2);
    await page.evaluate(() => window.heldBotCalls[1].finish('Current keyboard result'));
    await page.waitForFunction(() => document.querySelector('#toasts').textContent.includes('Current keyboard result'));
    assert.doesNotMatch(await page.$eval('#toasts', e => e.textContent), /Old keyboard result/);
    await page.$eval(first, (b) => {
      if (b.hasAttribute('aria-busy') || b.hasAttribute('aria-disabled')) throw Error('completed control still busy');
    });

    // Coming back to the same chat preserves the operation's pending lock
    // but the old window generation must not get a chance to show its reply.
    await page.click(first);
    await page.waitForFunction(() => window.heldBotCalls.length === 3);
    await page.evaluate(() => { state.chatLoad++; renderMessages(); });
    assert.equal(await page.$eval(first, b => b.getAttribute('aria-busy')), 'true');
    await page.click(first);
    assert.equal(await page.evaluate(() => window.heldBotCalls.length), 3);
    await page.evaluate(() => window.heldBotCalls[2].finish('Previous view result'));
    await page.waitForFunction(() => !document.querySelector('.msg[data-id="408"] .inline-key[data-inline-proof]').hasAttribute('aria-busy'));
    assert.doesNotMatch(await page.$eval('#toasts', e => e.textContent), /Previous view result/);

    // A separate active account/scope must get neither old feedback nor a
    // waiting control after the same DOM happens to contain the same IDs.
    await page.click(first);
    await page.waitForFunction(() => window.heldBotCalls.length === 4);
    await page.evaluate(() => {
      accountView.snapshot = {scope: 'next-fixture-account'};
      renderMessages();
      window.heldBotCalls[3].finish('Previous account result');
    });
    assert.equal(await page.$eval(first, b => document.activeElement === b), false,
      'focus must not transfer into a different account that reuses a message ID');
    await page.waitForFunction(() => !document.querySelector('.msg[data-id="408"] .inline-key[data-inline-proof]').hasAttribute('aria-busy'));
    assert.doesNotMatch(await page.$eval('#toasts', e => e.textContent), /Previous account result/);

    await page.setViewport({width: 320, height: 800});
    await page.evaluate(() => {
      const message = state.messages.find(m => m.msg_id === 408);
      const rows = JSON.parse(message.inline_buttons);
      rows.push(['خيار طويل قابل للقراءة', 'Continue at 1080p', 'التالي · العربية', 'More choices'].map((text, col) => ({
        text, row: 4, col, proof: ['d','e','f','1'][col].repeat(64),
      })));
      message.inline_buttons = JSON.stringify(rows);
      renderMessages();
    });
    const compact = await page.$eval('.msg[data-id="408"] .inline-keyboard', board => {
      const area = board.getBoundingClientRect();
      const rows = [...board.querySelectorAll('.inline-key-row')];
      const last = [...rows.at(-1).querySelectorAll('.inline-key')];
      const first = [...rows[0].querySelectorAll('.inline-key')].map(b => b.getBoundingClientRect());
      const pane = document.querySelector('#messages').getBoundingClientRect();
      return {
        rows: rows.length,
        twoTogether: first.length === 2 && Math.abs(first[0].top - first[1].top) < 1,
        fitsPane: area.left >= pane.left - 1 && area.right <= pane.right + 1,
        coordinates: last.map(b => [b.dataset.inlineRow, b.dataset.inlineCol]),
        contained: last.every(b => {
          const r = b.getBoundingClientRect();
          return r.width >= 40 && r.height >= 35 && r.left >= area.left - 1 && r.right <= area.right + 1;
        }),
      };
    });
    assert.deepEqual(compact, {
      rows: 3, twoTogether: true, fitsPane: true,
      coordinates: [['4','0'],['4','1'],['4','2'],['4','3']], contained: true,
    });

    console.log('PASS inline menu rows, deliberate clicks, bounded RTL layout, retained keyboard focus, pending state and stale reply guards');
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
