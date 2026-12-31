// Check actual rendered chat and composer menus against their shared visual
// vocabulary, with the real interface locale selected before boot. The
// dimensions are desktop menu requirements, not a touch-target rule. The
// attachment music drawing is separate from its SVG box and keeps the
// existing audio-send.js floor. Wide/narrow and short logical viewports also
// verify that consistent styling does not clip the popovers.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

const CHAT_MENU = { radius: '12px', padding: '5px' };
const CHAT_ITEM = { radius: '7px', font: '13px', minHeight: 35, glyph: 17 };
const MUSIC_DRAWING_MIN = 12;

const CONFIGS = [
  { name: 'wide-en', width: 960, height: 600, lang: 'en', dpr: 1 },
  { name: 'wide-ar', width: 960, height: 600, lang: 'ar', dpr: 1 },
  { name: 'short-en', width: 768, height: 480, lang: 'en', dpr: 1.25 },
  { name: 'short-ar', width: 768, height: 480, lang: 'ar', dpr: 1.25 },
  { name: 'narrow-en', width: 480, height: 640, lang: 'en', dpr: 1.25 },
  { name: 'narrow-ar', width: 480, height: 640, lang: 'ar', dpr: 1.25 },
  { name: 'tiny-en', width: 390, height: 460, lang: 'en', dpr: 1.25 },
  { name: 'tiny-ar', width: 390, height: 460, lang: 'ar', dpr: 1.25 },
];
const LABELS = {
  en: ['Photo or video', 'File', 'Music', 'Schedule message', 'Send without sound'],
  ar: ['صورة أو فيديو', 'ملف', 'موسيقى', 'جدولة رسالة', 'أرسل دون صوت'],
};

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox'],
  });
  const failures = [];
  try {
    for (const cfg of CONFIGS) {
      const page = await browser.newPage();
      const base = (process.argv[2] || 'http://127.0.0.1:8902/#peer=user:1').split('#')[0];
      await page.setViewport({ width: cfg.width, height: cfg.height, deviceScaleFactor: cfg.dpr });
      await page.evaluateOnNewDocument(lang => {
        localStorage.setItem('uno-lang', lang);
      }, cfg.lang);
      // Open the visible chat list first even in single-pane narrow layouts.
      await page.goto(base, { waitUntil: 'networkidle2' });
      await page.waitForSelector('#chatlist .row[data-peer="chat:3"]', { visible: true });
      assert.equal(await page.$eval('html', node => node.dir), cfg.lang === 'ar' ? 'rtl' : 'ltr', `${cfg.name}: direction`);
      assert.equal(await page.$eval('html', node => node.lang), cfg.lang, `${cfg.name}: actual boot locale`);
      assert.equal(await page.evaluate(() => devicePixelRatio), cfg.dpr);

      const style = (selector, pseudo = null) => page.evaluate((sel, ps) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const cs = getComputedStyle(el, ps);
        const r = el.getBoundingClientRect();
        return {
          radius: cs.borderRadius,
          padding: cs.padding,
          font: cs.fontSize,
          width: Math.round(r.width),
          height: Math.round(r.height),
          left: Math.round(r.left),
          right: Math.round(r.right),
          top: Math.round(r.top),
          bottom: Math.round(r.bottom),
        };
      }, selector, pseudo);

      const measureRows = selector => page.$$eval(selector, nodes => nodes.map(node => {
        const cs = getComputedStyle(node);
        const r = node.getBoundingClientRect();
        const glyph = node.querySelector('svg');
        const drawing = glyph?.getBBox(), glyphRect = glyph?.getBoundingClientRect();
        // A chat item may use direct text instead of a span. Its glyph/size
        // is still measured, while attachment spans are checked separately.
        const label = node.querySelector('span');
        const labelRect = label?.getBoundingClientRect();
        return {
          id: node.id,
          label: node.textContent.trim(),
          radius: cs.borderRadius,
          font: cs.fontSize,
          height: r.height,
          glyph: glyphRect ? [glyphRect.width, glyphRect.height] : null,
          drawing: drawing && glyphRect ? [drawing.width * glyphRect.width / glyph.viewBox.baseVal.width,
            drawing.height * glyphRect.height / glyph.viewBox.baseVal.height] : null,
          labelFits: labelRect && labelRect.left >= r.left && labelRect.right <= r.right &&
            labelRect.top >= r.top && labelRect.bottom <= r.bottom && label.scrollWidth <= label.clientWidth + 1,
          glyphSide: glyphRect && labelRect && (glyphRect.left < labelRect.left ? 'left' : 'right'),
        };
      }));
      const fits = (popup, name) => {
        assert.ok(popup.left >= 0 && popup.right <= cfg.width && popup.top >= 0 && popup.bottom <= cfg.height,
          `${cfg.name}: ${name} fits viewport ${JSON.stringify(popup)}`);
      };
      const checkRow = (row, name) => {
        assert.equal(row.radius, CHAT_ITEM.radius, `${cfg.name}: ${name} row radius`);
        assert.equal(row.font, CHAT_ITEM.font, `${cfg.name}: ${name} row font`);
        assert.ok(row.height >= CHAT_ITEM.minHeight, `${cfg.name}: ${name} row floor ${row.height}`);
        assert.deepEqual(row.glyph, [CHAT_ITEM.glyph, CHAT_ITEM.glyph], `${cfg.name}: ${name} icon box`);
      };

      // The actual chat menu is the rendered reference, not just a constant
      // copied from its CSS. No menu action is executed.
      await page.click('#chatlist .row[data-peer="chat:3"]', { button: 'right' });
      await page.waitForSelector('#chat-row-menu:not([hidden])', { visible: true });
      const chatMenu = await style('#chat-row-menu');
      const chatRows = await measureRows('#chat-row-menu [role=menuitem]');
      assert.ok(chatRows.length >= 4, `${cfg.name}: rendered chat menu rows`);
      assert.equal(chatMenu.radius, CHAT_MENU.radius);
      assert.equal(chatMenu.padding, CHAT_MENU.padding);
      chatRows.forEach(row => checkRow(row, 'chat'));
      fits(chatMenu, 'chat');
      assert.ok(chatRows.some(row => row.label === (cfg.lang === 'ar' ? 'تحديد كمقروءة' : 'Mark as read')),
        `${cfg.name}: rendered chat labels match locale`);
      await page.keyboard.press('Escape');
      await page.waitForSelector('#chat-row-menu', { hidden: true });
      await page.click('#chatlist .row[data-peer="user:1"]');
      await page.waitForSelector('#composer', { visible: true });
      assert.equal(await page.$eval('#btn-plus', node => node.getAttribute('aria-label')), cfg.lang === 'ar' ? 'إرفاق' : 'Attach');

      // Compare the attachment picker with the actual chat reference.
      await page.click('#btn-plus');
      await page.waitForSelector('#attach-menu', { visible: true });
      const menu = await style('#attach-menu');
      assert.equal(menu.radius, chatMenu.radius, `${cfg.name}: shared menu radius`);
      assert.equal(menu.padding, chatMenu.padding, `${cfg.name}: shared menu padding`);
      const items = await measureRows('#attach-menu button');
      assert.deepEqual(items.map(item => item.label), LABELS[cfg.lang], `${cfg.name}: actual localized attachment labels`);
      for (const item of items) {
        checkRow(item, 'attachment');
        assert.equal(item.radius, chatRows[0].radius);
        assert.equal(item.font, chatRows[0].font);
        assert.deepEqual(item.glyph, chatRows[0].glyph);
        assert.equal(item.height, chatRows[0].height, `${cfg.name}: same actual row height`);
        assert.ok(item.labelFits, `${cfg.name}: attachment label fits row`);
        assert.equal(item.glyphSide, cfg.lang === 'ar' ? 'right' : 'left', `${cfg.name}: glyph follows actual reading direction`);
        if (item.id === 'btn-audio') assert.ok(item.drawing && item.drawing.every(v => v >= MUSIC_DRAWING_MIN),
          `${cfg.name}: drawn music glyph preserves current audio contract ${item.drawing}`);
      }
      fits(menu, 'attachment');
      await page.keyboard.press('Escape');
      await page.waitForSelector('#attach-menu', { hidden: true });

      // The emoji picker behind the emoji button.
      await page.click('#btn-emoji');
      await page.waitForSelector('#emoji-pop', { visible: true });
      const emoji = await style('#emoji-pop');
      assert.equal(emoji.radius, chatMenu.radius, `${cfg.name}: emoji picker corner matches the rendered chat menu`);
      fits(emoji, 'emoji');
      assert.ok(emoji.left >= 0 && emoji.right <= cfg.width,
        `${cfg.name}: the emoji picker fits the window (${emoji.left}..${emoji.right} of ${cfg.width})`);
      await page.keyboard.press('Escape');
      await page.waitForSelector('#emoji-pop', { hidden: true });

      // The effect picker shares the corner, on the widths where it is in the row.
      const effectShown = await page.$eval('#btn-effect', node => getComputedStyle(node).display !== 'none');
      assert.equal(effectShown, cfg.width >= 420, `${cfg.name}: effect visibility breakpoint`);
      if (effectShown) {
        await page.click('#btn-effect');
        await page.waitForSelector('#effect-pop', { visible: true });
        const effect = await style('#effect-pop');
        assert.equal(effect.radius, chatMenu.radius, `${cfg.name}: effect picker corner matches rendered chat menu`);
        fits(effect, 'effect');
        assert.ok(effect.left >= 0 && effect.right <= cfg.width,
          `${cfg.name}: the effect picker fits the window (${effect.left}..${effect.right} of ${cfg.width})`);
      }
      console.log(cfg.name, JSON.stringify({ chatRows: chatRows.map(x => ({ height:x.height,glyph:x.glyph })), attachRows: items.map(x => ({ height:x.height,glyph:x.glyph,drawing:x.drawing })), menu, emoji }));
      await page.close();
    }
  } catch (error) {
    failures.push(error.message);
  } finally {
    await browser.close();
  }
  if (failures.length) {
    for (const failure of failures) console.error(`FAIL ${failure}`);
    process.exit(1);
  }
  console.log('composer menus: one language across wide and narrow, English and Arabic');
})();
