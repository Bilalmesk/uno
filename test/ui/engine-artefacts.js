const puppeteer = require('puppeteer-core');

// Four things the page did because it is a page, not because the app asked for
// them: dragging across the window painted a selection over names and labels,
// dragging a picture lifted the engine's drag ghost, the history drew the
// engine's own grey focus rectangle, and scrolling past the end of the history
// chained to the document underneath. Telegram Desktop has none of them because
// it draws all four itself, and that is the bar this checks against.
//
// Every case is asserted in both directions. Text that is the content still
// selects and still copies; a file dropped from the desktop still arrives; the
// list still shows a ring when the keyboard is on it - the app's ring, not the
// engine's, and not nothing.
const TARGET = process.argv[2] || 'http://127.0.0.1:8901/#peer=user:1';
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

  await page.goto(TARGET, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#messages .msg');
  await page.waitForFunction(() => state.status && state.status.state === 'ready').catch(() => {});
  await sleep(1200);

  // A real drag, the way a person starts a selection: press on the element,
  // move across its text, release. A range built in script would select through
  // user-select: none and prove nothing.
  async function dragAcross(selector, distance = 100, keep = false) {
    const box = await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    }, selector);
    if (!box) return null;
    // A third of the way down rather than the middle: a two-line caption's
    // centre falls on the boundary between its lines, where a horizontal drag
    // selects nothing and the case would fail on its own coordinates.
    const y = box.y + box.h * 0.35;
    await page.mouse.move(box.x + 2, y);
    await page.mouse.down();
    await page.mouse.move(box.x + Math.min(box.w - 2, distance), y, { steps: 15 });
    await page.mouse.up();
    return page.evaluate((hold) => {
      const selection = getSelection();
      const text = selection.toString();
      if (!hold) selection.removeAllRanges();
      return text;
    }, keep);
  }

  // --- text that is the content still selects, and still copies --------------
  // The content cases run before the chrome ones: a drag that lands on a row or
  // on the profile button is a click, and a click changes what is on screen.
  const bodySelect = await page.evaluate(() => {
    const body = document.querySelector('#messages .msg[data-id="401"] .body');
    return body ? getComputedStyle(body).userSelect : 'missing';
  });
  check('a message body is still selectable', bodySelect !== 'none' && bodySelect !== 'missing', bodySelect);

  const messageText = await page.evaluate(() => document.querySelector('#messages .msg[data-id="401"] .body').textContent.trim());
  const selected = await dragAcross('#messages .msg[data-id="401"] .body', 100, true);
  check('a selection inside a message still works', selected.length > 0 && messageText.includes(selected.trim()),
    JSON.stringify({ selected, messageText: messageText.slice(0, 40) }));

  // Copy the way a keyboard does it, and read what the copy event carried.
  await page.evaluate(() => { window.__copied = null; document.addEventListener('copy', () => { window.__copied = getSelection().toString(); }, true); });
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyC');
  await page.keyboard.up('Control');
  const copied = await page.evaluate(() => window.__copied);
  check('and what it selected is what it copies', copied && copied.length > 0 && copied.trim() === selected.trim(),
    JSON.stringify({ copied, selected }));

  // The composer is text too, and it is where a selection is most often made.
  await page.click('#composer');
  await page.type('#composer', 'selection stays here');
  const composerSelected = await dragAcross('#composer');
  check('a selection in the composer still works', composerSelected.length > 0, JSON.stringify(composerSelected));
  await page.evaluate(() => { document.querySelector('#composer').value = ''; });
  await page.evaluate(() => { document.querySelector('#composer').dispatchEvent(new Event('input', { bubbles: true })); });

  const copyRoundTrip = async (selector) => {
    await page.evaluate(() => {
      window.__copied = null;
      if (!window.__copyWatched) {
        document.addEventListener('copy', () => { window.__copied = getSelection().toString(); }, true);
        window.__copyWatched = true;
      }
    });
    const picked = await dragAcross(selector, 160, true);
    await page.keyboard.down('Control');
    await page.keyboard.press('KeyC');
    await page.keyboard.up('Control');
    const carried = await page.evaluate(() => window.__copied);
    await page.evaluate(() => getSelection().removeAllRanges());
    return { picked, carried };
  };

  // --- the chrome is not a document -----------------------------------------
  const chromeSelect = await page.evaluate((selectors) => selectors.map((sel) => {
    const el = document.querySelector(sel);
    return [sel, el ? getComputedStyle(el).userSelect : 'missing'];
  }), ['#chat-title', '#chat-sub', '#list-title-text', '.sidebar', '.list-head', '.chatlist', '.chat-head', '.titlebar',
    '.row .row-name', '.row .row-preview']);
  const selectable = chromeSelect.filter(([, value]) => value !== 'none');
  check('no chrome surface is selectable', selectable.length === 0, JSON.stringify(selectable));

  // The other half of that pair, and the half that was missing. An allowlist of
  // what must stay selectable is always one surface short, and it fails quietly:
  // the release notes and the story caption were both unselectable while the
  // chrome case above passed. So the two named here are asserted by name, and
  // then every text-bearing surface in the document is walked - a surface added
  // next month fails this case instead of shipping unreadable.
  const named = await page.evaluate(() => {
    const read = (sel) => {
      const el = document.querySelector(sel);
      return el ? getComputedStyle(el).userSelect : 'missing';
    };
    return { notes: read('#update-details-notes'), story: read('#story-viewer-caption-text'), body: read('.bubble .body') };
  });
  check('the release notes are selectable', named.notes !== 'none' && named.notes !== 'missing', JSON.stringify(named));
  check('and so is a story\'s caption', named.story !== 'none' && named.story !== 'missing', JSON.stringify(named));

  // The banner that says why the list is empty is a message, not a label, and it
  // lives in the same pane as the heading and the rows. It was unselectable when
  // the pane was named as a whole; it is content, so it stays selectable, and the
  // drag proves it rather than the style alone.
  const banner = await page.evaluate(() => {
    const strip = document.querySelector('#list-banner');
    const text = document.querySelector('#list-banner-text');
    if (!strip || !text) return null;
    text.textContent = 'The chat list could not be loaded: a banner is a message a person may need to copy and send.';
    strip.hidden = false;
    return { text: text.textContent, select: getComputedStyle(text).userSelect };
  });
  const bannerTrip = await copyRoundTrip('#list-banner-text');
  check('the list banner is selectable and can be copied',
    Boolean(banner) && banner.select !== 'none' && bannerTrip.picked.length > 0 &&
      bannerTrip.carried.trim() === bannerTrip.picked.trim() && banner.text.includes(bannerTrip.carried.trim()),
    JSON.stringify({ banner, ...bannerTrip }));
  await page.evaluate(() => { const strip = document.querySelector('#list-banner'); if (strip) strip.hidden = true; });

  const walk = await page.evaluate(() => {
    // The chrome, by the selectors the stylesheet names. Everything outside it
    // that carries text of its own has to stay selectable.
    const chrome = '.titlebar, .sidebar, .list-head, .chatlist, .chat-head';
    const offenders = [];
    let counted = 0;
    for (const el of document.querySelectorAll('body *')) {
      if (el.closest(chrome)) continue;
      // A preview of a message in Settings is not a message: it is painted
      // behind pointer-events: none and is nothing anyone copies.
      if (el.closest('.appearance-preview-body')) continue;
      const own = [...el.childNodes]
        .filter((node) => node.nodeType === 3)
        .map((node) => node.textContent.trim())
        .join(' ')
        .trim();
      if (own.length < 20) continue;
      counted++;
      if (getComputedStyle(el).userSelect === 'none') {
        offenders.push((el.id || el.className || el.tagName) + ': ' + own.slice(0, 40));
      }
    }
    return { counted, offenders };
  });
  check('every text surface outside the chrome stays selectable', walk.offenders.length === 0 && walk.counted > 20,
    JSON.stringify(walk));

  // The sidebar's own heading is plain text with nothing over it, so a drag
  // across it is the gesture a person makes when they drag over a label. It
  // selected the word "Chats" before this rule existed.
  const heading = await dragAcross('#list-title-text');
  check('dragging across the sidebar heading selects nothing', heading === '', JSON.stringify(heading));

  // --- pictures and links stay in the window --------------------------------
  const images = await page.evaluate(() => [...document.querySelectorAll('#messages img')].map((img) => ({
    draggable: img.draggable, drag: getComputedStyle(img).webkitUserDrag, cls: img.className || img.dataset.media ? 'media' : 'other',
  })));
  check('every picture in the history is marked not draggable', images.length > 0 && images.every((i) => i.draggable === false),
    JSON.stringify(images));
  check('and the engine is told the same for anything drawn later',
    images.every((i) => i.drag === 'none'), JSON.stringify(images.map((i) => i.drag)));

  // An image with no mark of its own - an avatar - must still not start a drag:
  // the window's own guard is what makes that true.
  const drags = await page.evaluate(() => {
    const attempt = (el) => {
      if (!el) return 'missing';
      const event = new DragEvent('dragstart', { bubbles: true, cancelable: true });
      el.dispatchEvent(event);
      return event.defaultPrevented;
    };
    // One picture drawn without the mark, to prove the window shuts the gesture
    // rather than only the elements somebody remembered to mark.
    const bare = document.createElement('img');
    bare.src = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
    document.querySelector('#messages').append(bare);
    const later = attempt(bare);
    bare.remove();
    return {
      messageImage: attempt(document.querySelector('#messages img')),
      messageLink: attempt(document.querySelector('#messages .msg[data-id="408"] a[href]')),
      laterImage: later,
    };
  });
  check('a picture cannot start a drag', drags.messageImage === true, JSON.stringify(drags));
  check('a link cannot start a drag', drags.messageLink === true, JSON.stringify(drags));
  check('and a picture drawn later without the mark cannot either', drags.laterImage === true, JSON.stringify(drags));

  // --- the focus ring is the keyboard's ------------------------------------
  // The keyboard walks to the list the way a person would rather than calling
  // focus(), because :focus-visible is what decides whether the engine draws
  // anything at all.
  await page.evaluate(() => { if (document.activeElement) document.activeElement.blur(); });
  let reached = null;
  for (let i = 0; i < 120 && !reached; i++) {
    await page.keyboard.press('Tab');
    reached = await page.evaluate(() => document.activeElement && document.activeElement.id === 'messages');
  }
  // Read after a frame: a harness that forces reduced motion makes every
  // transition 1ms, so the same-frame value is the one it is leaving.
  await sleep(120);
  const ringOf = () => page.evaluate(() => {
    const el = document.querySelector('#messages');
    const cs = getComputedStyle(el);
    const probe = document.createElement('span');
    probe.style.color = 'var(--accent)';
    document.body.append(probe);
    const accent = getComputedStyle(probe).color;
    probe.remove();
    return { focused: document.activeElement === el, fv: el.matches(':focus-visible'),
      marked: el.hasAttribute('data-pointer-focus'), style: cs.outlineStyle, width: cs.outlineWidth,
      color: cs.outlineColor, offset: cs.outlineOffset, accent };
  });
  const ring = await ringOf();
  check('the keyboard can still reach the history', reached === true, JSON.stringify(ring));
  check('the engine\'s grey rectangle is gone', ring.style !== 'auto', JSON.stringify(ring));
  check('and the app draws its own ring in its accent instead',
    ring.style === 'solid' && ring.width === '2px' && ring.color === ring.accent && ring.color !== 'rgb(238, 238, 238)',
    JSON.stringify(ring));

  // A press on the history while it already holds focus is the case the engine
  // counts as keyboard-ish focus: the ring used to be drawn there, and a press
  // is exactly when a desktop app draws nothing. Same focus, no ring.
  const spot = await page.evaluate(() => {
    const el = document.querySelector('#messages');
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width - 30, y: r.y + 20 };
  });
  await page.mouse.click(spot.x, spot.y);
  await sleep(120);
  const pressed = await ringOf();
  check('a press marks the history as pointer-focused', pressed.marked === true && pressed.focused === true, JSON.stringify(pressed));
  check('and a press draws no ring, while the engine still calls the focus keyboard-ish',
    pressed.style === 'none' && pressed.fv === true, JSON.stringify(pressed));

  // The next key is the keyboard again, so the ring comes back without the
  // focus ever leaving: that is what tells the two apart rather than the ring
  // simply being gone.
  await page.keyboard.press('Shift');
  await sleep(120);
  const afterKey = await ringOf();
  check('and the next key brings the ring back', afterKey.marked === false && afterKey.style === 'solid' && afterKey.width === '2px',
    JSON.stringify(afterKey));

  // --- a stale pointer modality --------------------------------------------
  // A real path a person takes: press a link inside a message, then the header.
  // The press does not move focus into the history (the app answers the link
  // itself), so the history never blurs, and a mark cleared only by a key or a
  // blur on the history itself stayed set. The Tab that then brings focus in
  // fires on the header, clears nothing, and the ring never draws - a keyboard
  // reader with no idea where they are, which is the defect this change exists
  // to remove. Any press anywhere now makes the pointer the modality and any
  // key anywhere makes the keyboard one, so no sequence can leave it stale.
  const linkPoint = await page.evaluate(() => {
    const link = document.querySelector('#messages .msg[data-id="408"] a[href]');
    if (!link) return null;
    link.scrollIntoView({ block: 'center' });
    const r = link.getBoundingClientRect();
    return { x: r.x + Math.min(6, r.width / 2), y: r.y + r.height * 0.5 };
  });
  await page.evaluate(() => document.querySelector('#composer').focus());
  if (linkPoint) await page.mouse.click(linkPoint.x, linkPoint.y);
  await sleep(200);
  const staleBefore = await page.evaluate(() => ({
    marked: document.querySelector('#messages').hasAttribute('data-pointer-focus'),
    active: document.activeElement.id || document.activeElement.className || document.activeElement.tagName,
  }));
  await page.click('#btn-chat-actions');
  await sleep(200);
  await page.keyboard.press('Escape');
  await sleep(150);
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab');
    if (await page.evaluate(() => document.activeElement && document.activeElement.id === 'messages')) break;
  }
  await sleep(150);
  const staleAfter = await page.evaluate(() => {
    const el = document.querySelector('#messages');
    return { focused: document.activeElement === el, marked: el.hasAttribute('data-pointer-focus'),
      style: getComputedStyle(el).outlineStyle, width: getComputedStyle(el).outlineWidth };
  });
  check('a keyboard entry after a press on a link still draws the ring',
    Boolean(linkPoint) && staleAfter.focused && staleAfter.marked === false &&
      staleAfter.style === 'solid' && staleAfter.width === '2px',
    JSON.stringify({ staleBefore, staleAfter }));

  // --- the end of the history is the end -----------------------------------
  const scroll = await page.evaluate(() => {
    const el = document.querySelector('#messages');
    const cs = getComputedStyle(el);
    return { y: cs.overscrollBehaviorY, all: cs.overscrollBehavior };
  });
  check('the history does not chain its scroll to the document', scroll.y === 'contain', JSON.stringify(scroll));

  // --- the selection colour is the palette's -------------------------------
  const selection = await page.evaluate(() => {
    const swatch = (css) => {
      const probe = document.createElement('span');
      probe.style.background = css;
      document.body.append(probe);
      const value = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return value;
    };
    const selectionBg = swatch('var(--selection-bg)');
    const accentBg = swatch('var(--accent)');
    // Painted over white, so the two syntaxes the engine reports a colour in -
    // rgb() and color(srgb ...) - become one pair of pixels to compare.
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext('2d');
    const over = (css) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, 1, 1);
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
    };
    const rules = [...document.styleSheets].flatMap((sheet) => { try { return [...sheet.cssRules]; } catch { return []; } })
      .filter((rule) => rule.selectorText && /(^|,)\s*::selection\s*$/.test(rule.selectorText))
      .map((rule) => rule.cssText);
    return { selectionBg, accentBg, painted: over(selectionBg), accent: over(accentBg), rules };
  });
  // The accent at 38% over the surface behind it, which is what the one rule
  // says; the engine's own blue is nowhere near it.
  const expected = selection.accent.map((channel) => Math.round(channel * 0.38 + 255 * 0.62));
  const paintedClose = selection.painted.every((channel, i) => Math.abs(channel - expected[i]) <= 3);
  check('the selection colour is the theme accent, not the engine\'s blue', paintedClose,
    JSON.stringify({ ...selection, expected }));
  check('and it is one rule for the whole window, not the composer\'s alone',
    selection.rules.length === 1 && /^::selection\b/.test(selection.rules[0]), JSON.stringify(selection.rules));

  // --- the two surfaces that regressed, copied for real --------------------
  // Read the two cases below for what they are. They DESCRIBE the property a
  // person relies on - drag across the text, Ctrl+C, the copy event carries it -
  // and they pass on the previous head as well, because in Chrome a dialog in
  // the top layer computes user-select: text even when the window sets none.
  // What DISCRIMINATES the rule are the three cases above: the two named style
  // checks and the document walk. A green round trip here is not proof the rule
  // is right, and a red one is not proof it is wrong; the style cases are the
  // ones that fail when the rule regresses.
  // A computed style saying "selectable" is not a person copying the text. These
  // are the pair the allowlist broke - the release notes and a story's caption -
  // so each goes through the same pointer-and-Ctrl+C round trip as a message
  // body, and the copy event is read rather than trusted.
  const notes = await page.evaluate(() => {
    const dialog = document.querySelector('#update-details');
    const box = document.querySelector('#update-details-notes');
    if (!dialog || !box) return null;
    box.textContent = 'A release note is text a person copies out of the window: long enough to drag across and read back.';
    if (!dialog.open) dialog.showModal();
    return { open: dialog.open, text: box.textContent };
  });
  const notesTrip = await copyRoundTrip('#update-details-notes');
  check('the release notes can be dragged across and copied',
    Boolean(notes && notes.open) && notesTrip.picked.length > 0 &&
      notesTrip.carried.trim() === notesTrip.picked.trim() && notes.text.includes(notesTrip.carried.trim()),
    JSON.stringify({ notes, ...notesTrip }));
  await page.evaluate(() => { const dialog = document.querySelector('#update-details'); if (dialog.open) dialog.close(); });

  const story = await page.evaluate(() => {
    const dialog = document.querySelector('#story-viewer');
    const caption = document.querySelector('#story-viewer-caption');
    const text = document.querySelector('#story-viewer-caption-text');
    if (!dialog || !text) return null;
    text.textContent = 'A story caption is text a person copies out of the window: long enough to drag across and read back.';
    if (caption) caption.hidden = false;
    if (!dialog.open) dialog.showModal();
    return { open: dialog.open, text: text.textContent };
  });
  const storyTrip = await copyRoundTrip('#story-viewer-caption-text');
  check('a story caption can be dragged across and copied',
    Boolean(story && story.open) && storyTrip.picked.length > 0 &&
      storyTrip.carried.trim() === storyTrip.picked.trim() && story.text.includes(storyTrip.carried.trim()),
    JSON.stringify({ story, ...storyTrip }));
  await page.evaluate(() => { const dialog = document.querySelector('#story-viewer'); if (dialog.open) dialog.close(); });

  // --- a file from the desktop still arrives -------------------------------
  // Last, because it opens the attachment review and the fixture is shared.
  const dropped = await page.evaluate(() => {
    const pane = document.querySelector('#messages');
    const data = new DataTransfer();
    data.items.add(new File(['engine artefacts'], 'drop.txt', { type: 'text/plain' }));
    pane.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data }));
    pane.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
    const review = document.querySelector('#attachment-review');
    const name = document.querySelector('#attachment-name, #attachment-file-name');
    return { open: Boolean(review && review.open), name: name ? name.textContent : null };
  });
  check('a file dropped on the window still arrives', dropped.open === true, JSON.stringify(dropped));

  check('the page logged no errors', errors.length === 0, JSON.stringify(errors.slice(0, 3)));

  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : '  -> ' + r.detail}`);
  await browser.close();
  if (failed.length) { console.log('FAILED: node test/ui/engine-artefacts.js ' + TARGET); process.exit(1); }
})().catch((err) => { console.error(err); process.exit(1); });
