const puppeteer = require('puppeteer-core');

// Local premium is a badge and a sentence, nothing on the wire. This checks the
// switch, the words that limit it, and that turning it on sends nothing to the
// core except the setting itself.
const TARGET = process.argv[2] || 'http://127.0.0.1:8915/#peer=user:1';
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
  const posts = [];
  page.on('request', (r) => { if (r.method() === 'POST') posts.push(new URL(r.url()).pathname); });
  await page.goto(TARGET, { waitUntil: 'networkidle2' });
  await page.waitForSelector('.msg');

  check('the badge is not drawn before it is chosen', await page.$eval('#premium-chip', (e) => e.hidden));

  await page.click('#btn-settings');

  await page.click('#settings-tab-privacy');
  await page.waitForSelector('#premium-look', { visible: true });
  await new Promise((r) => setTimeout(r, 300));
  check('the switch is off by default', (await page.$eval('#premium-look', (e) => e.checked)) === false);

  const limit = await page.$eval('label[for="premium-look"] em', (e) => e.textContent.replace(/\s+/g, ' '));
  check('it says nothing is sent to Telegram', /nothing is sent to Telegram/i.test(limit), limit.slice(0, 120));
  check('it says the cosmetic switch does not change upload limits or speed', /does not change your Telegram subscription, upload limits, download speed/i.test(limit), limit.slice(0, 160));
  check('the cosmetic switch does not change access to Premium media and stickers', /or access to Premium media and stickers/i.test(limit), limit.slice(0, 200));
  check('it names the terms section that forbids presenting a client as premium', /1\.4/.test(limit) && /api\/terms/i.test(limit), limit.slice(-160));

  posts.length = 0;
  await page.click('#premium-look');
  await new Promise((r) => setTimeout(r, 350));
  check('turning it on tells the core exactly one thing', JSON.stringify(posts) === JSON.stringify(['/api/premium']), JSON.stringify(posts));
  const core = await page.evaluate(async () => (await fetch('/api/premium')).json());
  check('the core has it on', core.enabled === true, JSON.stringify(core));
  check('the badge appears', await page.$eval('#premium-chip', (e) => !e.hidden));

  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForSelector('.msg');
  check('the badge is still there after a reload', await page.$eval('#premium-chip', (e) => !e.hidden));

  await browser.close();
  let failed = 0;
  for (const r of results) { console.log((r.ok ? 'PASS  ' : 'FAIL  ') + r.name + (r.ok ? '' : '  -> ' + r.detail)); if (!r.ok) failed++; }
  console.log(`${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
