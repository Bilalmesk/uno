const puppeteer = require('puppeteer-core');

// Streamer mode is one setting with three doors: the Appearance switch, the
// sidebar switch and the tray menu. All three must leave the same state behind,
// and the sidebar switch has to report that state rather than guess it.
const URL = process.argv[2] || 'http://127.0.0.1:8931/#peer=user:1';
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

  const state = () => page.evaluate(() => ({
    root: document.documentElement.hasAttribute('data-streamer'),
    sidebar: document.querySelector('#sidebar-streamer')?.getAttribute('aria-checked'),
    appearance: document.querySelector('#streamer-mode')?.checked,
    stored: (() => { try { return localStorage.getItem('uno-streamer-mode'); } catch { return null; } })(),
  }));

  const first = await state();
  check('the sidebar offers the switch', first.sidebar !== null && first.sidebar !== undefined);
  check('it starts off, as the setting does', first.root === false && first.sidebar === 'false' && first.appearance === false, JSON.stringify(first));

  await page.click('#sidebar-streamer');
  const on = await state();
  check('clicking it turns the blur on', on.root === true, JSON.stringify(on));
  check('the switch reports its own state', on.sidebar === 'true');
  check('the Appearance switch follows it', on.appearance === true);
  check('the choice is remembered per profile', on.stored === '1', String(on.stored));

  // The tray reaches the same helper; it must land in the same place.
  const toggled = await page.evaluate(() => window.__unoToggleStreamer());
  const off = await state();
  check('the tray path answers with the state it left', toggled === false, String(toggled));
  check('and it turns the same setting off', off.root === false && off.sidebar === 'false' && off.appearance === false, JSON.stringify(off));

  // A reload reads the stored choice rather than a default.
  await page.click('#sidebar-streamer');
  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForSelector('.msg');
  const after = await state();
  check('the switch survives a reload in the state it was left', after.root === true && after.sidebar === 'true', JSON.stringify(after));

  await page.click('#sidebar-streamer');
  const back = await state();
  check('clicking it again turns it off', back.root === false && back.sidebar === 'false', JSON.stringify(back));

  await browser.close();
  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ` [${r.detail}]` : ''}`);
  console.log(`${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
