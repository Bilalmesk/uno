const puppeteer = require('puppeteer-core');

// Screenshots land beside the run, wherever it is: a CI runner has no
// /downloads, and a harness that cannot save a picture is not a failing app.
const SHOT_DIR = process.env.SHOT_DIR || '/downloads';

// A message must not be able to run code in the app's own origin. Both fixtures
// carry hostile link entities; neither may reach the DOM as a link, and the CSP
// must be in the served document.
const URL = process.argv[2] || 'http://127.0.0.1:8844/#peer=user:1';
const results = [];
function check(name, ok, detail) { results.push({ name, ok, detail: detail || '' }); }

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'],
    defaultViewport: { width: 1280, height: 900 },
  });
  const page = await browser.newPage();
  let dialog = false;
  page.on('dialog', async (d) => { dialog = true; await d.dismiss(); });
  await page.goto(URL, { waitUntil: 'networkidle2' });
  await page.waitForSelector('.msg');

  const csp = await page.$eval('meta[http-equiv="Content-Security-Policy"]', (el) => el.content).catch(() => '');
  check('the document carries a content security policy', /script-src 'self'/.test(csp), csp.slice(0, 80));

  const hrefs = await page.$$eval('.msg a', (as) => as.map((a) => a.getAttribute('href') || ''));
  const bad = hrefs.filter((h) => /^\s*(javascript|data|file|vbscript):/i.test(h));
  check('no message produced a dangerous href', bad.length === 0, bad.join(' | '));
  check('the ordinary https link still works', hrefs.some((h) => h.startsWith('https://example.com/')), hrefs.join(' | '));

  // Click the hostile text and make sure nothing ran.
  const hostile = await page.$('.msg[data-id="409"] .bubble');
  if (hostile) await hostile.click();
  await new Promise((r) => setTimeout(r, 300));
  check('clicking the hostile text runs no script', !dialog);
  check('the app is still alive', (await page.$$('.msg')).length > 0);
  await page.screenshot({ path: SHOT_DIR + '/links-safety.png' });

  await browser.close();
  let failed = 0;
  for (const r of results) { if (!r.ok) failed++; console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  [' + r.detail + ']' : ''}`); }
  console.log(`${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
