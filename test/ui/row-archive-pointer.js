// The archive button beside every chat row is a one-click action, not furniture.
// It is out of the way until the row is hovered or focused, and it stays out for
// good on a touch screen, where a finger cannot hover.
//
// Headless Chrome can report a mouse on Windows and no pointer on Linux.
// Both must leave the preview room at rest. Exercise touch separately.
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
    // 1. Desktop with or without hover support.
    {
      const page = await browser.newPage();
      page.setDefaultTimeout(7000);
      const errors = [];
      page.on('pageerror', err => errors.push(err.message));
      await page.goto(URL, { waitUntil: 'networkidle2' });
      await page.waitForSelector(BUTTON);
      assert.equal(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), false,
        'the desktop case needs a non-touch pointer');
      const preview = () => page.$eval(BUTTON, button => {
        const row = button.closest('.row');
        const rect = selector => row.querySelector(selector).getBoundingClientRect();
        return { width: rect('.row-preview').width, dateBottom: rect('.row-time').bottom,
          previewTop: rect('.row-preview').top, height: row.offsetHeight };
      });
      const idle = await preview();
      assert.ok(idle.dateBottom <= idle.previewTop, 'the date leaves the second line for the preview');
      const rest = await page.evaluate((sel) => getComputedStyle(document.querySelector(sel)).opacity, BUTTON);
      assert.equal(Number(rest), 0, `desktop: the button sits at opacity ${rest} before the row is touched`);

      const row = await page.$('.row');
      const box = await row.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await new Promise(r => setTimeout(r, 250));
      const hovered = await page.evaluate((sel) => getComputedStyle(document.querySelector(sel)).opacity, BUTTON);
      assert.equal(Number(hovered), 1, `desktop: the button sits at opacity ${hovered} on a hovered row`);

      await page.mouse.move(0, 0);
      await page.evaluate((sel) => document.querySelector(sel).focus(), BUTTON);
      await new Promise(r => setTimeout(r, 250));
      const focused = await page.evaluate((sel) => getComputedStyle(document.querySelector(sel)).opacity, BUTTON);
      assert.equal(Number(focused), 1, 'desktop: the button is invisible when it has keyboard focus');

      assert.deepEqual(errors, [], 'desktop: page errors');
      const active = await preview();
      assert.ok(active.width < idle.width, 'a hidden archive button reserves no preview space');
      assert.equal(active.height, idle.height, 'showing the archive button does not move other rows');
      results.push('desktop hover and focus expose the action without shifting the list');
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
