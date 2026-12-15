const puppeteer = require('puppeteer-core');

// The privacy extras are off until chosen, say what they break in the setting
// itself, and what is chosen is what the core is told.
const SHOT_DIR = process.env.SHOT_DIR || '/downloads';
const URL = process.argv[2] || 'http://127.0.0.1:8910/#peer=user:1';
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
  await page.goto(URL, { waitUntil: 'networkidle2' });
  await page.waitForSelector('.msg');
  await page.click('#btn-settings');
  await page.click('#settings-tab-privacy');
  await page.waitForSelector('#ghost-read', { visible: true });
  await new Promise((r) => setTimeout(r, 300));

  const boxes = () => page.evaluate(() => ['#ghost-online', '#ghost-read', '#ghost-typing'].map((s) => document.querySelector(s).checked));
  const core = () => page.evaluate(async () => (await fetch('/api/ghost')).json());

  check('all three are off by default', (await boxes()).every((b) => b === false), JSON.stringify(await boxes()));
  const warning = await page.$eval('#extras-warning', (e) => e.textContent.replace(/\s+/g, ' '));
  check('the warning names the terms and section 1.4', /api\/terms/.test(warning) && /1\.4/.test(warning), warning.slice(0, 120));
  check('the warning says the account can be limited or banned and the risk is the user\'s', /ban/.test(warning) && /risk is yours/.test(warning), warning.slice(-120));
  const limits = await page.evaluate(() => ['ghost-online', 'ghost-read', 'ghost-typing']
    .map((id) => document.querySelector(`label[for="${id}"] em`)?.textContent.replace(/\s+/g, ' ') || ''));
  check('each switch says what it cannot do', limits.length === 3 && /cannot stop/.test(limits[0]) && /unread on your other devices/.test(limits[1]) && /Nothing else/.test(limits[2]), limits.join(' | ').slice(0, 200));

  await page.click('#ghost-read');
  await new Promise((r) => setTimeout(r, 300));
  const after = await core();
  check('turning one on tells the core exactly that one', after.hide_read === true && after.hide_online === false && after.hide_typing === false, JSON.stringify(after));

  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForSelector('.msg');
  await page.click('#btn-settings');
  await page.click('#settings-tab-privacy');
  await page.waitForSelector('#ghost-read', { visible: true });
  await new Promise((r) => setTimeout(r, 300));
  check('the choice is still there after a reload', JSON.stringify(await boxes()) === JSON.stringify([false, true, false]), JSON.stringify(await boxes()));
  await page.screenshot({ path: `${SHOT_DIR}/ghost-settings.png` });

  await page.click('#ghost-read');
  await new Promise((r) => setTimeout(r, 300));
  check('turning it off again is just as direct', (await core()).hide_read === false);

  await browser.close();
  let failed = 0;
  for (const r of results) { console.log((r.ok ? 'PASS  ' : 'FAIL  ') + r.name + (r.ok ? '' : '  -> ' + r.detail)); if (!r.ok) failed++; }
  console.log(`${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
