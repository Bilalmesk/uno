// Share visual style with chat menus without reducing the tested desktop
// attachment target or drawn music glyph. The SVG box and the drawing inside
// it are different measurements. Boot the real interface locale, not a
// direction-only override, and check short as well as wide popup placement.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

const CHAT_MENU = { radius: '12px', padding: '5px' };
const CHAT_ITEM = { radius: '7px', font: '13px' };
const ATTACH_ITEM = { minHeight: 36, glyph: 20, musicDrawing: 14 };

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
  en: ['Photo or video', 'File', 'Music', 'Send without sound'],
  ar: ['صورة أو فيديو', 'ملف', 'موسيقى', 'أرسل دون صوت'],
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
      await page.setViewport({ width: cfg.width, height: cfg.height, deviceScaleFactor: cfg.dpr });
      await page.evaluateOnNewDocument(lang => {
        localStorage.setItem('uno-lang', lang);
      }, cfg.lang);
      await page.goto(process.argv[2] || 'http://127.0.0.1:8902/#peer=user:1', { waitUntil: 'networkidle2' });
      await page.waitForSelector('#composer', { visible: true });
      assert.equal(await page.$eval('html', node => node.dir), cfg.lang === 'ar' ? 'rtl' : 'ltr', `${cfg.name}: direction`);
      assert.equal(await page.$eval('html', node => node.lang), cfg.lang, `${cfg.name}: actual boot locale`);
      assert.equal(await page.$eval('#btn-plus', node => node.getAttribute('aria-label')), cfg.lang === 'ar' ? 'إرفاق' : 'Attach');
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

      // The attachment picker.
      await page.click('#btn-plus');
      await page.waitForSelector('#attach-menu', { visible: true });
      const menu = await style('#attach-menu');
      assert.equal(menu.radius, CHAT_MENU.radius, `${cfg.name}: attach menu corner matches the chat menu`);
      assert.equal(menu.padding, CHAT_MENU.padding, `${cfg.name}: attach menu padding matches the chat menu`);
      const items = await page.$$eval('#attach-menu button', nodes => nodes.map(node => {
        const cs = getComputedStyle(node);
        const r = node.getBoundingClientRect();
        const glyph = node.querySelector('svg');
        const drawing = glyph?.getBBox(), glyphRect = glyph?.getBoundingClientRect();
        const label = node.querySelector('span');
        const labelRect = label?.getBoundingClientRect();
        return {
          id: node.id,
          label: label?.textContent.trim(),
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
      assert.deepEqual(items.map(item => item.label), LABELS[cfg.lang], `${cfg.name}: actual localized attachment labels`);
      for (const item of items) {
        assert.equal(item.radius, CHAT_ITEM.radius, `${cfg.name}: menu row corner matches the chat menu`);
        assert.equal(item.font, CHAT_ITEM.font, `${cfg.name}: menu row label matches the chat menu`);
        assert.ok(item.height >= ATTACH_ITEM.minHeight, `${cfg.name}: attachment desktop row floor ${item.height}`);
        assert.deepEqual(item.glyph, [ATTACH_ITEM.glyph, ATTACH_ITEM.glyph], `${cfg.name}: attachment icon box`);
        assert.ok(item.labelFits, `${cfg.name}: label fits within attachment row`);
        assert.equal(item.glyphSide, cfg.lang === 'ar' ? 'right' : 'left', `${cfg.name}: glyph follows actual direction`);
        if (item.id === 'btn-audio') assert.ok(item.drawing && item.drawing.every(v => v >= ATTACH_ITEM.musicDrawing),
          `${cfg.name}: actual drawn music glyph ${item.drawing}`);

      }
      assert.ok(menu.left >= 0 && menu.right <= cfg.width,
        `${cfg.name}: the picker fits the window (${menu.left}..${menu.right} of ${cfg.width})`);
      assert.ok(menu.top >= 0 && menu.bottom <= cfg.height, `${cfg.name}: the picker fits vertically`);
      await page.keyboard.press('Escape');
      await new Promise(r => setTimeout(r, 150));

      // The emoji picker behind the emoji button.
      await page.click('#btn-emoji');
      await page.waitForSelector('#emoji-pop', { visible: true });
      const emoji = await style('#emoji-pop');
      assert.equal(emoji.radius, CHAT_MENU.radius, `${cfg.name}: emoji picker corner matches the chat menu`);
      assert.ok(emoji.left >= 0 && emoji.right <= cfg.width,
        `${cfg.name}: the emoji picker fits the window (${emoji.left}..${emoji.right} of ${cfg.width})`);
      assert.ok(emoji.top >= 0 && emoji.bottom <= cfg.height, `${cfg.name}: emoji picker fits vertically`);
      await page.keyboard.press('Escape');
      await new Promise(r => setTimeout(r, 150));

      // The effect picker shares the corner, on the widths where it is in the row.
      const effectShown = await page.$eval('#btn-effect', node => getComputedStyle(node).display !== 'none');
      assert.equal(effectShown, cfg.width >= 420, `${cfg.name}: effect breakpoint unchanged`);
      if (effectShown) {
        await page.click('#btn-effect');
        await page.waitForSelector('#effect-pop', { visible: true });
        const effect = await style('#effect-pop');
        assert.equal(effect.radius, CHAT_MENU.radius, `${cfg.name}: effect picker corner matches the chat menu`);
        assert.ok(effect.left >= 0 && effect.right <= cfg.width,
          `${cfg.name}: the effect picker fits the window (${effect.left}..${effect.right} of ${cfg.width})`);
        assert.ok(effect.top >= 0 && effect.bottom <= cfg.height, `${cfg.name}: effect picker fits vertically`);
      }
      console.log(cfg.name, `attach ${menu.width}x${menu.height}`, JSON.stringify(items.map(item => ({ id: item.id, height: item.height, glyph: item.glyph, drawing: item.drawing }))));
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
