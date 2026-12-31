const puppeteer = require('puppeteer-core');

// A message Telegram marks as protected may be shown but must not be copied
// out, and the core - not the page - is what says which messages those are. So
// this checks the effect rather than the menu: the clipboard and the download
// are watched, and the assertions are that nothing reached them for a protected
// message and that something did for an ordinary one.
//
// The positive cases are the point of the file. A test that only proves nothing
// was copied also passes when the feature is switched off entirely.
const TARGET = process.argv[2] || 'http://127.0.0.1:8951/#peer=user:1';
const results = [];
function check(name, ok, detail) { results.push({ name, ok, detail: detail || '' }); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--force-prefers-reduced-motion'],
    defaultViewport: { width: 1200, height: 800 },
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));

  // Watches are installed before any page script runs, so nothing can copy or
  // download between the page starting and the spies being in place.
  await page.evaluateOnNewDocument(() => {
    window.__textCopies = [];
    window.__imageCopies = 0;
    window.__imageSizes = [];
    window.__downloads = 0;
    window.__toasts = [];
    const clipboard = navigator.clipboard || {};
    clipboard.writeText = (text) => { window.__textCopies.push(Promise.resolve(String(text))); return Promise.resolve(); };
    clipboard.write = (items) => {
      const first = items && items[0];
      // A native ClipboardItem keeps its parts to itself and answers getType;
      // the stub this file installs keeps them in `parts`. Both are read here,
      // so a text payload is counted as a copy whichever one is in the page.
      const parts = (first && first.parts) || {};
      const types = (first && (first.types || Object.keys(parts))) || [];
      const textType = types.find((t) => t === 'text/plain' || t === 'text/html');
      if (textType) {
        window.__textCopies.push(Promise.resolve()
          .then(() => (parts[textType] ? parts[textType] : first.getType(textType)))
          .then((blob) => blob.text()));
        return Promise.resolve();
      }
      window.__imageCopies += 1;
      // What was written, not only that something was: the size of the picture
      // on the clipboard is the difference between the photo and its preview.
      const item = items && items[0];
      const read = async () => {
        // The real ClipboardItem keeps its blobs to itself; the stub this file
        // installs keeps them in `parts`. Both are read here.
        let blob = null;
        let type = '';
        if (item && typeof item.getType === 'function') {
          for (const candidate of ['image/png', 'image/jpeg']) {
            try { blob = await item.getType(candidate); type = candidate; break; } catch (err) { blob = null; }
          }
        }
        if (!blob && item && item.parts) {
          type = Object.keys(item.parts)[0] || '';
          blob = item.parts[type];
        }
        if (!blob) return { w: 0, h: 0, type };
        const bitmap = await createImageBitmap(blob);
        return { w: bitmap.width, h: bitmap.height, type: blob.type || type };
      };
      window.__imageSizes.push(read().catch(() => ({ w: 0, h: 0, type: '' })));
      return Promise.resolve();
    };
    navigator.clipboard = clipboard;
    window.ClipboardItem = window.ClipboardItem || function (parts) { this.parts = parts; };
    window.__savedSizes = [];
    const create = URL.createObjectURL;
    URL.createObjectURL = function (blob) {
      if (blob && typeof blob.type === 'string' && blob.type.startsWith('image/')) {
        window.__savedSizes.push(createImageBitmap(blob)
          .then((b) => ({ w: b.width, h: b.height, type: blob.type }))
          .catch(() => ({ w: 0, h: 0, type: blob.type || '' })));
      }
      return create.call(URL, blob);
    };
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.hasAttribute('download')) { window.__downloads += 1; return; }
      return click.call(this);
    };
    const toast = window.toast;
    if (typeof toast === 'function') window.toast = toast;
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node.nodeType === 1 && /toast/i.test(node.className || '')) window.__toasts.push(node.textContent || '');
        }
      }
    });
    document.addEventListener('DOMContentLoaded', () => observer.observe(document.body, { childList: true, subtree: true }));
  });

  await page.goto(TARGET, { waitUntil: 'networkidle2' });
  await page.waitForSelector('#messages .msg');

  const row = (id) => `#messages .msg[data-id="${id}"]`;

  // Wait for the actual operation instead of assuming a PNG encode will
  // finish within 600ms. Deliberately held requests use a separate barrier.
  await page.evaluate(() => {
    const original = exportWithPermission;
    const save = saveViewerImage;
    window.__exports = [];
    exportWithPermission = (...args) => {
      const result = original(...args);
      window.__exports.push(result);
      return result;
    };
    saveViewerImage = (...args) => {
      const result = save(...args);
      window.__exports.push(result);
      return result;
    };
  });
  const settleExports = () => page.evaluate(async () => { await Promise.all(window.__exports.splice(0)); });
  // The popup can move while the image loads. Activate the focused button
  // with trusted input, then wait for this operation, never an earlier one.
  async function activateExport(item, hold = '') {
    const index = await page.evaluate(() => window.__exports.length);
    await item.focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(i => window.__exports.length > i, {timeout: 6000}, index);
    if (hold) await page.waitForFunction(key => window[key], {timeout: 6000}, hold);
    else await page.evaluate(async i => { await window.__exports[i]; }, index);
  }
  async function useAction(id, action, hold = '') {
    await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (el) el.scrollIntoView({ block: 'center' });
    }, row(id));
    await page.hover(row(id));
    await sleep(120);
    const button = await page.$(`${row(id)} .msg-actions [data-act="menu"], ${row(id)} .msg-more`);
    if (!button) return { opened: false, actions: [] };
    await button.click();
    try {
      await page.waitForSelector('#message-menu:not([hidden])', { timeout: 5000 });
    } catch (err) {
      return { opened: false, actions: [] };
    }
    const actions = await page.evaluate(() => Array.from(document.querySelectorAll('#message-menu [data-message-menu-action]'))
      .map((b) => b.dataset.messageMenuAction));
    const item = await page.$(`#message-menu [data-message-menu-action="${action}"]`);
    if (item) await activateExport(item, hold);
    await page.keyboard.press('Escape');
    await sleep(150);
    return { opened: true, actions, clicked: Boolean(item) };
  }

  const spies = () => page.evaluate(async () => ({ texts: await Promise.all(window.__textCopies), images: window.__imageCopies,
    downloads: window.__downloads, toasts: window.__toasts, sizes: await Promise.all(window.__imageSizes),
    saved: await Promise.all(window.__savedSizes) }));

  // Choose an action in the same frame that opens the menu. Its scheduled
  // initial focus must not move the user back to the first item.
  const keptFocus = await page.evaluate(async selector => {
    const el = document.querySelector(selector);
    if (!showMessageMenu(el, null, el.querySelector('[data-act="menu"]'), true)) return false;
    const menu = document.querySelector('#message-menu');
    const last = menu.lastElementChild;
    last.focus({ preventScroll: true });
    await new Promise(requestAnimationFrame);
    const kept = last !== menu.firstElementChild && document.activeElement === last;
    closeMessageMenu(false);
    return kept;
  }, row(501));
  check('early menu navigation keeps the chosen action focused', keptFocus);

  // An ordinary message: the copy happens.
  await useAction(501, 'copy_text');
  let seen = await spies();
  check('an ordinary message reaches the clipboard', seen.texts.some((v) => v.includes('an ordinary line')),
    JSON.stringify(seen.texts));

  // A protected message: the action is not offered, and nothing reaches the clipboard.
  const protectedMenu = await useAction(502, 'copy_text');
  check('a protected message withholds Copy text from the menu', protectedMenu.opened && !protectedMenu.actions.includes('copy_text'),
    JSON.stringify(protectedMenu.actions));
  check('a protected message withholds Copy image from the menu', !protectedMenu.actions.includes('copy_image'),
    JSON.stringify(protectedMenu.actions));
  seen = await spies();
  check('nothing was copied for the protected message', seen.texts.length === 1 && seen.images === 0,
    JSON.stringify(seen));

  // An ordinary photo: the picture is copied, and saving it downloads a file.
  await useAction(503, 'copy_image');
  seen = await spies();
  check('an ordinary photo is copied to the clipboard', seen.images === 1, JSON.stringify(seen));
  // The preview this row draws is 320x200 and the picture itself is 1600x1000.
  // Copying what the row holds would pass "something was written" and hand the
  // person a thumbnail, so the size is what this asserts.
  check('the clipboard holds the original picture, not the preview it drew',
    seen.sizes.length === 1 && seen.sizes[0].w === 1600 && seen.sizes[0].h === 1000,
    JSON.stringify(seen.sizes));
  check('and it is written as PNG, which is what the clipboard accepts here',
    seen.sizes.length === 1 && seen.sizes[0].type === 'image/png', JSON.stringify(seen.sizes));
  await useAction(503, 'save_media');
  seen = await spies();
  check('an ordinary photo saves to a file', seen.downloads === 1, JSON.stringify(seen));
  // Save writes the message's own picture, the same one Copy now writes. It
  // used to write the row's 320x200 preview, so the same photo saved as two
  // different pictures depending on which menu was used.
  check('and it saves the original picture, not the preview',
    seen.saved.length === 1 && seen.saved[0].w === 1600 && seen.saved[0].h === 1000, JSON.stringify(seen.saved));

  // A photo Telegram sends as JPEG: the clipboard here takes PNG, so the copy
  // decodes and re-encodes rather than offering image/jpeg and being refused.
  await useAction(506, 'copy_image');
  seen = await spies();
  check('a JPEG photo is copied as a PNG of the original size',
    seen.sizes.length === 2 && seen.sizes[1].type === 'image/png' && seen.sizes[1].w === 1200 && seen.sizes[1].h === 800,
    JSON.stringify(seen.sizes));

  // A protected photo: neither happens.
  const imagesBefore = (await spies()).images;
  const protectedPhoto = await useAction(504, 'save_media');
  check('a protected photo withholds Copy image from the menu', !protectedPhoto.actions.includes('copy_image'),
    JSON.stringify(protectedPhoto.actions));
  seen = await spies();
  check('a protected photo copies nothing and saves nothing', seen.images === imagesBefore && seen.downloads === 1,
    JSON.stringify(seen));

  // Unknown: the first use is withheld because the core has not answered yet,
  // and the same action succeeds once it has. Both halves matter - the first
  // proves unknown does not open the gate, the second proves it is not simply
  // switched off for this message.
  const unknownMenu = await useAction(505, 'copy_text');
  check('an unknown message still offers the action, so it can be asked about',
    unknownMenu.actions.includes('copy_text'), JSON.stringify(unknownMenu.actions));
  seen = await spies();
  check('the first use of an unknown message copies nothing', !seen.texts.some((v) => v.includes('not checked this one')),
    JSON.stringify(seen.texts));
  check('and says why rather than failing silently',
    seen.toasts.some((v) => /not checked|protected|could not check/i.test(v)), JSON.stringify(seen.toasts));
  await useAction(505, 'copy_text');
  seen = await spies();
  check('the same action succeeds once the core has answered',
    seen.texts.some((v) => v.includes('not checked this one')), JSON.stringify(seen.texts));

  // A selection is one action: if any member of it may not leave the app, none
  // of it does. Trimming the allowed rows out would be the quiet partial copy
  // that leaves someone believing they copied everything.
  await page.evaluate(() => { startSelect(501); toggleSelected(502); });
  await sleep(200);
  const beforeMixed = (await spies()).texts.length;
  await page.click('[data-sel="copy"]');
  await sleep(700);
  seen = await spies();
  check('a mixed selection copies nothing at all',
    seen.texts.length === beforeMixed && !seen.texts.some((v) => v.includes('must not be copied')), JSON.stringify(seen.texts));
  check('and says which member stopped it', seen.toasts.some((v) => /protected/i.test(v)), JSON.stringify(seen.toasts));

  // The positive half: an all-allowed selection still copies, so the refusal
  // above is about the protected member and not about selection copy at large.
  await page.evaluate(() => { stopSelect(true); startSelect(501); toggleSelected(503); });
  await sleep(200);
  await page.click('[data-sel="copy"]');
  await sleep(700);
  seen = await spies();
  check('an all-allowed selection copies', seen.texts.some((v) => v.includes('an ordinary line')), JSON.stringify(seen.texts));

  // Two copies in flight: the second one owns the clipboard. When the first
  // answer arrives late it must not write over it, and must not report success
  // for something it no longer owns.
  await page.evaluate(() => {
    const real = window.fetch.bind(window);
    let release = null;
    window.__releaseProtection = () => { if (release) { const go = release; release = null; go(); } };
    window.fetch = (input, init) => {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      const body = String((init && init.body) || '');
      if (url.includes('/api/message-protection') && body.includes('"msg_id":501') && !window.__heldOne) {
        window.__heldOne = true;
        return new Promise((resolve) => { release = () => resolve(real(input, init)); });
      }
      return real(input, init);
    };
  });
  await useAction(501, 'copy_text', '__heldOne');
  const heldSpies = await spies();
  await useAction(503, 'copy_image');
  await page.evaluate(() => window.__releaseProtection());
  await settleExports();
  seen = await spies();
  check('a newer copy owns the clipboard, and a late answer does not write over it',
    seen.texts.length === heldSpies.texts.length && seen.images === heldSpies.images + 1, JSON.stringify(seen));

  // The answer arrives before the bytes do, and the bytes take a fetch and a
  // decode. If a newer copy has already written while this one was fetching, the
  // older one must not write over it - the check has to be at the write, not at
  // the answer.
  await page.evaluate(() => {
    const real = window.fetch.bind(window);
    let release = null;
    window.__releaseMedia = () => { if (release) { const go = release; release = null; go(); } };
    window.fetch = (input, init) => {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      const full = url.includes('/api/media-b64') && url.includes('id=503') && !url.includes('thumb=1');
      if (full && !window.__heldMedia) {
        window.__heldMedia = true;
        return new Promise((resolve) => { release = () => resolve(real(input, init)); });
      }
      return real(input, init);
    };
  });
  const beforeLate = (await spies()).sizes.length;
  await useAction(503, 'copy_image', '__heldMedia');
  await useAction(506, 'copy_image');
  await page.evaluate(() => window.__releaseMedia());
  await settleExports();
  seen = await spies();
  check('a copy still fetching when a newer copy writes does not write over it',
    seen.sizes.length === beforeLate + 1 && seen.sizes[seen.sizes.length - 1].w === 1200 &&
      seen.sizes[seen.sizes.length - 1].h === 800, JSON.stringify(seen.sizes));

  // The viewer's Save is the same export as the row's, so it has to ask the core
  // too. A protected photo opened full screen used to save to disk from the
  // viewer's own data URL without asking anything.
  // The page's own opener, so this is about the save and not about where a
  // synthetic click lands.
  const openViewer = async (id) => {
    await page.evaluate((want) => {
      const m = state.messages.find((x) => x.msg_id === want);
      if (m) openViewer(m);
    }, id);
    await page.waitForFunction(() => document.querySelector('#viewer').open &&
      document.querySelector('#viewer-img').hidden === false, { timeout: 8000 });
  };
  const viewerSave = async () => {
    await page.click('#viewer', { button: 'right' });
    await page.waitForSelector('#viewer-menu:not([hidden])', { timeout: 5000 });
    const item = await page.$('#viewer-menu [data-viewer-action="save"]');
    if (!item) { await page.keyboard.press('Escape'); return false; }
    await activateExport(item);
    return true;
  };

  const downloadsBefore = (await spies()).downloads;
  await openViewer(503);
  check('the viewer offers Save for an ordinary photo', await viewerSave(), 'no save item');
  seen = await spies();
  check('and the viewer saves the original picture',
    seen.downloads === downloadsBefore + 1 && seen.saved[seen.saved.length - 1].w === 1600,
    JSON.stringify(seen.saved));
  await page.keyboard.press('Escape');
  await sleep(200);

  const beforeProtectedViewer = (await spies()).downloads;
  await openViewer(504);
  const offered = await viewerSave();
  seen = await spies();
  check('a protected photo opened in the viewer writes nothing',
    seen.downloads === beforeProtectedViewer, JSON.stringify({ offered, downloads: seen.downloads }));
  check('and says why rather than saving quietly',
    seen.toasts.some((v) => /protected/i.test(v)), JSON.stringify(seen.toasts.slice(-3)));

  // Identity is not permission. The revision never changes when a message
  // becomes protected or is removed, so a copy whose bytes are still in flight
  // must ask the permission again rather than the identity alone.
  const midFlight = async (mutate, label) => {
    await page.evaluate(() => { if (document.querySelector('#viewer').open) closeViewer(true); });
    await sleep(250);
    await page.evaluate(() => {
      window.__heldMedia = false;
      const real = window.fetch.bind(window);
      let release = null;
      window.__releaseMedia = () => { if (release) { const go = release; release = null; go(); } };
      window.fetch = (input, init) => {
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        const full = url.includes('/api/media-b64') && url.includes('id=503') && !url.includes('thumb=1');
        if (full && !window.__heldMedia) {
          window.__heldMedia = true;
          return new Promise((resolve) => { release = () => resolve(real(input, init)); });
        }
        return real(input, init);
      };
    });
    const before = (await spies()).images;
    await useAction(503, 'copy_image', '__heldMedia');
    await page.evaluate(mutate);
    await page.evaluate(() => window.__releaseMedia());
    await settleExports();
    const after = await spies();
    check(label, after.images === before, JSON.stringify({ before, after: after.images }));
  };
  await midFlight(() => { state.messages.find((m) => m.msg_id === 503).noforwards = 'protected'; },
    'a message that becomes protected while its bytes are in flight is not written');
  await page.evaluate(() => { state.messages.find((m) => m.msg_id === 503).noforwards = 'allowed'; });
  await midFlight(() => { state.messages.find((m) => m.msg_id === 503).deleted = true; },
    'a message removed while its bytes are in flight is not written');

  check('the page logged no errors', errors.length === 0, JSON.stringify(errors.slice(0, 3)));

  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : '  -> ' + r.detail}`);
  await browser.close();
  if (failed.length) { console.log('FAILED: node test/ui/protected-copy.js ' + TARGET); process.exit(1); }
})().catch((err) => { console.error(err); process.exit(1); });
