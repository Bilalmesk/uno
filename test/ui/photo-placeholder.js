const puppeteer = require('puppeteer-core');

// A channel photo used to be a grey block until its thumbnail arrived, which on
// a slow connection is long enough to photograph. Telegram ships a stripped
// preview inside the photo itself - a JPEG header and tail with the middle
// missing - and that is what the placeholder paints now: blurred, at the
// photo's own shape, before any request is made.
//
// Two photos in this fixture: one that carries the stripped preview and one
// that does not. The second matters as much as the first, because most of his
// photos will not have one and the honest empty box has to stay for those.
const TARGET = process.argv[2] || 'http://127.0.0.1:8952/#peer=user:1';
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

  // The full thumbnail is held back so the placeholder is what the page shows.
  // Without this the test would race the real picture and prove nothing.
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    const url = request.url();
    if (/\/api\/media-b64\?/.test(url) && /&thumb=1/.test(url) && !/&id=51[12]&thumb=1&blocked=1/.test(url)) {
      request.abort();
      return;
    }
    request.continue();
  });

  await page.goto(TARGET, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#messages .msg');
  await sleep(1200);

  const shape = await page.evaluate(() => {
    const card = (id) => document.querySelector(`#messages .msg[data-id="${id}"] .inline-preview`);
    const blur = (id) => card(id) && card(id).querySelector('.inline-preview-blur');
    const glyph = (id) => card(id) && card(id).querySelector('.inline-preview-glyph');
    const box = (el) => { const r = el.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; };
    const out = {};
    for (const id of ['511', '512']) {
      const c = card(id);
      const b = blur(id);
      const g = glyph(id);
      out[id] = {
        hasCard: Boolean(c),
        hasBlur: Boolean(b),
        blurLoaded: Boolean(b && b.complete && b.naturalWidth > 0),
        blurFilter: b ? getComputedStyle(b).filter : '',
        blurCovers: Boolean(b && b.getBoundingClientRect().width >= (c ? c.getBoundingClientRect().width - 1 : 0)),
        hasBlurClass: Boolean(c && c.classList.contains('has-blur')),
        glyphVisible: Boolean(g && getComputedStyle(g).visibility !== 'hidden'),
        box: c ? box(c) : null,
        ratio: c ? getComputedStyle(c).aspectRatio : '',
        state: c ? c.dataset.state : '',
      };
    }
    return out;
  });

  const withMini = shape['511'];
  const withoutMini = shape['512'];

  check('the photo with a stripped preview paints it', withMini.hasBlur && withMini.blurLoaded, JSON.stringify(withMini));
  check('it is blurred rather than shown as a small picture', /blur\(/.test(withMini.blurFilter), withMini.blurFilter);
  check('it covers the whole placeholder', withMini.blurCovers, JSON.stringify(withMini));
  check('the glyph is not drawn over it', !withMini.glyphVisible, JSON.stringify(withMini));
  check('the placeholder holds the photo\'s own shape, 320 by 200',
    withMini.box && Math.abs((withMini.box.w / withMini.box.h) - (320 / 200)) < 0.03, JSON.stringify(withMini.box));

  check('a photo with no stripped preview keeps the plain placeholder', !withoutMini.hasBlur, JSON.stringify(withoutMini));
  check('and still says it is loading rather than showing nothing',
    withoutMini.glyphVisible || Boolean(withoutMini.state), JSON.stringify(withoutMini));
  check('it holds the same shape, so nothing jumps when the picture lands',
    withoutMini.box && Math.abs((withoutMini.box.w / withoutMini.box.h) - (320 / 200)) < 0.03, JSON.stringify(withoutMini.box));

  check('the page logged no errors', errors.length === 0, JSON.stringify(errors.slice(0, 3)));

  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : '  -> ' + r.detail}`);
  await browser.close();
  if (failed.length) { console.log('FAILED: node test/ui/photo-placeholder.js ' + TARGET); process.exit(1); }
})().catch((err) => { console.error(err); process.exit(1); });
