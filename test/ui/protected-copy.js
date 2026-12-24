const puppeteer = require('puppeteer-core');

// A protected message may be shown but not copied out. Telegram says which
// messages those are and the core carries the flag to the page, so what this
// checks is the withholding itself: the clipboard actions follow the flag, not
// the message kind. Copy image is back for an ordinary photo and absent on a
// protected one; Copy text is the same; Save image is untouched and still goes
// through the core, which refuses it for a protected message on its own.
//
// This is a check on what our menu offers. It is not a claim that a rendered
// picture cannot be captured another way, which no page can prevent.
const TARGET = process.argv[2] || 'http://127.0.0.1:8951/#peer=user:1';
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
  await page.goto(TARGET, { waitUntil: 'networkidle2' });
  await page.waitForSelector('#messages .msg');

  const row = (id) => `#messages .msg[data-id="${id}"]`;

  async function menuActions(id) {
    await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (el) el.scrollIntoView({ block: 'center' });
    }, row(id));
    await page.hover(row(id));
    await sleep(120);
    const button = await page.$(`${row(id)} .msg-actions [data-act="menu"], ${row(id)} .msg-more`);
    if (!button) return null;
    await button.click();
    try {
      await page.waitForSelector('#message-menu:not([hidden])', { timeout: 5000 });
    } catch (err) {
      return null;
    }
    const actions = await page.evaluate(() => Array.from(document.querySelectorAll('#message-menu [data-message-menu-action]'))
      .map((b) => b.dataset.messageMenuAction));
    await page.keyboard.press('Escape');
    await sleep(150);
    return actions;
  }

  // The hover pill carries Copy text directly; it has to follow the same flag.
  async function pillCopy(id) {
    await page.hover(row(id));
    await sleep(120);
    return page.evaluate((sel) => Boolean(document.querySelector(`${sel} .msg-actions [data-act="copy"]`)), row(id));
  }

  const plain = await menuActions(501);
  check('an ordinary message offers Copy text', Boolean(plain) && plain.includes('copy_text'), JSON.stringify(plain));
  check('an ordinary text message has no Copy image', Boolean(plain) && !plain.includes('copy_image'), JSON.stringify(plain));

  const protectedText = await menuActions(502);
  check('a protected message withholds Copy text', Boolean(protectedText) && !protectedText.includes('copy_text'), JSON.stringify(protectedText));
  check('a protected message withholds Copy image', Boolean(protectedText) && !protectedText.includes('copy_image'), JSON.stringify(protectedText));

  const photo = await menuActions(503);
  check('an ordinary photo offers Copy image', Boolean(photo) && photo.includes('copy_image'), JSON.stringify(photo));
  check('an ordinary photo still offers Save image', Boolean(photo) && photo.includes('save_media'), JSON.stringify(photo));

  const protectedPhoto = await menuActions(504);
  check('a protected photo withholds Copy image', Boolean(protectedPhoto) && !protectedPhoto.includes('copy_image'), JSON.stringify(protectedPhoto));
  check('a protected photo still offers Save image, which the core refuses', Boolean(protectedPhoto) && protectedPhoto.includes('save_media'), JSON.stringify(protectedPhoto));

  check('the pill offers Copy text on an ordinary message', await pillCopy(501));
  check('the pill withholds Copy text on a protected message', !(await pillCopy(502)));

  check('the page logged no errors', errors.length === 0, JSON.stringify(errors.slice(0, 3)));

  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : '  -> ' + r.detail}`);
  await browser.close();
  if (failed.length) { console.log('FAILED: node test/ui/protected-copy.js ' + TARGET); process.exit(1); }
})().catch((err) => { console.error(err); process.exit(1); });
