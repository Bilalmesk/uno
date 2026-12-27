// The composer's popups carry the same visual language as every other menu.
//
// They did not. The attach menu was a size of its own - a 14px corner, 6px of
// padding, 38px rows, a 13.5px label, a 20px glyph - beside the chat menu's
// 12px corner, 5px of padding, 35px rows, 13px label and 17px glyph, and the
// emoji and effect popovers were a third corner again (16px). Nothing failed
// when that happened, because no harness looked at a menu's shape. This one
// does: the numbers below are the chat menu's, taken from .chat-row-menu and
// .chat-row-menu [role="menuitem"] in web/static/app.css, so a menu that
// drifts back to a size of its own fails here instead of shipping.
//
// The width, the 48px targets and the popovers' placement are part of the
// contract too: a tidier menu that no longer fits a 480px window, or that
// pushes a button below the tap minimum, is not an improvement.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

const CHAT_MENU = { radius: '12px', padding: '5px' };
const CHAT_ITEM = { radius: '7px', font: '13px', minHeight: 35, glyph: 17 };

const CONFIGS = [
  { name: 'wide-en', width: 960, height: 600, rtl: false },
  { name: 'narrow-en', width: 480, height: 900, rtl: false },
  { name: 'narrow-ar', width: 480, height: 900, rtl: true },
];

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
      await page.setViewport({ width: cfg.width, height: cfg.height });
      await page.goto(process.argv[2] || 'http://127.0.0.1:8902/#peer=user:1', { waitUntil: 'networkidle2' });
      await page.waitForSelector('#composer', { visible: true });
      if (cfg.rtl) {
        await page.evaluate(() => {
          document.documentElement.dir = 'rtl';
          document.documentElement.lang = 'ar';
        });
        await new Promise(r => setTimeout(r, 200));
      }
      assert.equal(await page.$eval('html', node => node.dir), cfg.rtl ? 'rtl' : 'ltr', `${cfg.name}: direction`);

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
        };
      }, selector, pseudo);

      // A tool that is in the row is a target a thumb has to hit. Send is not in
      // this list: it is drawn at 38px in this build and is not this change's to
      // resize, and a harness that demanded 44 of it would fail on main today.
      for (const id of ['#btn-plus', '#btn-emoji', '#btn-sticker']) {
        const box = await style(id);
        assert.ok(box, `${cfg.name}: ${id} is in the row`);
        assert.ok(box.height >= 44 && box.width >= 44,
          `${cfg.name}: ${id} keeps a 44px+ target, got ${box.width}x${box.height}`);
      }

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
        return {
          radius: cs.borderRadius,
          font: cs.fontSize,
          height: Math.round(r.height),
          glyph: glyph ? Math.round(glyph.getBoundingClientRect().width) : null,
        };
      }));
      assert.ok(items.length >= 4, `${cfg.name}: the picker has its four rows, got ${items.length}`);
      for (const item of items) {
        assert.equal(item.radius, CHAT_ITEM.radius, `${cfg.name}: menu row corner matches the chat menu`);
        assert.equal(item.font, CHAT_ITEM.font, `${cfg.name}: menu row label matches the chat menu`);
        assert.ok(item.height >= CHAT_ITEM.minHeight, `${cfg.name}: menu row is at least ${CHAT_ITEM.minHeight}px, got ${item.height}`);
        assert.equal(item.glyph, CHAT_ITEM.glyph, `${cfg.name}: menu row glyph matches the chat menu`);
      }
      assert.ok(menu.left >= 0 && menu.right <= cfg.width,
        `${cfg.name}: the picker fits the window (${menu.left}..${menu.right} of ${cfg.width})`);
      assert.ok(menu.top >= 0, `${cfg.name}: the picker opens below the top of the window`);
      await page.keyboard.press('Escape');
      await new Promise(r => setTimeout(r, 150));

      // The emoji picker behind the emoji button.
      await page.click('#btn-emoji');
      await page.waitForSelector('#emoji-pop', { visible: true });
      const emoji = await style('#emoji-pop');
      assert.equal(emoji.radius, CHAT_MENU.radius, `${cfg.name}: emoji picker corner matches the chat menu`);
      assert.ok(emoji.left >= 0 && emoji.right <= cfg.width,
        `${cfg.name}: the emoji picker fits the window (${emoji.left}..${emoji.right} of ${cfg.width})`);
      await page.keyboard.press('Escape');
      await new Promise(r => setTimeout(r, 150));

      // The effect picker shares the corner, on the widths where it is in the row.
      if (cfg.width >= 480) {
        await page.click('#btn-effect');
        await page.waitForSelector('#effect-pop', { visible: true });
        const effect = await style('#effect-pop');
        assert.equal(effect.radius, CHAT_MENU.radius, `${cfg.name}: effect picker corner matches the chat menu`);
        assert.ok(effect.left >= 0 && effect.right <= cfg.width,
          `${cfg.name}: the effect picker fits the window (${effect.left}..${effect.right} of ${cfg.width})`);
      }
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
