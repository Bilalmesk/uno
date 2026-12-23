// Renders the two hover-action shapes side by side for a review: same row, same
// 1440 width, dark and light, English and Arabic.
//
//   node test/ui/pill-variants.js <port> <out dir>
const path = require('path');
const puppeteer = require('puppeteer-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PORT = process.argv[2] || '8931';
const OUT = process.argv[3] || '/tmp/pill';
const W = 1440;
const VARIANTS = ['quiet', 'five'];
const THEMES = [['telegram-dark', 'dark'], ['telegram-light', 'light']];
const DIRS = [['ltr', 'en'], ['rtl', 'ar']];

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'],
    defaultViewport: { width: W, height: 900, deviceScaleFactor: 2 },
  });
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${PORT}/#peer=user:1`, { waitUntil: 'networkidle2' });
  await page.waitForSelector('#messages .msg');
  await sleep(1200);

  for (const variant of VARIANTS) {
    for (const [theme, themeName] of THEMES) {
      for (const [dir, lang] of DIRS) {
        const clip = await page.evaluate(async (variant, theme, dir, lang, W) => {
          document.documentElement.dataset.theme = theme;
          document.documentElement.dir = dir;
          if (typeof LANG !== 'undefined') { LANG = lang; applyLocale(); }
          // The last incoming row with plain text, so the pill sits on a bubble
          // like the one in the crop and the picture is not about an edit line.
          const rows = [...document.querySelectorAll('#messages .msg')]
            .filter((m) => m.querySelector('.bubble') && !m.classList.contains('out'));
          const row = rows[rows.length - 1] || document.querySelector('#messages .msg');
          row.scrollIntoView({ block: 'center' });
          for (const other of document.querySelectorAll('.msg-actions')) other.style.display = 'none';
          const actions = row.querySelector('.msg-actions');
          actions.style.display = 'flex';
          actions.dataset.variant = variant;
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          await new Promise((r) => setTimeout(r, 150));
          const rb = row.getBoundingClientRect();
          // Two rows of context above and the row itself: the pill is the
          // subject, but a pill on nothing is not a review.
          return {
            x: Math.max(0, rb.left - 40), y: Math.max(0, rb.top - 120),
            width: Math.min(W - Math.max(0, rb.left - 40), 760), height: rb.height + 190,
          };
        }, variant, theme, dir, lang, W);
        const file = path.join(OUT, `${variant}-${themeName}-${lang}.png`);
        await page.screenshot({ path: file, clip });
        console.log(file);
      }
    }
  }
  await browser.close();
})();
