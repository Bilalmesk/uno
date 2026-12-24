const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// Right-click and keyboard menus for the surfaces that sit outside the side
// bar and message bubbles: the chat header, an open photo/sticker, and the
// series episodes. Each menu must work from the pointer and the keyboard,
// stay inside the viewport in LTR and RTL, never run a synthetic click, and
// refuse actions whose chat, account, or data revision changed after opening.
const LABELS = {
  en: {
    chatActions: 'Chat actions', copyChat: 'Copy chat name', profile: 'View chat profile',
    search: 'Search in this chat', series: 'Series in this channel', reload: 'Reload history',
    viewerActions: 'Viewer actions', photo: 'Photo', saveImage: 'Save image', closePhoto: 'Close the photo',
    photoSaved: 'Photo saved.', copied: 'Copied',
    episodeActions: 'Episode actions', downloadEpisode: 'Download episode', copyEpisode: 'Copy episode name',
  },
  ar: {
    chatActions: 'إجراءات المحادثة', copyChat: 'نسخ اسم المحادثة', profile: 'عرض ملف المحادثة',
    search: 'بحث في هذه المحادثة', series: 'المسلسلات في هذه القناة', reload: 'إعادة تحميل السجل',
    viewerActions: 'إجراءات العارض', photo: 'صورة', saveImage: 'حفظ الصورة', closePhoto: 'إغلاق الصورة',
    photoSaved: 'تم حفظ الصورة.', copied: 'تم النسخ',
    episodeActions: 'إجراءات الحلقة', downloadEpisode: 'تنزيل الحلقة', copyEpisode: 'نسخ اسم الحلقة',
  },
};
const HEADER_MENU = '#chat-header-menu';
const VIEWER_MENU = '#viewer-menu';
const SURFACE_MENU = '#surface-menu';
const VAULT_MENU = '#vault-menu';
const headerItem = action => `${HEADER_MENU} [data-chat-header-action="${action}"]`;
const viewerItem = action => `${VIEWER_MENU} [data-viewer-action="${action}"]`;
const vaultItem = action => `${VAULT_MENU} [data-vault-action="${action}"]`;
const EPISODE = '.vault-series[data-key="the-sniffer"] .vault-ep[data-msg="501"][data-quality="1080p"]';
const EPISODE_NAME = 'The Sniffer S01E01 · 1080p';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitUntil(check, message, timeout = 5000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await check()) return;
    await sleep(50);
  }
  throw new Error('timed out: ' + message);
}

(async () => {
  const root = (process.argv[2] || 'http://127.0.0.1:8907/').split('#')[0];
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'],
  });
  try {
    for (const [lang, width, height] of [['en', 1100, 760], ['ar', 380, 560]]) {
      const context = await browser.createBrowserContext();
      try {
        await testLanguage(context, root, lang, width, height);
      } finally {
        await context.close();
      }
    }
    console.log('Chat header, photo/sticker viewer, and series episode context menus passed in English and Arabic/RTL.');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });

async function testLanguage(context, root, lang, width, height) {
  const L = LABELS[lang];
  const errors = [];
  const requests = { messages: 0, peerProfile: 0, downloads: [] };
  await context.overridePermissions(new URL(root).origin, ['clipboard-read', 'clipboard-sanitized-write']);
  const page = await context.newPage();
  await page.setViewport({ width, height });
  page.on('pageerror', error => errors.push(error.message));
  await page.evaluateOnNewDocument(language => localStorage.setItem('uno-lang', language), lang);
  await page.setRequestInterception(true);
  page.on('request', req => {
    const url = new URL(req.url());
    if (url.pathname === '/api/messages') requests.messages++;
    if (url.pathname === '/api/vault/download') requests.downloads.push(JSON.parse(req.postData() || '{}'));
    if (url.pathname === '/api/peer-profile') {
      requests.peerProfile++;
      return req.respond({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ peer: url.searchParams.get('peer'), kind: 'user', live: true }),
      });
    }
    return req.continue();
  });
  await page.goto(root + '#peer=user:1', { waitUntil: 'networkidle2' });
  await page.waitForSelector('#chat-pane', { visible: true });
  // Photo thumbnails load lazily when they enter the viewport, so bring the
  // fixture photo into view before waiting for its image.
  const showPhoto = async () => {
    await page.waitForSelector('.msg[data-id="411"]');
    await page.$eval('.msg[data-id="411"]', el => el.scrollIntoView({ block: 'center' }));
    await page.waitForSelector('.msg[data-id="411"] .shot img:not([hidden])', { visible: true });
  };
  await showPhoto();
  const visible = selector => page.waitForSelector(`${selector}:not([hidden])`, { visible: true });
  const hidden = selector => page.waitForSelector(selector, { hidden: true });
  const activeAction = attribute => page.evaluate(name => document.activeElement?.dataset?.[name] || '', attribute);
  const contextKey = async () => {
    await page.keyboard.down('Shift');
    await page.keyboard.press('F10');
    await page.keyboard.up('Shift');
  };
  const insideViewport = selector => page.$eval(selector, el => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.left >= 0 && r.top >= 0 &&
      r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5;
  });
  const writeClipboard = text => page.evaluate(value => navigator.clipboard.writeText(value), text);
  const readClipboard = () => page.evaluate(() => navigator.clipboard.readText());
  const toastShown = expected => page.waitForFunction(value =>
    [...document.querySelectorAll('#toasts .toast')].some(el => el.textContent.trim() === value), {}, expected);

  // ---------- chat header ----------
  assert.equal(await page.$eval('#chat-title', el => el.textContent.trim()), 'Bilal Meskine');
  const more = '#btn-chat-actions';
  assert.equal(await page.$eval(more, el => el.getAttribute('aria-label')), L.chatActions);
  const voiceMenu = '#messages .msg:has(.play.voice) .msg-more';
  for (const w of [320, 390, 540, 901, width]) {
    await page.setViewport({ width: w, height });
    // Message actions appear on focus. Exercise that path and allow the
    // opacity transition to finish before testing the button's hit area.
    await page.focus(voiceMenu);
    const focused = await page.$eval(voiceMenu, el => {
      el.scrollIntoView({ block: 'center' });
      return document.activeElement === el;
    });
    assert.ok(focused, lang + ' at ' + w + 'px must reveal the voice message menu on focus');
    await page.waitForFunction(selector => {
      const button = document.querySelector(selector);
      return button === document.activeElement && getComputedStyle(button).opacity === '1';
    }, { timeout: 2500 }, voiceMenu);
    const clipped = await page.evaluate(menu => {
      const errors = [];
      const history = document.querySelector('#messages');
      const bounds = history.getBoundingClientRect();
      for (const selector of ['.play.voice', '.quote', '.msg-more']) {
        const controls = history.querySelectorAll(selector);
        if (!controls.length) errors.push('missing ' + selector);
        for (const control of controls) {
          const b = control.getBoundingClientRect();
          const style = getComputedStyle(control);
          if (!b.width || !b.height || style.visibility !== 'visible' || (selector !== '.msg-more' && style.opacity === '0')) {
            errors.push('hidden ' + selector);
          } else if (b.left < bounds.left || b.right > bounds.right) {
            errors.push('clipped ' + selector);
          }
        }
      }
      const button = document.querySelector(menu);
      const rect = button.getBoundingClientRect();
      const center = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      if (center?.closest('button') !== button) errors.push('blocked message menu');
      const quoted = history.querySelectorAll('.msg > .bubble:has(> .quote)');
      if (!quoted.length) errors.push('missing quoted bubble');
      for (const bubble of quoted) {
        const box = bubble.getBoundingClientRect();
        if (box.left < bounds.left - 1 || box.right > bounds.right + 1) {
          errors.push('quoted bubble outside history');
        }
      }
      if (history.scrollWidth > history.clientWidth) errors.push('horizontal scroll');
      for (const button of document.querySelectorAll('.chat-head button')) {
        // The back control only exists below the breakpoint; a control that is
        // not rendered has no box to check.
        if (!button.getClientRects().length) continue;
        const b = button.getBoundingClientRect();
        if (b.width < 28 || document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.closest('button') !== button) errors.push(button.id);
      }
      return errors;
    }, voiceMenu);
    assert.deepEqual(clipped, [], lang + ' at ' + w + 'px');
  }
  // Place a real text bubble at the top of the scrollport, not merely the
  // first DOM child. Its old -24px pill would be clipped by the history.
  // Temporary fixture padding permits the same geometry at both screen
  // sizes regardless of how many messages the stub supplied.
  const clipping = await page.evaluate(() => {
    const history = document.querySelector('#messages');
    const row = [...history.querySelectorAll('.msg:has(.msg-actions)')].find(el => {
      const b = el.querySelector('.bubble').getBoundingClientRect();
      return b.width > 0 && b.height > 20 && b.height < 140;
    });
    if (!row) throw new Error('fixture has no short text bubble');
    const saved = { scroll: history.scrollTop, start: history.style.paddingBlockStart,
      end: history.style.paddingBlockEnd, tab: row.getAttribute('tabindex'), id: row.dataset.id };
    history.style.paddingBlockStart = '180px';
    history.style.paddingBlockEnd = '700px';
    row.tabIndex = -1;
    const b = row.querySelector('.bubble').getBoundingClientRect();
    history.scrollTop += b.top - history.getBoundingClientRect().top - 5;
    row.focus({ preventScroll: true });
    return saved;
  });
  const textRow = `#messages .msg[data-id="${clipping.id}"]`;
  const textPill = textRow + ' .msg-actions';
  const textMenu = textPill + ' [data-act="menu"]';
  const checkPill = async (edge, focused) => {
    await page.waitForFunction((selector, atEdge) => {
      const pill = document.querySelector(selector);
      if (!pill) return false;
      const history = document.querySelector('#messages');
      const h = history.getBoundingClientRect(), b = pill.getBoundingClientRect();
      const left = h.left + history.clientLeft, top = h.top + history.clientTop;
      const bubble = pill.parentElement.getBoundingClientRect();
      const shifted = !!pill.style.getPropertyValue('--action-top');
      return b.width > 0 && b.height > 0 && b.top >= top - 0.5 &&
        b.bottom <= top + history.clientHeight + 0.5 &&
        b.left >= left - 0.5 && b.right <= left + history.clientWidth + 0.5 &&
        (atEdge ? shifted && bubble.top <= top + 9 && b.top > bubble.top :
          !shifted && Math.abs(b.top - bubble.top + 24) < 3);
    }, { timeout: 5000 }, textPill, edge).catch(async error => {
      const geometry = await page.$eval(textPill, pill => {
        const box = document.querySelector('#messages');
        const viewport = box.getBoundingClientRect();
        const b = pill.getBoundingClientRect();
        const bubble = pill.parentElement.getBoundingClientRect();
        return {
          viewport: [viewport.top, viewport.bottom], pill: [b.top, b.bottom],
          bubble: [bubble.top, bubble.bottom], shifted: !!pill.style.getPropertyValue('--action-top'),
        };
      });
      throw new Error('PILL_EDGE_CONTROL_TIMEOUT ' + lang + ' atEdge=' + edge + ' ' + JSON.stringify(geometry));
    });
    const hit = await page.$eval(textMenu, (button, wantFocus) => {
      const b = button.getBoundingClientRect();
      return document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.closest('button') === button &&
        (!wantFocus || document.activeElement === button);
    }, focused);
    assert.ok(hit, lang + ': clipped-edge message action must be hit-testable and keep focus');
  };
  await checkPill(true, false);
  await page.$eval(textMenu, button => button.focus({ preventScroll: true }));
  await checkPill(true, true);
  // Scrolling the focused row away from the edge restores the normal overlap.
  await page.$eval(textRow, row => {
    const history = document.querySelector('#messages');
    history.scrollTop += row.querySelector('.bubble').getBoundingClientRect().top -
      history.getBoundingClientRect().top - Math.min(90, history.clientHeight / 3);
  });
  await checkPill(false, true);
  // Pointer path independently reacquires the same clipped row.
  await page.focus(more);
  const point = await page.$eval(textRow, row => {
    const history = document.querySelector('#messages');
    history.scrollTop += row.querySelector('.bubble').getBoundingClientRect().top - history.getBoundingClientRect().top - 5;
    const b = row.querySelector('.bubble').getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + Math.min(10, b.height / 2) };
  });
  await page.mouse.move(point.x, point.y);
  await checkPill(true, false);
  // A tall bubble crosses both viewport edges: its pill cannot flip below.
  // Also move the real bubble toward the logical end to exercise the inline
  // clamp. The temporary geometry is fixture-only; no app state or actions change.
  await page.mouse.move(5, 5);
  const tallStyle = await page.$eval(textRow, row => {
    const history = document.querySelector('#messages');
    const bubble = row.querySelector('.bubble');
    const pill = row.querySelector('.msg-actions');
    const original = bubble.getAttribute('style');
    bubble.style.minHeight = (history.clientHeight + 120) + 'px';
    const bounds = history.getBoundingClientRect();
    history.scrollTop += bubble.getBoundingClientRect().top - bounds.top + 30;
    const b = bubble.getBoundingClientRect();
    const p = pill.getBoundingClientRect();
    const style = getComputedStyle(pill);
    const rtl = style.direction === 'rtl';
    const end = parseFloat(style.getPropertyValue('--action-end'));
    const x = b.left + bubble.clientLeft;
    const normalLeft = rtl ? x + end : x + bubble.clientWidth - end - p.width;
    const left = Math.max(0, bounds.left + history.clientLeft) + 3;
    const right = Math.min(innerWidth, bounds.left + history.clientLeft + history.clientWidth) - 3;
    const targetLeft = rtl ? left - 25 : right - p.width + 25;
    bubble.style.transform = 'translateX(' + (targetLeft - normalLeft) + 'px)';
    row.focus({ preventScroll: true });
    return original;
  });
  await page.$eval(textMenu, button => button.focus({ preventScroll: true }));
  await page.waitForFunction(selector => {
    const pill = document.querySelector(selector);
    if (!pill) return false;
    const history = document.querySelector('#messages');
    const h = history.getBoundingClientRect(), b = pill.getBoundingClientRect();
    const bubble = pill.parentElement.getBoundingClientRect();
    const top = Math.max(0, h.top + history.clientTop) + 3;
    const bottom = Math.min(innerHeight, h.top + history.clientTop + history.clientHeight) - 3;
    const left = Math.max(0, h.left + history.clientLeft) + 3;
    const right = Math.min(innerWidth, h.left + history.clientLeft + history.clientWidth) - 3;
    const rtl = getComputedStyle(pill).direction === 'rtl';
    const menu = pill.querySelector('[data-act="menu"]');
    const rect = menu.getBoundingClientRect();
    return bubble.top < top && bubble.bottom > bottom &&
      !!pill.style.getPropertyValue('--action-top') &&
      !!pill.style.getPropertyValue('--action-inline-end') &&
      Math.abs(b.top - top) < 1 &&
      (rtl ? Math.abs(b.left - left) < 1 : Math.abs(b.right - right) < 1) &&
      document.activeElement === menu &&
      document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)?.closest('button') === menu;
  }, { timeout: 5000 }, textPill).catch(async () => {
    const geometry = await page.$eval(textPill, pill => ({
      direction: getComputedStyle(pill).direction,
      pill: pill.getBoundingClientRect().toJSON(), bubble: pill.parentElement.getBoundingClientRect().toJSON(),
      history: document.querySelector('#messages').getBoundingClientRect().toJSON(),
      offset: pill.style.cssText,
    }));
    throw new Error('PILL_TALL_INLINE_TIMEOUT ' + lang + ' ' + JSON.stringify(geometry));
  });
  await page.focus(more);
  await page.$eval(textRow, (row, original) => {
    const bubble = row.querySelector('.bubble');
    if (original === null) bubble.removeAttribute('style'); else bubble.setAttribute('style', original);
  }, tallStyle);
  console.log(lang + ' tall text action pill clamps top and logical inline edge with keyboard focus');
  await page.evaluate(saved => {
    const history = document.querySelector('#messages');
    const row = history.querySelector(`.msg[data-id="${saved.id}"]`);
    if (row) {
      if (saved.tab === null) row.removeAttribute('tabindex'); else row.setAttribute('tabindex', saved.tab);
    }
    history.style.paddingBlockStart = saved.start;
    history.style.paddingBlockEnd = saved.end;
    history.scrollTop = saved.scroll;
  }, clipping);
  console.log(lang + ' text action pill fits clipped scrollport for pointer, focus and scroll');

  await page.click(more);
  await visible(HEADER_MENU);
  assert.equal(await insideViewport(HEADER_MENU), true);
  assert.equal(await page.$eval(more, el => el.getAttribute('aria-expanded')), 'true');
  assert.equal(await page.$eval(headerItem('profile'), el => el.textContent.trim()), L.profile);
  await page.click(more);
  await hidden(HEADER_MENU);
  assert.equal(await page.$eval(more, el => el.getAttribute('aria-expanded')), 'false');
  await page.focus(more);
  await page.keyboard.press('Enter');
  await visible(HEADER_MENU);
  await page.keyboard.press('Escape');
  await hidden(HEADER_MENU);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-chat-actions');
  await writeClipboard('clipboard before');
  await page.click('#btn-peer-profile', { button: 'right' });
  await visible(HEADER_MENU);
  assert.equal(await page.$eval(HEADER_MENU, el => el.getAttribute('role')), 'menu');
  assert.equal(await page.$eval('#chat-header-menu-title', el => el.textContent), 'Bilal Meskine');
  assert.equal(await page.$eval(HEADER_MENU, el => el.getAttribute('aria-label')), `${L.chatActions}: Bilal Meskine`);
  assert.deepEqual(await page.$$eval(`${HEADER_MENU} [role="menuitem"]`, els => els.map(el => el.textContent.trim())),
    [L.copyChat, L.profile, L.search, lang === 'ar' ? 'الرسائل المجدولة' : 'Scheduled messages', L.series,
      lang === 'ar' ? 'أرشفة المحادثة' : 'Archive chat', L.reload]);
  assert.equal(await activeAction('chatHeaderAction'), 'copy_name');
  assert.equal(await insideViewport(HEADER_MENU), true);

  // A DOM click cannot activate an item, and the menu stays open for a real one.
  await page.$eval(headerItem('copy_name'), el => el.click());
  await sleep(80);
  assert.equal(await page.$eval(HEADER_MENU, el => el.hidden), false, 'synthetic activation leaves the header menu open');
  assert.equal(await readClipboard(), 'clipboard before', 'synthetic activation does not copy');

  await page.keyboard.press('ArrowDown');
  assert.equal(await activeAction('chatHeaderAction'), 'profile');
  await page.keyboard.press('ArrowUp');
  assert.equal(await activeAction('chatHeaderAction'), 'copy_name');
  await page.keyboard.press('End');
  assert.equal(await activeAction('chatHeaderAction'), 'reload');
  await page.keyboard.press('Home');
  assert.equal(await activeAction('chatHeaderAction'), 'copy_name');
  await page.keyboard.press('Escape');
  await hidden(HEADER_MENU);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-peer-profile',
    'Escape returns focus to the button under the header menu');

  // A short window clips the action list. Move focus with actual keys and
  // require the popup (not the document or chat history) to follow it.
  const compact = { width: lang === 'ar' ? 380 : 600, height: 480 };
  // Resize closes this menu. Wait for that event as well as the dimensions
  // before reopening; innerWidth can change before its resize handler runs.
  await page.evaluate(() => {
    window.__compactPopupResizeSeen = false;
    window.addEventListener('resize', () => { window.__compactPopupResizeSeen = true; }, { once: true });
  });
  await page.setViewport(compact);
  await page.waitForFunction(({ width, height }) =>
    window.__compactPopupResizeSeen && innerWidth === width && innerHeight === height, {}, compact);
  // Constrain the real list so overflow is deterministic across fonts and DPI.
  await page.$eval(HEADER_MENU, menu => { menu.style.maxBlockSize = '110px'; });
  const historyPosition = () => page.evaluate(() =>
    [window.scrollX, window.scrollY, document.querySelector('#messages').scrollTop]);
  const focusedIsVisible = () => page.$eval(HEADER_MENU, menu => {
    const row = document.activeElement;
    if (!menu.contains(row)) return false;
    const { top, bottom } = row.getBoundingClientRect();
    const visibleTop = menu.getBoundingClientRect().top + menu.clientTop;
    return top >= visibleTop - 0.5 && bottom <= visibleTop + menu.clientHeight + 0.5;
  });
  await page.focus('#btn-peer-profile');
  await contextKey();
  await visible(HEADER_MENU);
  await page.waitForFunction(selector => {
    const menu = document.querySelector(selector);
    return menu.scrollHeight > menu.clientHeight;
  }, { timeout: 6000 }, HEADER_MENU);
  const beforeCompactKeys = await historyPosition();
  await page.keyboard.press('End');
  assert.equal(await activeAction('chatHeaderAction'), 'reload');
  assert.ok(await focusedIsVisible(), `${lang}: End should reveal the focused action`);
  assert.ok(await page.$eval(HEADER_MENU, menu => menu.scrollTop > 0), `${lang}: only the popup scrolls`);
  await page.keyboard.press('Home');
  assert.equal(await activeAction('chatHeaderAction'), 'copy_name');
  assert.ok(await focusedIsVisible(), `${lang}: Home should reveal the focused action`);
  await page.keyboard.press('ArrowUp');
  assert.equal(await activeAction('chatHeaderAction'), 'reload', 'ArrowUp wraps to the last action');
  assert.ok(await focusedIsVisible(), `${lang}: wrapping should reveal the focused action`);
  assert.deepEqual(await historyPosition(), beforeCompactKeys);
  await page.keyboard.press('Escape');
  await hidden(HEADER_MENU);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-peer-profile');
  await contextKey();
  await visible(HEADER_MENU);
  assert.equal(await page.$eval(HEADER_MENU, menu => menu.scrollTop), 0, 'reopened menu starts at the top');
  assert.ok(await focusedIsVisible(), `${lang}: reopened menu shows its first action`);
  await page.keyboard.press('Escape');
  await hidden(HEADER_MENU);
  await page.$eval(HEADER_MENU, menu => menu.style.removeProperty('max-block-size'));
  await page.setViewport({ width, height });

  // Right-click another header button and restore focus to that button.
  await page.click('#btn-chat-search', { button: 'right' });
  await visible(HEADER_MENU);
  assert.equal(await activeAction('chatHeaderAction'), 'copy_name');
  await page.keyboard.press('Escape');
  await hidden(HEADER_MENU);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-chat-search');

  // Keyboard open restores the focused button too.
  await page.focus('#btn-vault');
  await contextKey();
  await visible(HEADER_MENU);
  assert.equal(await activeAction('chatHeaderAction'), 'copy_name');
  await page.keyboard.press('Escape');
  await hidden(HEADER_MENU);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-vault');

  // Outside pointerdown dismisses without restoring focus over the new target.
  await page.click('#btn-peer-profile', { button: 'right' });
  await visible(HEADER_MENU);
  await page.click('#composer');
  await hidden(HEADER_MENU);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'composer');

  // A menu opened at the far edge stays inside the viewport.
  const head = await page.$eval('.chat-head', el => {
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, right: r.right };
  });
  await page.mouse.click(Math.round(head.right - 4), Math.round((head.top + head.bottom) / 2), { button: 'right' });
  await visible(HEADER_MENU);
  assert.equal(await insideViewport(HEADER_MENU), true, 'header menu clamps inside the viewport at the edge');
  await page.click('#composer');
  await hidden(HEADER_MENU);

  // A chat load that lands under the open header menu takes the menu with it:
  // every item is gated on the chat and its load, so leaving it open would
  // show items that silently do nothing when activated.
  await page.click('#btn-peer-profile', { button: 'right' });
  await visible(HEADER_MENU);
  await page.evaluate(() => openPeer('user:1'));
  await hidden(HEADER_MENU);

  // A ready status for a different account takes the menu with it: the target
  // names the account, so every item would silently do nothing.
  await page.click('#btn-peer-profile', { button: 'right' });
  await visible(HEADER_MENU);
  await page.evaluate(() => handleEvent('state', { ...state.status, self: { ...state.status.self, id: 88771 } }));
  await hidden(HEADER_MENU);

  // A right-click in the composer is the field's own menu now: the engine's is
  // off, and a text field that answers nothing is worse than a browser menu.
  await page.evaluate(() => { document.querySelector('#composer').value = ''; });
  await page.click('#composer', { button: 'right' });
  await visible(SURFACE_MENU);
  const emptyField = await page.$$eval(`${SURFACE_MENU} [data-surface-action]`, els => els.map(el => el.dataset.surfaceAction));
  assert.ok(!emptyField.includes('select-all'), `an empty field offers no Select all: ${emptyField.join(',')}`);
  assert.ok(!emptyField.includes('cut') && !emptyField.includes('copy'),
    `a field with no selection offers no Cut or Copy: ${emptyField.join(',')}`);
  await page.keyboard.press('Escape');
  await hidden(SURFACE_MENU);
  await page.evaluate(() => {
    const field = document.querySelector('#composer');
    field.value = 'typed words';
    field.focus();
    field.setSelectionRange(0, 5);
  });
  await page.click('#composer', { button: 'right' });
  await visible(SURFACE_MENU);
  const filledField = await page.$$eval(`${SURFACE_MENU} [data-surface-action]`, els => els.map(el => el.dataset.surfaceAction));
  assert.ok(filledField.includes('select-all'), `a field with words offers Select all: ${filledField.join(',')}`);
  // Every item is on screen and none of them is under the composer: a menu
  // that loses its last item to the bar beside it is the same defect as one
  // that shows the browser's.
  const covering = await page.evaluate((selector) => {
    const menu = document.querySelector(selector);
    const items = [...menu.querySelectorAll('[data-surface-action]')];
    const last = items[items.length - 1];
    const r = last.getBoundingClientRect();
    const hit = document.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2));
    return { last: last.dataset.surfaceAction, inside: menu.contains(hit), bottom: Math.round(r.bottom), innerHeight };
  }, SURFACE_MENU);
  assert.equal(covering.inside, true, `the last item is not covered by the composer: ${JSON.stringify(covering)}`);
  assert.ok(covering.bottom <= covering.innerHeight - 4, `the menu is inside the window: ${JSON.stringify(covering)}`);
  await page.keyboard.press('Escape');
  await hidden(SURFACE_MENU);
  await page.evaluate(() => { document.querySelector('#composer').value = ''; });
  assert.equal(await page.$eval(HEADER_MENU, el => el.hidden), true);

  // Changing the account scope after opening refuses the action.
  const originalSnapshot = await page.evaluate(() => accountView.snapshot);
  const profileCalls = requests.peerProfile;
  await page.click('#btn-peer-profile', { button: 'right' });
  await visible(HEADER_MENU);
  await page.evaluate(() => { accountView.snapshot = { scope: 'b'.repeat(32) }; });
  await page.click(headerItem('profile'));
  await hidden(HEADER_MENU);
  assert.equal(await page.$eval('#peer-profile', el => el.open), false, 'stale scope cannot open the profile dialog');
  assert.equal(requests.peerProfile, profileCalls);
  await page.evaluate(value => { accountView.snapshot = value; }, originalSnapshot);

  // Copy chat name.
  await page.click('#btn-peer-profile', { button: 'right' });
  await visible(HEADER_MENU);
  await page.click(headerItem('copy_name'));
  await hidden(HEADER_MENU);
  await page.waitForFunction(() => navigator.clipboard.readText().then(value => value === 'Bilal Meskine'));
  await toastShown(L.copied);

  // View chat profile.
  await page.click('#btn-peer-profile', { button: 'right' });
  await visible(HEADER_MENU);
  await page.click(headerItem('profile'));
  await page.waitForSelector('#peer-profile[open]');
  assert.equal(await page.$eval(HEADER_MENU, el => el.hidden), true);
  await page.click('#peer-profile-close');
  await page.waitForFunction(() => !document.querySelector('#peer-profile').open);

  // Search in this chat.
  await page.click('#btn-chat-search', { button: 'right' });
  await visible(HEADER_MENU);
  await page.click(headerItem('search'));
  await page.waitForSelector('#overlay:not([hidden])');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'palette-input');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#overlay', { hidden: true });

  // Reload history.
  const beforeReload = requests.messages;
  await page.click('#btn-peer-profile', { button: 'right' });
  await visible(HEADER_MENU);
  await page.click(headerItem('reload'));
  await hidden(HEADER_MENU);
  await waitUntil(() => requests.messages > beforeReload, 'reload requests the history again');
  await sleep(200);
  await showPhoto();

  // ---------- photo viewer ----------
  await page.click('.msg[data-id="411"] .shot img');
  await page.waitForFunction(() =>
    document.querySelector('#viewer').open && document.querySelector('#viewer').dataset.state === 'ready');
  await page.evaluate(() => {
    window.__viewerDownloads = { blobs: [], clicks: [] };
    URL.createObjectURL = blob => {
      window.__viewerDownloads.blobs.push({ type: blob.type, size: blob.size });
      return 'blob:fixture';
    };
    URL.revokeObjectURL = () => {};
    HTMLAnchorElement.prototype.click = function () {
      window.__viewerDownloads.clicks.push({
        download: this.download, href: this.getAttribute('href'), hidden: this.hidden, connected: this.isConnected,
      });
    };
  });
  await page.click('#viewer-img', { button: 'right' });
  await visible(VIEWER_MENU);
  assert.equal(await page.$eval(VIEWER_MENU, el => el.getAttribute('role')), 'menu');
  assert.equal(await page.$eval(VIEWER_MENU, el => el.getAttribute('aria-label')), `${L.viewerActions}: ${L.photo}`);
  assert.deepEqual(await page.$$eval(`${VIEWER_MENU} [role="menuitem"]`, els => els.map(el => el.textContent.trim())),
    [L.saveImage, L.closePhoto]);
  assert.equal(await activeAction('viewerAction'), 'save');
  assert.equal(await insideViewport(VIEWER_MENU), true);
  assert.equal(await page.$eval(VIEWER_MENU, el => el.parentElement.id), 'viewer', 'viewer menu lives inside its dialog');

  await page.$eval(viewerItem('save'), el => el.click());
  await sleep(80);
  assert.equal(await page.$eval(VIEWER_MENU, el => el.hidden), false, 'synthetic activation leaves the viewer menu open');
  assert.deepEqual(await page.evaluate(() => window.__viewerDownloads), { blobs: [], clicks: [] },
    'synthetic activation writes no file');

  await page.keyboard.press('ArrowDown');
  assert.equal(await activeAction('viewerAction'), 'close');
  await page.keyboard.press('ArrowUp');
  assert.equal(await activeAction('viewerAction'), 'save');
  await page.keyboard.press('End');
  assert.equal(await activeAction('viewerAction'), 'close');
  await page.keyboard.press('Home');
  assert.equal(await activeAction('viewerAction'), 'save');
  await page.keyboard.press('Escape');
  await hidden(VIEWER_MENU);
  assert.equal(await page.$eval('#viewer', el => el.open), true, 'Escape closes only the menu, not the photo');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'viewer-close');

  // Shift+F10 on the viewer's focused close button opens the same menu.
  await contextKey();
  await visible(VIEWER_MENU);
  assert.equal(await activeAction('viewerAction'), 'save');
  await page.click(viewerItem('save'));
  await hidden(VIEWER_MENU);
  assert.equal(await page.$eval('#viewer', el => el.open), true, 'saving keeps the photo open');
  await toastShown(L.photoSaved);
  const downloads = await page.evaluate(() => window.__viewerDownloads);
  assert.equal(downloads.blobs.length, 1);
  assert.equal(downloads.blobs[0].type, 'image/png');
  assert.ok(downloads.blobs[0].size > 0, 'the saved photo has bytes');
  assert.equal(downloads.clicks.length, 1);
  assert.equal(downloads.clicks[0].download, 'uno-photo-411.png');
  assert.equal(downloads.clicks[0].href, 'blob:fixture');
  assert.equal(downloads.clicks[0].hidden, true);
  assert.equal(downloads.clicks[0].connected, true, 'the temporary download link is attached when clicked');

  // A changed account scope refuses both save and close.
  const viewerSnapshot = await page.evaluate(() => accountView.snapshot);
  await page.click('#viewer-img', { button: 'right' });
  await visible(VIEWER_MENU);
  await page.evaluate(() => { accountView.snapshot = { scope: 'b'.repeat(32) }; });
  await page.click(viewerItem('save'));
  await hidden(VIEWER_MENU);
  assert.equal(await page.$eval('#viewer', el => el.open), true);
  assert.equal(await page.evaluate(() => window.__viewerDownloads.blobs.length), 1, 'stale scope cannot save');
  await page.evaluate(value => { accountView.snapshot = value; }, viewerSnapshot);

  // Selected caption text is the app's menu now: the engine's own menu is off,
  // so a selection has to be answered here or a right-click on selected words
  // does nothing at all.
  await page.evaluate(() => {
    const name = document.querySelector('#viewer-name');
    name.textContent = 'Selected caption';
    const range = document.createRange();
    range.selectNodeContents(name);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  });
  await page.click('#viewer-name', { button: 'right' });
  await visible(SURFACE_MENU);
  assert.deepEqual(await page.$$eval(`${SURFACE_MENU} [data-surface-action]`, items => items.map(el => el.dataset.surfaceAction)),
    ['copy'], 'a selection offers Copy and nothing it cannot carry out');
  assert.equal(await page.$eval(VIEWER_MENU, el => el.hidden), true);
  await page.evaluate(() => getSelection().removeAllRanges());

  // Close the photo from the menu and return focus to its opener.
  await page.click('#viewer-img', { button: 'right' });
  await visible(VIEWER_MENU);
  await page.click(viewerItem('close'));
  await page.waitForFunction(() => !document.querySelector('#viewer').open);
  assert.equal(await page.$eval('#viewer', el => el.hidden), true);
  await page.waitForFunction(() => Boolean(document.activeElement?.closest('.msg[data-id="411"] [data-view-image]')));

  // The surfaces the specific menus deliberately pass over. The engine's own
  // menu is off, so a link and a photo have to be answered here or a
  // right-click on them does nothing at all.
  // A row the window actually holds: a message in state, not just an element
  // in the page. The photo menu is only offered for a message the app can
  // prove, so a bare element gets nothing.
  const PHOTO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  await page.evaluate((src) => {
    const row = document.createElement('div');
    row.className = 'msg';
    row.dataset.id = '7900';
    const bubble = document.createElement('div');
    bubble.className = 'bubble';
    const link = document.createElement('a');
    link.href = 'https://example.com/notes';
    link.textContent = 'a link';
    const image = document.createElement('img');
    image.setAttribute('data-media', '');
    // Its own line and its own size: in a narrow window an inline picture shares
    // a line with the link, and a click lands on the link instead.
    image.style.cssText = 'display:block;width:48px;height:48px';
    link.style.display = 'block';
    image.src = src;
    bubble.append(link, image);
    row.append(bubble);
    document.querySelector('#messages').append(row);
    window.__surfaceRow = row;
    state.messages.push({ msg_id: 7900, peer_key: state.active, media_kind: 'photo',
      media_json: '{"w":1,"h":1}', photo_revision: 'r1', text: '', date: Math.floor(Date.now() / 1000) });
  }, PHOTO);
  await page.click('#messages .msg[data-id="7900"] a', { button: 'right' });
  await visible(SURFACE_MENU);
  assert.deepEqual(await page.$$eval(`${SURFACE_MENU} [data-surface-action]`, els => els.map(el => el.dataset.surfaceAction)),
    ['open', 'copy', 'browser'], 'a link offers Open, Copy link and Open in browser');

  // Copy link has to put the URL on the clipboard: the field branch used to
  // swallow it and the write never ran.
  await page.evaluate(() => { window.__copied = []; Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: (text) => { window.__copied.push(text); return Promise.resolve(); },
      write: () => Promise.resolve(), readText: () => Promise.resolve('') },
  }); });
  await page.click(`${SURFACE_MENU} [data-surface-action="copy"]`);
  await waitUntil(async () => (await page.evaluate(() => window.__copied)).length > 0, 'Copy link writes the URL');
  assert.deepEqual(await page.evaluate(() => window.__copied), ['https://example.com/notes'],
    'Copy link puts the link on the clipboard');
  await hidden(SURFACE_MENU);

  await page.click('#messages .msg[data-id="7900"] img', { button: 'right' });
  await visible(SURFACE_MENU);
  assert.deepEqual(await page.$$eval(`${SURFACE_MENU} [data-surface-action]`, els => els.map(el => el.dataset.surfaceAction)),
    ['view'], 'a photo offers Open in viewer and nothing that copies or saves it');
  // The proof is the withholding, not a flag being read: an ordinary photo - no
  // one-time timer, not deleted, nothing special about it - is offered no Save
  // and no Copy image either, because the cache does not keep Telegram's
  // protection flag and so cannot tell a protected picture from this one.
  assert.equal(await page.$(`${SURFACE_MENU} [data-surface-action="save"]`), null,
    'an ordinary photo is offered no Save image');
  assert.equal(await page.$(`${SURFACE_MENU} [data-surface-action="copy-image"]`), null,
    'an ordinary photo is offered no Copy image');

  // Copy image works from the bytes the page already holds and asks the network
  // Nothing on this menu can copy or save, so there is no clipboard write and no
  // fetch to watch for: the only action is the viewer.
  await page.evaluate(() => {
    window.__fetches = 0;
    const realFetch = window.fetch;
    window.fetch = (...args) => { window.__fetches += 1; return realFetch(...args); };
    window.__copiedImages = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: () => Promise.resolve(), readText: () => Promise.resolve(''),
        write: (items) => { window.__copiedImages.push(items.length); return Promise.resolve(); } },
    });
  });
  // Opening the menu asks the network for nothing at all.
  assert.equal(await page.evaluate(() => window.__fetches), 0, 'opening a photo menu fetches nothing');
  await page.click(`${SURFACE_MENU} [data-surface-action="view"]`).catch(() => {});
  await sleep(300);
  assert.deepEqual(await page.evaluate(() => window.__copiedImages), [],
    'nothing on a photo menu puts a picture on the clipboard');
  await page.keyboard.press('Escape');
  await page.evaluate(() => { const v = document.querySelector('#viewer'); if (v && v.open) v.close(); });

  // A one-time or deleted photo is not offered a menu at all. Both flags are real
  // - the store keeps them - so this is the guard working on data that exists.
  for (const flag of ['ttl', 'deleted']) {
    await page.evaluate((name) => {
      const message = state.messages.find(m => m.msg_id === 7900);
      message[name] = true;
    }, flag);
    await page.click('#messages .msg[data-id="7900"] img', { button: 'right' });
    await sleep(200);
    assert.equal(await page.$eval(SURFACE_MENU, el => el.hidden), true,
      `a ${flag} photo is offered no menu at all`);
    await page.evaluate((name) => {
      const message = state.messages.find(m => m.msg_id === 7900);
      delete message[name];
    }, flag);
  }
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    window.__surfaceRow.remove();
    delete window.__surfaceRow;
    state.messages = state.messages.filter(m => m.msg_id !== 7900);
  });

  // The conversation background: Paste, and Select all when there is something
  // to select. Nothing else, because nothing else is real there.
  await page.evaluate(() => {
    const box = document.querySelector('#messages');
    const bounds = box.getBoundingClientRect();
    window.__panePoint = { x: Math.round(bounds.left + 20), y: Math.round(bounds.top + 8) };
  });
  const panePoint = await page.evaluate(() => window.__panePoint);
  await page.mouse.click(panePoint.x, panePoint.y, { button: 'right' });
  await visible(SURFACE_MENU);
  assert.deepEqual(await page.$$eval(`${SURFACE_MENU} [data-surface-action]`, els => els.map(el => el.dataset.surfaceAction)),
    ['paste', 'select-all'], 'the conversation background offers Paste and Select all, and nothing invented');
  await page.keyboard.press('Escape');
  await hidden(SURFACE_MENU);

  // Paste is bound to the chat the menu was opened in. Right-click in one chat,
  // move to another, and the clipboard text must not land in the second one:
  // that would be a message going to the wrong person.
  await page.evaluate(() => {
    window.__pasteText = 'text from the first chat';
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { readText: () => new Promise(resolve => setTimeout(() => resolve(window.__pasteText), 120)),
        writeText: () => Promise.resolve(), write: () => Promise.resolve() },
    });
  });
  const openChat = await page.evaluate(() => state.active);
  await page.mouse.click(panePoint.x, panePoint.y, { button: 'right' });
  await visible(SURFACE_MENU);
  // Move to a different chat while the clipboard is still resolving.
  await page.evaluate(() => {
    const other = state.dialogs.map(row => row.peer.key).find(key => key !== state.active);
    window.__otherChat = other;
    return openPeer(other);
  });
  await page.click(`${SURFACE_MENU} [data-surface-action="paste"]`);
  await sleep(400);
  assert.notEqual(await page.evaluate(() => state.active), openChat, 'the test actually changed chat');
  assert.equal(await page.$eval('#composer', el => el.value), '',
    'a paste started in one chat does not land in another');
  await page.evaluate((key) => openPeer(key), openChat);
  await sleep(200);
  // Put the real clipboard back: the tests below read and write it for real.
  await page.evaluate(() => { delete navigator.clipboard; });

  // One-time and deleted media keep their protection: no Save action.
  for (const [id, extra, label] of [[7777, { ttl: true }, 'one-time'], [7778, { deleted: true }, 'deleted']]) {
    await page.evaluate(({ id, extra }) => {
      const message = {
        peer_key: 'user:1', msg_id: id, sender_key: 'user:1', ts: Math.floor(Date.now() / 1000),
        text: 'Protected photo', media_kind: 'photo', media_json: '{"w":320,"h":200}',
        out: false, reply_to: 0, edit_ts: 0, ...extra,
      };
      state.messages.push(message);
      window.__protectedMessage = message;
      openViewer(message);
    }, { id, extra });
    await page.waitForFunction(() =>
      document.querySelector('#viewer').open && document.querySelector('#viewer').dataset.state === 'ready');
    await page.click('#viewer-img', { button: 'right' });
    await visible(VIEWER_MENU);
    assert.deepEqual(await page.$$eval(`${VIEWER_MENU} [role="menuitem"]`, els => els.map(el => el.dataset.viewerAction)),
      ['close'], `${label} media cannot be saved from the viewer`);
    await page.keyboard.press('Escape');
    await hidden(VIEWER_MENU);
    assert.equal(await page.$eval('#viewer', el => el.open), true);
    await page.click('#viewer-img', { button: 'right' });
    await visible(VIEWER_MENU);
    await page.click(viewerItem('close'));
    await page.waitForFunction(() => !document.querySelector('#viewer').open);
    await page.evaluate(() => {
      state.messages = state.messages.filter(message => message !== window.__protectedMessage);
      delete window.__protectedMessage;
    });
  }

  // ---------- series episodes ----------
  await page.click('#btn-peer-profile', { button: 'right' });
  await visible(HEADER_MENU);
  await page.click(headerItem('vault'));
  await hidden(HEADER_MENU);
  await page.waitForSelector('#vault:not([hidden])');
  await page.waitForSelector(EPISODE, { visible: true });

  await page.click(EPISODE, { button: 'right' });
  await visible(VAULT_MENU);
  assert.equal(await page.$eval(VAULT_MENU, el => el.getAttribute('role')), 'menu');
  assert.equal(await page.$eval('#vault-menu-title', el => el.textContent), EPISODE_NAME);
  assert.equal(await page.$eval(VAULT_MENU, el => el.getAttribute('aria-label')), `${L.episodeActions}: ${EPISODE_NAME}`);
  assert.deepEqual(await page.$$eval(`${VAULT_MENU} [role="menuitem"]`, els => els.map(el => el.textContent.trim())),
    [L.downloadEpisode, L.copyEpisode]);
  assert.equal(await activeAction('vaultAction'), 'download');
  assert.equal(await insideViewport(VAULT_MENU), true);
  assert.equal(await page.$eval(VAULT_MENU, el => el.parentElement.id), 'vault', 'viewer/vault menus stay inside their layer');

  await writeClipboard('clipboard before');
  await page.$eval(vaultItem('copy_name'), el => el.click());
  await sleep(80);
  assert.equal(await page.$eval(VAULT_MENU, el => el.hidden), false, 'synthetic activation leaves the episode menu open');
  assert.equal(await readClipboard(), 'clipboard before', 'synthetic activation does not copy an episode name');
  assert.equal(requests.downloads.length, 0);

  await page.keyboard.press('ArrowDown');
  assert.equal(await activeAction('vaultAction'), 'copy_name');
  await page.keyboard.press('ArrowUp');
  assert.equal(await activeAction('vaultAction'), 'download');
  await page.keyboard.press('End');
  assert.equal(await activeAction('vaultAction'), 'copy_name');
  await page.keyboard.press('Home');
  assert.equal(await activeAction('vaultAction'), 'download');
  await page.keyboard.press('Escape');
  await hidden(VAULT_MENU);
  assert.equal(await page.evaluate(() => document.activeElement.classList.contains('vault-ep') &&
    document.activeElement.dataset.msg === '501'), true, 'Escape returns focus to the episode button');

  await contextKey();
  await visible(VAULT_MENU);
  assert.equal(await activeAction('vaultAction'), 'download');
  await page.keyboard.press('Escape');
  await hidden(VAULT_MENU);

  // Copy the episode name without queueing a download.
  await page.click(EPISODE, { button: 'right' });
  await visible(VAULT_MENU);
  await page.click(vaultItem('copy_name'));
  await hidden(VAULT_MENU);
  await page.waitForFunction(name => navigator.clipboard.readText().then(value => value === name), {}, EPISODE_NAME);
  assert.equal(requests.downloads.length, 0, 'copying an episode name never queues a download');

  // Right-clicking a normal vault button keeps the browser menu.
  await page.evaluate(() => {
    window.addEventListener('contextmenu', event => {
      window.__vaultNative = event.isTrusted && !event.defaultPrevented;
    }, { once: true });
  });
  await page.click('.vault-tmdb-open', { button: 'right' });
  assert.equal(await page.evaluate(() => window.__vaultNative), true);
  assert.equal(await page.$eval(VAULT_MENU, el => el.hidden), true);

  // Download the episode from the menu.
  await page.click(EPISODE, { button: 'right' });
  await visible(VAULT_MENU);
  await page.click(vaultItem('download'));
  await hidden(VAULT_MENU);
  await waitUntil(() => requests.downloads.length === 1, 'menu download queues one episode');
  assert.deepEqual(requests.downloads[0], {
    peer: 'user:1', msg_id: 501, variant: '1080p', size: 700, file_id: 9001, name: 'The Sniffer S01E01',
  });
  await page.waitForFunction(selector => document.querySelector(selector)?.classList.contains('queued'), {}, EPISODE);
  assert.equal(await page.$eval(EPISODE, el => el.disabled), true);
  await page.waitForSelector('.download-row');

  // A refresh redraw closes the menu with the old episode button.
  const other = '.vault-series[data-key="the-sniffer"] .vault-ep[data-msg="501"][data-quality="720p"]';
  await page.click(other, { button: 'right' });
  await visible(VAULT_MENU);
  await page.evaluate(() => renderVault(vaultState.data));
  await hidden(VAULT_MENU);

  // A stale vault revision cannot run an action captured before the change.
  await writeClipboard('clipboard before');
  await page.click(other, { button: 'right' });
  await visible(VAULT_MENU);
  await page.evaluate(() => { vaultState.request++; });
  await page.click(vaultItem('download'));
  await hidden(VAULT_MENU);
  await sleep(120);
  assert.equal(requests.downloads.length, 1, 'stale vault revision cannot queue another download');
  await page.click(other, { button: 'right' });
  await visible(VAULT_MENU);
  await page.evaluate(() => { vaultState.request++; });
  await page.click(vaultItem('copy_name'));
  await hidden(VAULT_MENU);
  await sleep(80);
  assert.equal(await readClipboard(), 'clipboard before', 'stale vault revision cannot copy a stale episode name');

  await page.click('#vault-close');
  await page.waitForSelector('#vault', { hidden: true });
  assert.deepEqual(errors, [], `no page errors in ${lang}`);
}
