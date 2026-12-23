// The archive button beside every chat row is a one-click action, not furniture.
// It is out of the way until the row is hovered or focused, and it stays out for
// good on a touch screen, where a finger cannot hover.
//
// The distinction that matters is the pointer, and a browser cannot be asked to
// pretend here: Chrome ignores an emulated `hover` or `pointer` media feature
// (Emulation.setEmulatedMedia leaves both at the launched value, measured), and a
// headless browser always reports no hover because no mouse is attached. So the
// mouse case is checked in the CSS itself - the rule that keeps the button out
// on touch must require a coarse pointer as well as no hover, which is what a
// window with a mouse and no hover fails - and the two states this browser can
// actually be put in are measured: launched (no hover, no pointer) and emulated
// touch (no hover, coarse pointer).
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const URL = process.argv[2] || 'http://127.0.0.1:8951/';
const BUTTON = '.row [data-row-archive]';

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new', args: ['--no-sandbox', '--disable-gpu'],
    defaultViewport: { width: 1280, height: 900 },
  });
  const results = [];
  try {
    // 1. A window with no hover at all and no finger either: a headless browser,
    //    a webview launched without a mouse. This is where the button used to
    //    sit beside every chat.
    {
      const page = await browser.newPage();
      page.setDefaultTimeout(7000);
      const errors = [];
      page.on('pageerror', err => errors.push(err.message));
      await page.goto(URL, { waitUntil: 'networkidle2' });
      await page.waitForSelector(BUTTON);
      const seen = await page.evaluate(() => ({
        hover: matchMedia('(hover: none)').matches,
        coarse: matchMedia('(pointer: coarse)').matches,
      }));
      assert.equal(seen.hover, true, 'this browser no longer reports no hover, so case 1 is not the case it was written for');
      assert.equal(seen.coarse, false, 'this browser now reports a coarse pointer, so case 1 is not the case it was written for');
      const rest = await page.evaluate((sel) => getComputedStyle(document.querySelector(sel)).opacity, BUTTON);
      assert.equal(Number(rest), 0, `no hover and no finger: the button sits at opacity ${rest} before the row is touched`);

      const row = await page.$('.row');
      const box = await row.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await new Promise(r => setTimeout(r, 250));
      const hovered = await page.evaluate((sel) => getComputedStyle(document.querySelector(sel)).opacity, BUTTON);
      assert.equal(Number(hovered), 1, `no hover and no finger: the button sits at opacity ${hovered} on a hovered row`);

      await page.mouse.move(0, 0);
      await page.evaluate((sel) => document.querySelector(sel).focus(), BUTTON);
      await new Promise(r => setTimeout(r, 250));
      const focused = await page.evaluate((sel) => getComputedStyle(document.querySelector(sel)).opacity, BUTTON);
      assert.equal(Number(focused), 1, 'no hover and no finger: the button is invisible when it has keyboard focus');

      assert.deepEqual(errors, [], 'no hover and no finger: page errors');
      results.push('a window with no hover keeps it out of the way');
      await page.close();
    }

    // 2. A touch screen: the button is always there, because a finger cannot
    //    hover to reveal it.
    {
      const page = await browser.newPage();
      page.setDefaultTimeout(7000);
      const errors = [];
      page.on('pageerror', err => errors.push(err.message));
      await page.emulate({
        viewport: { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
      });
      await page.goto(URL, { waitUntil: 'networkidle2' });
      await page.waitForSelector(BUTTON);
      const seen = await page.evaluate(() => ({
        hover: matchMedia('(hover: none)').matches,
        coarse: matchMedia('(pointer: coarse)').matches,
      }));
      assert.equal(seen.hover, true, 'touch emulation did not take: the page still reports hover');
      assert.equal(seen.coarse, true, 'touch emulation did not take: the page does not report a coarse pointer');
      const rest = await page.evaluate((sel) => getComputedStyle(document.querySelector(sel)).opacity, BUTTON);
      assert.equal(Number(rest), 0.85, `a touch screen: the button sits at opacity ${rest} before anything is touched`);
      assert.deepEqual(errors, [], 'a touch screen: page errors');
      results.push('a touch screen always shows it');
      await page.close();
    }

    // 3. The rule the mouse case rests on, read from the stylesheet.
    {
      const css = fs.readFileSync(path.resolve(__dirname, '..', '..', 'web', 'static', 'app.css'), 'utf8');
      const mediaRules = css.match(/@media[^{]*\{[^}]*row-archive[^}]*\}/g) || [];
      assert.ok(mediaRules.length > 0, 'no media rule touches the archive button at all');
      for (const rule of mediaRules) {
        assert.match(rule, /^@media \(hover: none\) and \(pointer: coarse\)/,
          `a media rule reaches the archive button without requiring a coarse pointer: ${rule.split('{')[0].trim()}`);
      }
      results.push('only a coarse pointer gets the always-visible rule');
    }

    console.log(`PASS  the archive button follows the pointer: ${results.join('; ')}`);
  } finally {
    await browser.close();
  }
})();
