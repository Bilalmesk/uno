const puppeteer = require('puppeteer-core');

// Screenshots land beside the run, wherever it is: a CI runner has no
// /downloads, and a harness that cannot save a picture is not a failing app.
const SHOT_DIR = process.env.SHOT_DIR || '/downloads';

// The chat must read oldest at the top whatever order the core answers in. The
// real core answers newest-first, which is what hid this bug: the stub used to
// answer oldest-first and the interface looked right in the harness.
const URL = process.argv[2] || 'http://127.0.0.1:8854/#peer=user:1';
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'],
    defaultViewport: { width: 1280, height: 900 },
  });
  const page = await browser.newPage();
  await page.goto(URL, { waitUntil: 'networkidle2' });
  await page.waitForSelector('.msg');
  const ids = await page.$$eval('.msg', (rows) => rows.map((r) => Number(r.dataset.id)));
  const ascending = ids.every((v, i) => i === 0 || v > ids[i - 1]);
  const read = await page.evaluate(() => {
    const div = document.querySelector('.divider.unread');
    const next = div && div.nextElementSibling;
    return next ? Number(next.getAttribute('data-id')) : null;
  });
  const pass = ascending && read === 405;
  console.log(`${pass ? 'PASS' : 'FAIL'}  messages read oldest at the top and the unread divider sits on the first unread  [${ids.join(',')} unread-before ${read}]`);
  await browser.close();
  process.exit(pass ? 0 : 1);
})();
