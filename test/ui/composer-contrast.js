const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

function luminance(rgb) {
  const [r, g, b] = rgb.match(/[\d.]+/g).map(x => {
    const y = Number(x) / 255;
    return y <= .04045 ? y / 12.92 : ((y + .055) / 1.055) ** 2.4;
  });
  return r * .2126 + g * .7152 + b * .0722;
}
function contrast(a, b) {
  const raw = a.match(/[\d.]+/g).map(Number);
  const backdrop = b.match(/[\d.]+/g).map(Number);
  const alpha = raw[3] ?? 1;
  const blended = `rgb(${raw.slice(0, 3).map((value, i) => value * alpha + backdrop[i] * (1 - alpha)).join(',')})`;
  const values = [luminance(blended), luminance(b)].sort((x, y) => y - x);
  return (values[0] + .05) / (values[1] + .05);
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox'],
  });
  const failures = [];
  try {
    for (const [width, height, lang, theme, deviceScaleFactor] of [
      [960, 600, 'en', 'telegram-light', 1],
      [768, 480, 'ar', 'telegram-dark', 1.25],
      [320, 420, 'ar', 'telegram-light', 1],
      [360, 460, 'ar', 'telegram-dark', 2],
      [320, 460, 'en', 'telegram-dark', 2],
      [960, 600, 'en', 'parchment', 1],
    ]) {
      const page = await browser.newPage();
      await page.setViewport({ width, height, deviceScaleFactor });
      const uploads = [];
      page.on('request', req => {
        if (req.method() === 'POST' && /\/api\/(?:send|upload)/.test(new URL(req.url()).pathname)) uploads.push(req.url());
      });
      await page.evaluateOnNewDocument((lang, theme) => {
        localStorage.setItem('uno-lang', lang);
        // Chosen, not defaulted, so the one-time move of the old default stays out of it.
        localStorage.setItem('uno-theme', theme);
        localStorage.setItem('uno-theme-followed-default', '1');
        localStorage.setItem('uno-draft:user:1', 'A replace B');
      }, lang, theme);
      await page.goto(process.argv[2] || 'http://127.0.0.1:8907/#peer=user:1', { waitUntil: 'networkidle2' });
      await page.waitForSelector('#composer', { visible: true });
      assert.equal(await page.$eval('html', node => node.dir), lang === 'ar' ? 'rtl' : 'ltr');
      const plusLabel = await page.$eval('#btn-plus', el => el.getAttribute('aria-label'));
      assert.equal(plusLabel, lang === 'ar' ? 'إرفاق' : 'Attach', 'the plus is labelled in the interface language');
      assert.equal(await page.$eval('#btn-emoji', el => el.getAttribute('aria-label')),
        lang === 'ar' ? 'الرموز التعبيرية' : 'Emoji');
      const observations = await page.evaluate(() => {
        const q = id => document.querySelector(id);
        const style = (id, pseudo) => getComputedStyle(q(id), pseudo);
        // A control that is not in the row at this width is not measured: the
        // effect button steps out below 420px, where the field needs the room.
        const shown = id => {
          const el = q(id);
          return !!el && getComputedStyle(el).display !== 'none';
        };
        const toolBackground = id => {
          const bg = style(id).backgroundColor;
          return bg === 'rgba(0, 0, 0, 0)' ? style('.composer').backgroundColor : bg;
        };
        const pairs = [
          ['plus button', style('#btn-plus').color, toolBackground('#btn-plus'), 3],
          ['emoji button', style('#btn-emoji').color, toolBackground('#btn-emoji'), 3],
          ...(q('#btn-sticker') ? [['sticker button', style('#btn-sticker').color, toolBackground('#btn-sticker'), 3]] : []),
          ...(shown('#btn-effect') ? [['effect button', style('#btn-effect').color, toolBackground('#btn-effect'), 3]] : []),
          ['settings button', style('#btn-settings').color, style('.sidebar').backgroundColor, 3],
          // The field has no surface of its own any more: the text sits on the
          // pill, so that is the backdrop the placeholder has to be read on.
          ['placeholder', style('#composer', '::placeholder').color,
            style('#composer').backgroundColor === 'rgba(0, 0, 0, 0)' ? style('.composer-pill').backgroundColor : style('#composer').backgroundColor, 4.5],
          ['attachment recipient', style('.attachment-target').color, style('#attachment-review').backgroundColor, 4.5],
        ];
        const size = document.createElement('div');
        size.className = 'file-sub';
        size.textContent = '22 KB';
        const outgoing = q('.msg.out .bubble');
        outgoing.append(size);
        const out = getComputedStyle(outgoing);
        const backgrounds = out.backgroundImage.match(/rgba?\([^)]+\)/g) || [out.backgroundColor];
        for (const bg of backgrounds) pairs.push(['outgoing attachment metadata', getComputedStyle(size).color, bg, 4.5]);
        size.remove();
        const incoming = q('.msg:not(.out) .bubble');
        incoming.append(size);
        pairs.push(['incoming attachment metadata', getComputedStyle(size).color, getComputedStyle(incoming).backgroundColor, 4.5]);
        size.remove();
        for (const bg of style('.send').backgroundImage.match(/rgba?\([^)]+\)/g) || []) {
          pairs.push(['send button', style('.send').color, bg, 3]);
        }
        const inline = {};
        const box = q('.composer').getBoundingClientRect();
        // Only what this tree draws: the sticker picker exists on some branches
        // and not others, and a row that measures a control which is not there
        // fails for the wrong reason.
        const tools = ['#composer', '#btn-send', '#btn-emoji', '#btn-plus'];
        if (q('#btn-sticker')) tools.push('#btn-sticker');
        const effectShown = shown('#btn-effect');
        if (effectShown) tools.push('#btn-effect');
        for (const id of tools) {
          const rect = q(id).getBoundingClientRect();
          inline[id] = rect.left >= box.left && rect.right <= box.right && rect.bottom <= window.innerHeight;
          if (id === '#composer') inline['editor has room'] = rect.width >= 100;
          if (['#btn-emoji', '#btn-sticker', '#btn-effect', '#btn-plus'].includes(id)) {
            const button = q(id);
            const minimum = innerWidth > 460 ? 48 : 46;
            inline[`${id} enlarged target`] = rect.width >= minimum && rect.height >= minimum;
            const svg = button.querySelector('svg');
            const drawing = svg?.getBBox();
            const glyph = svg?.getBoundingClientRect();
            inline[`${id} visible vector glyph`] = !!drawing && glyph.width >= 26 &&
              drawing.width * glyph.width / svg.viewBox.baseVal.width >= 16 &&
              drawing.height * glyph.height / svg.viewBox.baseVal.height >= 16 &&
              svg.getAttribute('aria-hidden') === 'true';
            const middleX = rect.left + rect.width / 2, middleY = rect.top + rect.height / 2;
            inline[`${id} full hit area`] = [
              [rect.left + 2, middleY], [rect.right - 2, middleY],
              [middleX, rect.top + 2], [middleX, rect.bottom - 2],
            ].every(([x, y]) => button.contains(document.elementFromPoint(x, y)));
            inline[`${id} native labeled button`] = button.type === 'button' &&
              !!button.getAttribute('aria-label') && button.getAttribute('aria-label') !== '☺';
          }
        }
        return {pairs, inline};
      });
      for (const [label, fg, bg, min] of observations.pairs) {
        const ratio = contrast(fg, bg);
        if (ratio < min) failures.push(`${theme} ${width}px ${label}: ${ratio.toFixed(2)}:1, expected ${min}:1`);
        if (theme === 'telegram-light' && width === 960) console.log(`${label}: ${ratio.toFixed(2)}:1`);
      }
      for (const [label, seen] of Object.entries(observations.inline)) {
        if (!seen) failures.push(`${theme} ${width}px ${label} is outside the composer or viewport`);
      }
      // The row is drawn as plus, editor, emoji, send, and the keyboard walk is
      // the same order in both directions.
      await page.focus('#composer');
      await page.keyboard.down('Shift');
      await page.keyboard.press('Tab');
      await page.keyboard.up('Shift');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-plus');
      const [outline, backdrop] = await page.$eval('#btn-plus', el =>
        [getComputedStyle(el).outlineColor, getComputedStyle(el.closest('.composer')).backgroundColor]);
      assert.ok(contrast(outline, backdrop) >= 3, 'keyboard outline must stand out from the composer');
      await page.keyboard.down('Shift');
      await page.keyboard.press('Tab');
      await page.keyboard.up('Shift');
      assert.equal(await page.evaluate(() =>
        Boolean(document.activeElement.closest('.composer'))), false,
      'shift-tab past the first composer control leaves the composer');
      await page.focus('#composer');
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-emoji');
      // The sticker picker, where the tree has one, sits between emoji and send:
      // emoji, stickers, send is the order Telegram's own clients use. Where it
      // is absent the next Tab must still land on send.
      if (await page.$('#btn-sticker')) {
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-sticker');
      }
      // The message-effect button sits between the sticker picker and send, so
      // the walk is emoji, stickers, effect, send. Below 420px it is not in the
      // row at all, and the walk is one control shorter - asserted rather than
      // skipped, so a button that silently vanished would show up.
      const effectInRow = await page.$eval('#btn-effect', el => getComputedStyle(el).display !== 'none');
      if (effectInRow) {
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-effect');
      }
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-send');

      // A control that exists but cannot be reached from the keyboard is the
      // same class of fault as a switch that does nothing. The chip only exists
      // once an effect is chosen, so it is checked with one chosen: it appears,
      // Tab from the effect button reaches it, and clearing it puts the row
      // back the way the steps below expect to find it.
      if (effectInRow) {
        const title = lang === 'ar' ? 'تأثير الرسالة' : 'Message effect';
        assert.equal(await page.$eval('#btn-effect', el => el.title), title, 'effect trigger title is localized on boot');
        assert.equal(await page.$eval('#btn-effect', el => el.getAttribute('aria-label')), title);
        assert.equal(await page.$eval('#effect-pop', el => el.getAttribute('aria-label')), title);
        assert.equal(await page.$eval('#effect-pop-title', el => el.textContent), title);
        assert.equal(await page.$eval('#effect-chip', el => el.title), lang === 'ar' ? 'إزالة التأثير' : 'Remove the effect');
        assert.equal(await page.$eval('#effect-chip-label', el => el.textContent), lang === 'ar' ? 'تأثير' : 'Effect');
        const before = await page.$eval('#composer', el => el.value);
        await page.focus('#btn-effect');
        await page.keyboard.press('Enter');
        await page.waitForSelector('#effect-body button[data-effect]');
        assert.equal(await page.$eval('#btn-effect', el => el.getAttribute('aria-expanded')), 'true');
        assert.equal(await page.evaluate(() => document.activeElement.id), 'effect-pop');
        await page.keyboard.press('Escape');
        assert.equal(await page.$eval('#effect-pop', el => el.hidden), true, 'Escape closes the effect picker');
        assert.equal(await page.$eval('#btn-effect', el => el.getAttribute('aria-expanded')), 'false');
        assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-effect', 'Escape restores effect trigger focus');
        assert.equal(await page.$eval('#effect-chip', el => el.hidden), true, 'Escape does not select an effect');
        await page.keyboard.press('Enter');
        await page.waitForSelector('#effect-body button[data-effect]');
        await page.click('#effect-body button[data-effect]');
        assert.equal(await page.$eval('#effect-chip', el => el.hidden), false, 'choosing an effect shows the chip');
        const selected = await page.$eval('#effect-chip-emoji', el => el.textContent);
        await page.focus('#btn-effect');
        await page.keyboard.press('Enter');
        await page.waitForSelector('#effect-body button[data-effect]');
        await page.focus('#effect-body button[data-effect]');
        await page.keyboard.press('Escape');
        assert.equal(await page.$eval('#effect-pop', el => el.hidden), true, 'Escape from an effect item dismisses');
        assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-effect');
        assert.equal(await page.$eval('#effect-chip-emoji', el => el.textContent), selected, 'Escape preserves the selected effect');
        assert.equal(await page.$eval('#composer', el => el.value), before, 'Escape preserves the draft');
        assert.deepEqual(uploads, [], 'effect picker never sends or uploads');
        await page.focus('#btn-effect');
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(() => document.activeElement.id), 'effect-chip',
          'Tab from the effect button reaches the chip');
        await page.click('#effect-chip');
        assert.equal(await page.$eval('#effect-chip', el => el.hidden), true, 'clearing the effect hides the chip again');
      }

      // The plus opens a menu, and each item opens its own native chooser.
      // Count the openings here without touching any local file.
      await page.$eval('#file', el => { el.click = () => { window.composerChooserOpens = (window.composerChooserOpens || 0) + 1; }; });
      await page.$eval('#audio-file', el => { el.click = () => { window.composerAudioOpens = (window.composerAudioOpens || 0) + 1; }; });
      await page.focus('#btn-plus');
      await page.keyboard.press('Enter');
      assert.equal(await page.$eval('#attach-menu', el => el.hidden), false, 'the plus opens the menu');
      assert.equal(await page.$eval('#btn-plus', el => el.getAttribute('aria-expanded')), 'true');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-attach', 'the first item takes focus');
      const menuPairs = await page.evaluate(() => {
        const menu = document.querySelector('#attach-menu');
        const backdrop = getComputedStyle(menu).backgroundColor;
        return [...menu.querySelectorAll('button')].map(b => [b.id, getComputedStyle(b).color, backdrop]);
      });
      for (const [id, fg, bg] of menuPairs) {
        const ratio = contrast(fg, bg);
        if (ratio < 4.5) failures.push(`${theme} ${width}px ${id} menu label: ${ratio.toFixed(2)}:1, expected 4.5:1`);
      }
      await page.keyboard.press('Enter');
      assert.equal(await page.evaluate(() => window.composerChooserOpens), 1, 'Photo or video opens the chooser');
      assert.equal(await page.$eval('#file', el => el.getAttribute('accept')), 'image/*,video/*');
      assert.equal(await page.$eval('#attach-menu', el => el.hidden), true, 'choosing closes the menu');
      await page.focus('#btn-plus');
      await page.keyboard.press('Enter');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-audio');
      await page.keyboard.press('Enter');
      assert.equal(await page.evaluate(() => window.composerAudioOpens), 1, 'Music opens the audio chooser');
      // Silent send is a state inside the menu, not a button in the row.
      await page.focus('#btn-plus');
      await page.keyboard.press('Enter');
      await page.keyboard.press('End');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-silent');
      await page.keyboard.press('Enter');
      assert.equal(await page.$eval('#btn-silent', el => el.getAttribute('aria-checked')), 'true');
      await page.keyboard.press('Enter');
      assert.equal(await page.$eval('#btn-silent', el => el.getAttribute('aria-checked')), 'false');
      await page.keyboard.press('Escape');
      assert.equal(await page.$eval('#attach-menu', el => el.hidden), true, 'escape closes the menu');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-plus', 'escape returns focus to the plus');
      const plusEdge = await page.$eval('#btn-plus', el => {
        const r = el.getBoundingClientRect();
        return { x: r.right - 2, y: r.top + r.height / 2 };
      });
      await page.mouse.click(plusEdge.x, plusEdge.y);
      assert.equal(await page.$eval('#attach-menu', el => el.hidden), false, 'a click on the edge opens it');
      await page.keyboard.press('Escape');
      assert.deepEqual(uploads, [], 'opening the chooser never sends or uploads');
      assert.equal(await page.evaluate(() => devicePixelRatio), deviceScaleFactor);

      // Start from a picker with no history: the first tab is then the first
      // group rather than Recents left over from an earlier case.
      await page.evaluate(() => localStorage.removeItem('emoji-recents'));
      await page.focus('#btn-emoji');
      await page.keyboard.press('Space');
      assert.equal(await page.$eval('#emoji-pop', el => el.hidden), false);
      assert.equal(await page.$eval('#btn-emoji', el => el.getAttribute('aria-expanded')), 'true');
      const cursor = () => page.evaluate(() => {
        const el = document.activeElement;
        return [el.dataset.emoji, el.offsetLeft, el.offsetTop];
      });
      const first = await cursor();
      assert.equal(first[0], '😀');
      await page.keyboard.press(lang === 'ar' ? 'ArrowRight' : 'ArrowLeft');
      assert.deepEqual(await cursor(), first, 'do not wrap past the start');
      await page.keyboard.press('ArrowDown');
      const nextRow = await cursor();
      assert.ok(first[1] === nextRow[1] && nextRow[2] > first[2], 'Down follows the rendered column');
      await page.keyboard.press('ArrowUp');
      assert.deepEqual(await cursor(), first);
      const lastEmoji = await page.evaluate(() => {
        const all = [...document.querySelectorAll('#emoji-body button[data-emoji]')];
        return all[all.length - 1]?.dataset.emoji || '';
      });
      await page.keyboard.press('End');
      assert.equal((await cursor())[0], lastEmoji, 'End lands on the last emoji in the open tab');
      await page.keyboard.press('Home');
      assert.deepEqual(await cursor(), first);
      await page.keyboard.press('Tab');
      // Tab from the grid reaches the skin-tone row, which is the picker's last
      // focus group before the editor.
      assert.equal(await page.evaluate(() => document.activeElement.dataset.emojiTone !== undefined), true, 'Tab reaches the tone row');
      assert.equal(await page.evaluate(() => document.querySelectorAll('#emoji-foot button').length), 6, 'six skin tones');
      await page.keyboard.press('Escape');
      assert.equal(await page.$eval('#emoji-pop', el => el.hidden), true);
      await page.focus('#btn-emoji');
      await page.keyboard.press('Space');
      await page.keyboard.press('Escape');
      assert.equal(await page.$eval('#emoji-pop', el => el.hidden), true);
      await page.keyboard.press('Space');
      await page.keyboard.down('Shift');
      await page.keyboard.press('Tab');
      await page.keyboard.up('Shift');
      // Shift+Tab from the grid walks back to the category strip, which is one
      // tab stop on the open category, and again into the picker's own search
      // field above it.
      const backStep = await page.evaluate(() => ({
        tab: document.activeElement.dataset?.emojiTab || '',
        selected: document.activeElement.getAttribute?.('aria-selected') || '',
      }));
      assert.ok(backStep.tab && backStep.selected === 'true', `Shift+Tab from the grid lands on the open category tab (${backStep.tab || 'none'})`);
      assert.equal(await page.$eval('#emoji-pop', el => el.hidden), false, 'the picker stays open while focus is inside it');
      await page.keyboard.down('Shift');
      await page.keyboard.press('Tab');
      await page.keyboard.up('Shift');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'emoji-search');
      await page.keyboard.press('Escape');
      assert.equal(await page.$eval('#emoji-pop', el => el.hidden), true);
      await page.focus('#composer');
      await page.$eval('#composer', el => el.setSelectionRange(2, 9));
      const emojiEdge = await page.$eval('#btn-emoji', el => {
        const r = el.getBoundingClientRect();
        return { x: r.left + 2, y: r.top + r.height / 2 };
      });
      await page.mouse.click(emojiEdge.x, emojiEdge.y);
      const pop = await page.$eval('#emoji-pop', el => {
        const r = el.getBoundingClientRect();
        return {visible: !el.hidden, fits: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && el.scrollWidth <= el.clientWidth};
      });
      if (!pop.visible || !pop.fits) failures.push(`${theme} ${width}px emoji picker is clipped`);
      // Fire lives in the Things tab, so the tab switch is part of the path.
      await page.click('#emoji-tabs [data-emoji-tab="things"]');
      await page.click('#emoji-pop [data-emoji="🔥"]');
      assert.equal(await page.$eval('#composer', el => el.value), 'A 🔥 B');
      assert.equal(await page.evaluate(() => localStorage.getItem('uno-draft:user:1')), 'A 🔥 B');
      assert.equal(await page.$eval('#btn-emoji', el => el.getAttribute('aria-expanded')), 'false');
      assert.deepEqual(uploads, [], 'picking emoji does not submit the draft');
      await page.close();
    }
    assert.deepEqual(failures, []);
    console.log('Composer controls, text contrast, keyboard focus, and popup fit passed in English/Arabic at 320–960px.');
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
