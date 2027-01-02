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
      page.setDefaultTimeout(12000);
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
      const menuVisible = () => page.waitForSelector(menu, {visible:true});
      await page.waitForSelector(bubble);
      await page.waitForFunction(() => state.status?.state === 'ready');
      const rightClick = async () => {
        await page.$eval(bubble, el => el.scrollIntoView({block:'center'}));
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await page.click(bubble, {button:'right'});
      };
      await page.$eval('#menu-preferences', el => el.open = true);
      await page.waitForSelector('#menu-pref-reply');
      await page.select('#menu-pref-reply', 'extended');
      await page.select('#menu-pref-forward', 'hidden');
      assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem(profileKey('uno-message-menu')))),
        {reply:'extended', forward:'hidden'});
      const items = () => page.$$eval('#message-menu button', els => els.map(el => el.dataset.messageMenuAction));
      await rightClick();
      await menuVisible();
      assert.ok(!(await items()).includes('reply') && !(await items()).includes('forward'));
      assert.ok((await items()).includes('select'));
      await page.keyboard.press('Escape');
      await page.keyboard.down('Control');
      await rightClick();
      await page.keyboard.up('Control');
      await menuVisible();
      assert.ok((await items()).includes('reply') && !(await items()).includes('forward'));
      await page.keyboard.press('Escape');
      await page.select('#menu-pref-reply', 'show');
      await page.select('#menu-pref-forward', 'show');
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
      const edit = menu + ' [data-message-menu-action="edit"]';
      await rightClick();
      await menuVisible();
      assert.equal(await page.$(edit), null, 'another person’s message cannot be edited');
      assert.equal(await page.$(menu + ' [data-message-menu-action="copy"]'), null, 'no right-click copy without Telegram protection data');
      await page.keyboard.press('Escape');
      const own = '.msg[data-id="406"] .body';
      const openOwnMenu = async () => {
        await page.$eval(own, el => el.scrollIntoView({block:'center'}));
        await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
        await page.click(own, {button:'right'});
        await page.waitForSelector(edit, {visible:true});
        await page.waitForFunction(() => document.activeElement.dataset.messageMenuAction === 'reply');
      };
      await openOwnMenu();
      assert.match(await page.$eval(edit, el => el.textContent), lang === 'ar' ? /تعديل/ : /^Edit$/);
      await page.$eval(edit, el => el.click());
      assert.equal(await page.evaluate(() => state.editing), null, 'script click does not open the editor');
      await page.focus(edit);
      await page.keyboard.press('Enter');
      assert.equal(await page.evaluate(() => state.editing), 406);
      assert.equal(await page.$eval('#composer', el => el.value), 'photos come down as thumbnails first, full size when you open one');
      assert.equal(await page.$eval('#composer', el => el === document.activeElement), true);
      assert.match(await page.$eval('#edit-text', el => el.textContent), lang === 'ar' ? /تعديل الرسالة/ : /^Editing message/);
      assert.equal(requests.length, initialPosts, 'preparing an edit neither submits nor sends anything');
      // Escape belongs to the open picker, not the editor underneath it.
      await page.keyboard.type('unfinished ');
      const beforePicker = await page.$eval('#composer', el => [el.value, el.selectionStart]);
      await page.focus('#btn-emoji');
      await page.keyboard.press('Space');
      await page.waitForSelector('#emoji-pop button[data-emoji]', {visible:true});
      await page.keyboard.press('Escape');
      assert.equal(await page.$eval('#emoji-pop', el => el.hidden), true);
      assert.deepEqual(await page.$eval('#composer', el => [el.value, el.selectionStart]), beforePicker,
        'closing the picker keeps the unfinished edit and caret');
      assert.equal(await page.evaluate(() => state.editing), 406, 'closing emoji keeps the edit open');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-emoji');
      assert.equal(await page.$eval('#btn-emoji', el => el.getAttribute('aria-expanded')), 'false');
      // The picker keeps what was inserted and opens on Recent while it has
      // history, so the Arabic pass would otherwise start on a single-tile tab
      // left by the English one. Clear that to give both passes the same grid,
      // and read the glyphs off the drawn grid instead of naming them here: the
      // Recent-first rule is the picker's own, asserted in test/ui/test.js.
      await page.evaluate(() => localStorage.removeItem(profileKey('emoji-recents')));
      await page.keyboard.press('Enter');
      const picker = await page.evaluate(() => ({
        active: document.activeElement?.dataset?.emoji || '',
        drawn: [...document.querySelectorAll('#emoji-pop button[data-emoji]')].slice(0, 2).map((el) => el.dataset.emoji),
      }));
      assert.equal(picker.active, picker.drawn[0], 'reopening the picker focuses the first tile of the drawn grid');
      await page.keyboard.press(lang === 'ar' ? 'ArrowLeft' : 'ArrowRight');
      const nextTile = await page.evaluate(() => document.activeElement?.dataset?.emoji || '');
      assert.equal(nextTile, picker.drawn[1], 'an arrow moves to the next tile in the drawn grid');
      await page.keyboard.press('Enter');
      const [text, pos] = beforePicker;
      assert.deepEqual(await page.$eval('#composer', el => [el.value, el.selectionStart, el === document.activeElement]),
        [text.slice(0, pos) + nextTile + text.slice(pos), pos + nextTile.length, true]);
      assert.equal(await page.evaluate(() => state.editing), 406);
      assert.equal(requests.length, initialPosts, 'moving and inserting emoji never sends or submits an edit');
      await page.click('#edit-cancel');

      await openOwnMenu();
      await page.evaluate(() => {
        // Change the selected record without painting the replacement yet.
        state.messages = state.messages.map(m => m.msg_id === 406 ? {...m, text: 'a newer message revision'} : m);
      });
      await page.click(edit);
      assert.equal(await page.evaluate(() => state.editing), null, 'an already-open menu cannot edit a changed revision');
      assert.equal(await page.$eval(menu, el => el.hidden), true);

      await openOwnMenu();
      await page.evaluate(() => { state.messages.find(m => m.msg_id === 406).text = 'mutated in place'; });
      await page.click(edit);
      assert.equal(await page.evaluate(() => state.editing), null, 'an in-place revision also retires the existing edit action');

      const scopeAtOpen = await page.evaluate(() => chatMenuScope());
      await openOwnMenu();
      await page.evaluate(() => { accountView.snapshot = {...accountView.snapshot, scope: 'b'.repeat(32)}; });
      await page.click(edit);
      assert.equal(await page.evaluate(() => state.editing), null, 'an identical visible row after account scope changed cannot edit');
      await page.evaluate(scope => { accountView.snapshot = {...accountView.snapshot, scope}; }, scopeAtOpen);

      await page.$eval(bubble, el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
        window.addEventListener('contextmenu', e => { window.nativeSelectedText = !e.defaultPrevented; }, {once:true});
      });
      await page.click(bubble, {button:'right'});
      // The shell turns the engine's menus off (AreDefaultContextMenusEnabled),
      // so a right-click has to be answered here or the selection gets no menu
      // at all in the app. The menu carries Copy for the selection itself.
      assert.equal(await page.evaluate(() => window.nativeSelectedText), false,
        'a right-click over selected text is answered by the app, not the engine');
      await page.waitForSelector('#surface-menu [data-surface-action="copy"]', {visible:true});
      await page.keyboard.press('Escape');
      await page.evaluate(() => getSelection().removeAllRanges());

      const nativeContext = async selector => {
        await page.$eval(selector, el => el.scrollIntoView({block:'center'}));
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await page.evaluate(() => window.addEventListener('contextmenu', e => {
          window.nativeMessageContext = e.isTrusted && !e.defaultPrevented;
        }, {once:true}));
        await page.click(selector, {button:'right'});
        assert.equal(await page.evaluate(() => window.nativeMessageContext), true, selector + ' keeps its native context menu');
        assert.equal(await page.$eval(menu, el => el.hidden), true);
      };
      // The composer is a text field, and the engine's menus are off, so it is
      // answered here: Paste, on the strength of what the page knows, and no
      // clipboard read until Paste is actually chosen.
      await page.click('#composer', {button:'right'});
      await page.waitForSelector('#surface-menu [data-surface-action="paste"]', {visible:true});
      assert.equal(await page.$eval(menu, el => el.hidden), true, 'the composer answers with its own menu, not the message menu');
      await page.keyboard.press('Escape');
      // The shell turns the engine's menus off, so a link in a message is
      // answered by the app's own menu: Open, Copy link, Open in browser.
      await page.$eval('.msg[data-id="408"] .body a', el => el.scrollIntoView({block:'center'}));
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await page.click('.msg[data-id="408"] .body a', {button:'right'});
      await page.waitForSelector('#surface-menu [data-surface-action="copy"]', {visible:true});
      assert.deepEqual(await page.$$eval('#surface-menu [data-surface-action]', els => els.map(el => el.dataset.surfaceAction)),
        ['open', 'copy', 'browser'], 'a link is answered by the app: Open, Copy link, Open in browser');
      await page.keyboard.press('Escape');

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
      // A redraw of the same message no longer closes the popup: the menu belongs
      // to the message, so it follows it to the redrawn row, keeps the keyboard
      // inside itself, and the button that now controls it says so.
      await page.evaluate(() => renderMessages());
      await page.waitForFunction(selector => {
        const menu = document.querySelector('#message-menu');
        const button = document.querySelector(selector);
        return !!menu && !menu.hidden && menu.contains(document.activeElement) &&
          !!button && button.getAttribute('aria-expanded') === 'true';
      }, {}, more);
      assert.equal(await page.$eval(more, el => el.getAttribute('aria-expanded')), 'true',
        'a same-message redraw keeps the popup open and the redrawn button reporting it');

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
    console.log('Message bubble menus: local own-text edit, keyboard and RTL, native actions, no automatic sends, and stale scope checks passed.');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
