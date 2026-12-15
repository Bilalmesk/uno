const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'],
  });
  try {
    for (const [width, lang] of [[1280, 'en'], [550, 'ar']]) {
      const page = await browser.newPage();
      await page.setViewport({ width, height: 860 });
      await page.evaluateOnNewDocument(l => localStorage.setItem('uno-lang', l), lang);
      const requests = [];
      page.on('request', r => {
        if (r.method() === 'POST') requests.push(new URL(r.url()).pathname);
      });
      const errors = [];
      page.on('pageerror', e => errors.push(String(e)));
      await page.goto(process.argv[2], {waitUntil:'networkidle2'});
      const row = '.msg[data-id="405"]';
      const bubble = row + ' .bubble .body';
      const menu = '#message-menu';
      await page.waitForSelector(bubble);
      await page.waitForFunction(() => state.status?.state === 'ready');
      const rightClick = async () => {
        await page.$eval(bubble, el => el.scrollIntoView({block:'center'}));
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await page.click(bubble, {button:'right'});
      };
      await rightClick();
      await page.waitForSelector(menu, {visible:true});
      await page.waitForFunction(() => document.activeElement.dataset.messageMenuAction === 'reply');
      const box = await page.$eval(menu, el => {
        const r = el.getBoundingClientRect();
        return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
      });
      assert.ok(box, 'the menu stays within a compact Arabic or wide English viewport');
      if (lang === 'ar') assert.match(await page.$eval(menu, el => el.textContent), /[\u0600-\u06ff]/);
      assert.equal(await page.$eval('#chat-row-menu', el => el.hidden), true);
      const initialPosts = requests.length;
      await page.keyboard.press('Escape');
      assert.equal(await page.$eval(menu, el => el.hidden), true);
      assert.equal(await page.$eval(row, el => document.activeElement === el), true);
      await page.keyboard.down('Shift');
      await page.keyboard.press('F10');
      await page.keyboard.up('Shift');
      await page.waitForSelector(menu, {visible:true});
      await page.waitForFunction(() => document.activeElement.dataset.messageMenuAction === 'reply');
      await page.keyboard.press('ArrowDown');
      assert.equal(await page.evaluate(() => document.activeElement.dataset.messageMenuAction), 'react');
      await page.keyboard.press('Home');
      await page.keyboard.press('Enter');
      assert.equal(await page.evaluate(() => state.replyTo), 405);
      assert.equal(await page.$eval('#composer', el => document.activeElement === el), true);
      await page.click('#reply-cancel');
      await rightClick();
      await page.waitForSelector(menu, {visible:true});
      await page.click(menu + ' [data-message-menu-action="react"]');
      assert.equal(await page.$eval(row + ' #react-picker', el => el.contains(document.activeElement)), true);
      assert.equal(requests.length, initialPosts, 'opening menus, reply and opening reactions do not send requests');
      await rightClick();
      await page.waitForSelector(menu, {visible:true});
      await page.click(menu + ' [data-message-menu-action="select"]');
      assert.deepEqual(await page.evaluate(() => [...state.selection]), [405]);
      await page.click('#sel-bar [data-sel="cancel"]');
      const nativeSelection = await page.$eval(row + ' .body', el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
        const e = new MouseEvent('contextmenu', {bubbles:true, cancelable:true, button:2});
        el.dispatchEvent(e);
        getSelection().removeAllRanges();
        return !e.defaultPrevented;
      });
      assert.equal(nativeSelection, true, 'selected text keeps its native context menu');
      const nativeInput = await page.$eval('#composer', el =>
        el.dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, cancelable:true, button:2})));
      assert.equal(nativeInput, true, 'the input retains the native context menu');

      const more = '.msg[data-id="411"] .msg-more';
      const menuReady = async () => {
        await page.waitForSelector(menu, {visible:true});
        await page.waitForFunction(() => document.activeElement.dataset.messageMenuAction === 'reply');
      };
      await page.$eval(more, el => el.scrollIntoView({block:'center'}));
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      await page.focus(more);
      await page.keyboard.press('Enter');
      await menuReady();
      await page.keyboard.press('Escape');
      assert.equal(await page.$eval(more, el => document.activeElement === el), true,
        'Escape restores the actual media menu button, not just its message row');
      assert.deepEqual(await page.$eval(more, el =>
        ['aria-haspopup', 'aria-controls', 'aria-expanded'].map(name => el.getAttribute(name))),
      ['menu', 'message-menu', 'false']);
      await page.keyboard.down('Shift');
      await page.keyboard.press('F10');
      await page.keyboard.up('Shift');
      await menuReady();
      await page.keyboard.press('Escape');
      assert.equal(await page.$eval(more, el => el === document.activeElement), true);
      await page.keyboard.press('Space');
      await menuReady();
      assert.equal(await page.$eval(more, el => el.getAttribute('aria-expanded')), 'true');
      await page.evaluate(() => renderMessages());
      await page.waitForFunction(selector =>
        document.querySelector('#message-menu').hidden && document.activeElement === document.querySelector(selector), {}, more);
      assert.equal(await page.$eval(more, el => el.getAttribute('aria-expanded')), 'false',
        'a same-message redraw closes the stale popup and restores the corresponding button');

      await page.$eval(more, el => el.scrollIntoView({block:'center'}));
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      await page.click(more);
      await menuReady();
      await page.click('#composer');
      assert.equal(await page.$eval(menu, el => el.hidden), true);
      assert.equal(await page.$eval(more, el => el.getAttribute('aria-expanded')), 'false');
      assert.equal(await page.$eval('#composer', el => document.activeElement === el), true,
        'outside pointer focus is not stolen by restoration');
      assert.equal(requests.length, initialPosts, 'opening and dismissing the media menu never sends a request');

      const video = '.msg[data-id="412"] .play.video';
      await page.focus(video);
      await page.keyboard.down('Shift');
      await page.keyboard.press('F10');
      await page.keyboard.up('Shift');
      assert.equal(await page.$eval(menu, el => el.hidden), true, 'video controls keep their own keyboard behavior');
      assert.equal(await page.$eval(video, el => el === document.activeElement), true);

      await page.$eval(more, el => el.scrollIntoView({block:'center'}));
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      await page.focus(more);
      await page.keyboard.press('Enter');
      await menuReady();
      await page.keyboard.press('Tab');
      assert.equal(await page.$eval(menu, el => el.hidden && !el.contains(document.activeElement)), true, 'Tab exits the menu');
      // Native Tab can scroll to the next bubble below the opener. Open the
      // next test's menu only after that legitimate scroll has settled.
      await page.$eval(more, el => el.scrollIntoView({block:'center'}));
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      await page.focus(more);
      await page.keyboard.press('Enter');
      await menuReady();
      await page.evaluate(() => openPeer('user:2'));
      assert.equal(await page.$eval(menu, el => el.hidden), true, 'a different chat cannot inherit an open message menu');
      assert.equal(await page.evaluate(() => Boolean(document.activeElement.closest('.msg-more'))), false,
        'focus is not restored to a media button in the next chat');
      assert.equal(await page.evaluate(() => state.replyTo), null);
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log('Message bubble menus: exact local actions, keyboard and RTL, selected text, native input, no sends, and stale chat guards passed.');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
