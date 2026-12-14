const puppeteer = require('puppeteer-core');

// A photo in a chat has to render as a photo and open at full size. The stub
// serves a real PNG and a message carrying it, so this is exercised rather than
// assumed.
const URL = process.argv[2] || 'http://127.0.0.1:8874/#peer=user:1';
const SHOT_DIR = process.env.SHOT_DIR || '/downloads';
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
  await page.goto(URL, { waitUntil: 'networkidle2' });
  await page.waitForSelector('.msg');
  await sleep(700);

  // Pictures arrive encoded over the window's pipe, so the page turns them
  // into data URLs: what the image asked for is in data-media, and src is the
  // decoded picture. Both are checked, because a page that only sets src
  // would pass a check that never looked at what it asked for.
  await page.waitForFunction(() => {
    const el = document.querySelector('.bubble img');
    return el && el.naturalWidth > 0;
  }, { timeout: 5000 }).catch(() => {});
  const imgs = await page.$$eval('.bubble img', (els) => els.map((e) => ({ src: e.getAttribute('src'), media: e.dataset.media || '', w: e.naturalWidth })));
  check('a photo renders as an image, not a file card', imgs.length === 1 && imgs[0].w > 0, JSON.stringify(imgs));
  check('the list loads the thumbnail', imgs.length === 1 && /thumb=1/.test(imgs[0].media || ''), imgs[0] && imgs[0].media);
  check('the picture arrives as bytes the page can draw', imgs.length === 1 && /^data:image\//.test(imgs[0].src || ''), imgs[0] && (imgs[0].src || '').slice(0, 30));

  await page.click('.bubble img');
  await sleep(500);
  check('clicking a photo opens the viewer', await page.$eval('#viewer', (el) => !el.hidden));
  const full = await page.$eval('#viewer-img', (el) => el.getAttribute('src') || '');
  check('the viewer asks for the full size, not the thumbnail', full && !/thumb=1/.test(full), full);
  await page.screenshot({ path: `${SHOT_DIR}/viewer.png` });
  await page.keyboard.press('Escape');
  await sleep(300);
  check('escape closes the viewer', await page.$eval('#viewer', (el) => el.hidden));

  await browser.close();
  let failed = 0;
  for (const r of results) { if (!r.ok) failed++; console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  [' + r.detail + ']' : ''}`); }
  console.log(`${results.length - failed}/${results.length} passed (media)`);
  process.exit(failed ? 1 : 0);
})();
