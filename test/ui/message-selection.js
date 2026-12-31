const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'],
  });
  try {
    for (const [width, lang] of [[1100, 'en'], [360, 'ar'], [320, 'en']]) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      await page.setViewport({ width, height: 700 });
      await page.evaluateOnNewDocument(l => localStorage.setItem('uno-lang', l), lang);
      const posts = [], errors = [];
      page.on('request', r => {
        if (r.method() === 'POST') posts.push([new URL(r.url()).pathname, r.postData()]);
      });
      page.on('pageerror', e => errors.push(String(e)));
      await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
      const history = '#messages', row = '.msg[data-id="405"]', check = row + ' .select-check';
      const body = row + ' .body', menu = '#message-menu', bar = '#sel-bar';
      const box = [history, '#composer', '#reply-bar', '#btn-emoji', '#btn-attach', '#btn-send', '#edit-bar'];
      await page.waitForSelector(body);
      await page.waitForFunction(() => state.status?.state === 'ready');
      const stateOf = () => page.evaluate(selectors => selectors.map(s => {
        const el = document.querySelector(s);
        const r = el.getBoundingClientRect();
        return { visible: !!el.getClientRects().length, h: Math.round(r.height) };
      }), box);
      const messageMenu = async () => {
        await page.$eval(body, el => el.scrollIntoView({ block: 'center' }));
        await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
        await page.click(body, { button: 'right' });
        await page.waitForSelector(menu + ' [data-message-menu-action="select"]', { visible: true });
      };
      await messageMenu();
      await page.click(menu + ' [data-message-menu-action="reply"]');
      await page.type('#composer', 'Unsent draft');
      const focusedID = () => page.evaluate(() => document.activeElement.id);
      await page.focus('#reply-cancel');
      await page.keyboard.press('Space');
      assert.equal(await page.$eval('#reply-bar', el => el.hidden), true);
      assert.equal(await page.$eval('#composer', el => el.value), 'Unsent draft');
      assert.equal(await focusedID(), 'composer', 'dismissing a reply returns keyboard focus to the unsent draft');
      assert.equal(await page.$eval('#reply-cancel', el => el.getAttribute('aria-label')),
        lang === 'ar' ? 'إلغاء الرد' : 'Cancel reply');
      await messageMenu();
      await page.click(menu + ' [data-message-menu-action="reply"]');
      const before = await stateOf();
      assert.equal(before[2].visible, true, 'reply strip is visible before selection');
      const initialRow = await page.$(row);
      assert.equal(await initialRow.evaluate(el => el.classList.contains('selectable')), false,
        'ordinary rows do not display the selection cursor before selection');
      await messageMenu();
      await page.click(menu + ' [data-message-menu-action="select"]');
      const after = await stateOf();
      assert.ok(after.slice(1).every(r => !r.visible), 'composer, controls, and reply/edit strips do not paint');
      assert.ok(after[0].h >= before[0].h - 8, `selection footprint stays compact at ${width}/${lang}: ${before[0].h} → ${after[0].h}`);
      assert.equal(await page.$eval(check, el => el === document.activeElement), true);
      assert.equal(await page.$eval(check, el => el.getAttribute('aria-checked')), 'true');
      assert.equal(await initialRow.evaluate(el => el.isConnected && el.classList.contains('selectable') &&
        getComputedStyle(el).cursor === 'pointer'), true, 'existing rows gain the selection cursor without redraw');
      assert.equal(await page.$$eval(history + ' .msg', rows => rows.every(el =>
        el.classList.contains('selectable') === Boolean(el.querySelector('.select-check')))), true,
        'only rows with an actual selection checkbox get the selection marker');
      await initialRow.dispose();
      assert.equal(await page.evaluate(() => attachmentTarget()), null, 'selection never advertises paste or file drop');
      await page.hover(body);
      assert.equal(await page.$eval(row + ' .msg-actions', el => getComputedStyle(el).display), 'none',
        'hover does not expose standard message actions while selecting');
      const mediaMenu = '.msg[data-id="411"] .msg-more';
      if (await page.$(mediaMenu)) {
        assert.equal(await page.$eval(mediaMenu, el => getComputedStyle(el).display), 'none',
          'media menu shortcuts are also hidden while selecting');
      }
      assert.match(await page.$eval('#sel-count', el => el.textContent),
        lang === 'ar' ? /المحدد: [1١]/ : /^1 selected$/);
      const fits = await page.$eval(bar, el => {
        const rect = el.getBoundingClientRect(), pane = el.parentElement.getBoundingClientRect();
        return { h: rect.height, fits: rect.left >= pane.left && rect.right <= pane.right && rect.bottom <= pane.bottom };
      });
      assert.ok(fits.fits && fits.h <= 62, `compact footer at ${width}/${lang}: ${JSON.stringify(fits)}`);
      const selected = () => page.evaluate(() => [...state.selection]);
      await page.keyboard.down('Shift');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      assert.equal((await selected()).length, 3, 'Shift extends over the rendered rows');
      await page.keyboard.press('ArrowUp');
      assert.equal((await selected()).length, 2, 'reversing the range removes its last row');
      await page.keyboard.press('ArrowUp');
      assert.deepEqual(await selected(), [405]);
      await page.click('.msg[data-id="407"] .select-check');
      assert.ok((await selected()).length >= 3, 'Shift click includes intermediate rows');
      await page.click(check);
      await page.keyboard.up('Shift');
      assert.deepEqual(await selected(), [405], 'returning to the anchor restores the original selection');
      await page.keyboard.press('Space');
      assert.equal(await page.$eval(check, el => el.getAttribute('aria-checked')), 'false');
      assert.equal(await page.$eval('[data-sel="forward"]', el => el.disabled), true);
      await page.keyboard.press('ArrowDown');
      const next = await page.evaluate(() => document.activeElement.closest('.msg').dataset.id);
      assert.notEqual(next, '405');
      await page.keyboard.press('Enter');
      assert.deepEqual(await page.evaluate(() => [...state.selection]), [Number(next)]);
      await page.$eval(body, el => el.scrollIntoView({ block: 'center' }));
      // In selection mode a click on the inert bubble should hit the owning
      // row. Use real pointer input instead of asking Puppeteer to click a
      // DOM node that intentionally cannot be the hit target.
      const hit = await page.waitForFunction((body, row) => {
        const text = document.querySelector(body);
        if (!text) return false;
        const { left, top, width, height } = text.getBoundingClientRect();
        if (!width || !height) return false;
        const point = { x: left + width / 2, y: top + height / 2 };
        const target = document.elementFromPoint(point.x, point.y);
        return target?.closest('.msg')?.matches(row) && !text.contains(target) ? point : false;
      }, { timeout: 5000 }, body, row);
      const { x, y } = await hit.jsonValue();
      await hit.dispose();
      await page.mouse.click(x, y);
      assert.deepEqual(await page.evaluate(() => [...state.selection]), [Number(next), 405]);
      await page.evaluate(() => renderMessages());
      assert.equal(await page.$eval(check, el => el.getAttribute('aria-checked')), 'true', 'selection survives a history redraw');
      assert.equal(await page.$eval(check, el => document.activeElement === el), true, 'keyboard focus survives the redraw');
      assert.equal(await page.$eval(row, el => el.classList.contains('selectable') &&
        getComputedStyle(el).cursor === 'pointer'), true, 'redrawn rows retain the same selection cursor');
      assert.equal(await page.$eval(row + ' .bubble', el => el.inert), true, 'full redraw keeps the normal bubble controls inert');
      const incremental = await page.evaluate(() => {
        const sample = state.messages.find(m => m.msg_id === 412);
        const msg = { ...sample, msg_id: 8999 };
        const selector = '.msg[data-id="8999"] .bubble';
        appendMessage(msg);
        const appended = document.querySelector(selector);
        replaceRow(msg);
        const replaced = document.querySelector(selector);
        const player = replaced.querySelector('.play');
        player.focus();
        return { appended: appended.inert, replaced: replaced !== appended && replaced.inert,
          blockedFocus: document.activeElement !== player };
      });
      assert.deepEqual(incremental, { appended: true, replaced: true, blockedFocus: true },
        'new and replaced video rows cannot steal focus with their normal controls');

      await page.click('#sel-delete summary');
      const choicesFit = await page.$eval('.sel-delete-choices', el => {
        const r = el.getBoundingClientRect(), p = document.querySelector('#chat-pane').getBoundingClientRect();
        return r.left >= p.left && r.right <= p.right && r.top >= p.top && r.bottom <= p.bottom;
      });
      assert.equal(choicesFit, true, 'the delete choices remain inside the chat pane');
      await page.click('[data-sel="delete-all"]');
      const question = await page.$eval('#action-confirm[open] #action-confirm-description', el => el.textContent);
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !confirmingAction);
      assert.match(question, lang === 'ar' ? /الجميع/ : /2 message\(s\) for everyone/);
      assert.equal(posts.some(([p]) => p === '/api/delete'), false, 'dismissed confirmation does not delete');
      await page.keyboard.press('Escape');
      assert.equal(await page.$eval('#sel-delete', el => el.open), false);
      assert.equal(await page.$eval(bar, el => el.hidden), false, 'first Escape dismisses the delete choices');
      await page.keyboard.press('Escape');
      assert.equal(await page.$eval(bar, el => el.hidden), true);
      assert.equal(await page.$eval('#composer', el => el.value), 'Unsent draft');
      assert.equal(await page.evaluate(() => state.replyTo), 405);
      assert.equal(await page.$eval('.msg[data-id="8999"] .bubble', el => el.inert), false, 'leaving selection restores video controls');
      assert.equal(await page.$$eval(history + ' .msg.selectable', rows => rows.length), 0,
        'leaving selection clears cursor markers even on rows drawn during selection');
      assert.equal((await stateOf())[2].visible, true, 'the reply strip returns on cancel');

      await page.evaluate(() => startEdit(416));
      await page.type('#composer', ' [unsaved edit]');
      const edit = await page.$eval('#composer', el => el.value);
      await messageMenu();
      await page.click(menu + ' [data-message-menu-action="select"]');
      assert.equal((await stateOf())[6].visible, false);
      await page.keyboard.press('Escape');
      assert.equal(await page.evaluate(() => state.editing), 416, 'Escape exits selection without cancelling an edit');
      assert.equal(await page.$eval('#composer', el => el.value), edit);
      assert.equal((await stateOf())[6].visible, true);

      await page.focus('#edit-cancel');
      await page.keyboard.press('Enter');
      assert.equal(await page.$eval('#edit-bar', el => el.hidden), true);
      assert.equal(await focusedID(), 'composer', 'dismissing an edit returns focus to the composer');
      assert.equal(await page.$eval('#edit-cancel', el => el.getAttribute('aria-label')),
        lang === 'ar' ? 'إلغاء التعديل' : 'Cancel edit');
      await page.evaluate(() => startEdit(416));
      await page.focus('#edit-cancel');
      await page.keyboard.press('Escape');
      assert.equal(await page.$eval('#edit-bar', el => el.hidden), true);
      assert.equal(await focusedID(), 'composer', 'Escape from the edit cancel button also returns focus');
      await page.evaluate(() => startEdit(416));

      await messageMenu();
      await page.click(menu + ' [data-message-menu-action="select"]');
      await page.evaluate(() => openPeer('user:2'));
      assert.equal(await page.$eval(bar, el => el.hidden), true, 'selection is never carried to another chat');
      assert.deepEqual(await page.evaluate(() => [...state.selection]), []);
      assert.deepEqual(posts.filter(([p]) => ['/api/delete', '/api/edit', '/api/forward', '/api/send', '/api/upload', '/api/react'].includes(p)), []);
      if (lang === 'en') {
        await page.evaluate(() => openPeer('user:1'));
        await page.waitForSelector(body);
        await messageMenu();
        await page.click(menu + ' [data-message-menu-action="select"]');
        await page.click('#sel-delete summary');
        await page.click('[data-sel="delete-me"]');
        await page.evaluate(() => { state.selection.delete(405); state.selection.add(406); });
        await page.click('#action-confirm-approve');
        await page.waitForFunction(() => !confirmingAction);
        assert.equal(posts.some(([p]) => p === '/api/delete'), false);
        await page.evaluate(() => { state.selection.delete(406); state.selection.add(405); });
        // Keep the same account, peer, ids and load while the view loses write access.
        await page.click('[data-sel="delete-me"]');
        await page.evaluate(() => { state.topicPeer = state.active; state.topic = 42; });
        await page.click('#action-confirm-approve');
        await page.waitForFunction(() => !confirmingAction);
        assert.equal(await page.evaluate(() => state.selection.has(405)), true);
        assert.equal(posts.some(([p]) => p === '/api/delete'), false, 'a read-only topic cannot be modified');
        await page.evaluate(() => { state.topic = 0; state.topicPeer = null; });
        await page.click('[data-sel="delete-me"]');
        await page.click('#action-confirm-approve');
        await page.waitForSelector(bar, { hidden: true });
        assert.deepEqual(posts.filter(([p]) => p === '/api/delete').map(([, body]) => JSON.parse(body)),
          [{ peer: 'user:1', ids: [405], revoke: false }], 'confirmed deletion requests only the captured peer and scope');
      }
      assert.deepEqual(errors, []);
      await context.close();
    }
    console.log('Message selection: fits narrow English and Arabic layouts; keyboard and pointer selection, focus, reply/edit drafts, confirmed scope, and chat reset passed.');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
