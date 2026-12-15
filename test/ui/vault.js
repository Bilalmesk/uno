const puppeteer = require('puppeteer-core');

// The series view has to be exercised, not assumed: it is the one screen that
// reads a channel's captions back and turns them into downloads.
const URL = process.argv[2] || 'http://127.0.0.1:8875/#peer=user:1';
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
  await page.goto(URL, { waitUntil: 'networkidle2' });
  await page.waitForSelector('.msg');
  await sleep(500);

  const btn = await page.$('#btn-vault');
  check('the chat header offers the series view', !!btn);
  if (btn) await btn.click();
  await sleep(700);

  const open = await page.$eval('#vault', (el) => !el.hidden).catch(() => false);
  check('the series panel opens', open);

  const series = await page.$$eval('.vault-series', (els) => els.map((e) => e.dataset.key));
  check('both series render', series.length === 2, JSON.stringify(series));
  const title = await page.$eval('.vault-series h4', (el) => el.textContent.trim()).catch(() => '');
  check('the first series shows its title', /The Sniffer/.test(title), title);

  const seasons = await page.$$eval('.vault-season', (els) => els.length);
  check('its two seasons are listed', seasons === 3, String(seasons));

  const missing = await page.$$eval('.vault-missing', (els) => els.map((e) => e.textContent.trim()));
  check('the hole in the season is named', missing.length === 1 && /E3/.test(missing[0]), JSON.stringify(missing));

  const chips = await page.$$eval('.vault-ep', (els) => els.map((e) => e.textContent.trim()));
  check('episodes show with their quality', chips.length === 6, JSON.stringify(chips));

  // Queue the first episode at 1080p.
  const target = await page.$('.vault-ep[data-quality="1080p"]');
  if (target) await target.click();
  await sleep(600);

  const rows = await page.$$eval('.download-row', (els) => els.map((e) => ({ state: e.dataset.state, name: e.querySelector('.download-name').textContent.trim() })));
  check('queueing an episode puts a row in the download list', rows.length === 1, JSON.stringify(rows));
  check('the row names the episode and its quality', rows.length === 1 && /The Sniffer/.test(rows[0].name) && /1080p/.test(rows[0].name), rows[0] && rows[0].name);

  // Pause it: the row must say paused and offer Resume.
  const pause = await page.$('.download-row [data-act="pause"]');
  if (pause) await pause.click();
  await sleep(500);
  const after = await page.$$eval('.download-row', (els) => els.map((e) => e.dataset.state));
  check('pausing a download is reflected in the list', after[0] === 'paused', JSON.stringify(after));
  const resumeVisible = await page.$eval('.download-row [data-act="resume"]', (el) => !el.hidden).catch(() => false);
  check('a paused row offers resume', resumeVisible);

  const shotDir = process.env.SHOT_DIR || '/downloads';
  await page.screenshot({ path: `${shotDir}/vault.png` });
  check('no page errors', errors.length === 0, errors.join(' | '));

  await browser.close();
  let failed = 0;
  for (const r of results) { if (!r.ok) failed++; console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  [' + r.detail + ']' : ''}`); }
  console.log(`${results.length - failed}/${results.length} passed (vault)`);
  process.exit(failed ? 1 : 0);
})();
