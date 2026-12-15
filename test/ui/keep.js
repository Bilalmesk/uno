const puppeteer = require('puppeteer-core');

// Keeping deleted messages: the two switches, off by default and honest about
// what they do, and a kept message drawn as deleted rather than as a normal one.
const URL = process.argv[2] || 'http://127.0.0.1:8911/#peer=user:1';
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

  const marked = await page.$$eval('.msg', (els) => els.filter((e) => e.querySelector('.deleted-mark')).length);
  const texts = await page.$$eval('.msg', (els) => els.filter((e) => e.querySelector('.deleted-mark')).map((e) => e.querySelector('.body')?.textContent || ''));
  check('a kept message is drawn as deleted', marked === 1, `marked ${marked}`);
  check('its text is still readable', /forget I said that/.test(texts[0] || ''), (texts[0] || '').slice(0, 60));
  const superseded = await page.$$eval('.superseded', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ')));
  check('the text an edit replaced is shown as superseded', superseded.length === 1 && /the build is up, no hashes yet/.test(superseded[0]), superseded.join(' | ').slice(0, 80));

  await page.click('#btn-settings');

  await page.click('#settings-tab-privacy');
  await page.waitForSelector('#keep-deleted', { visible: true });
  await new Promise((r) => setTimeout(r, 300));
  const boxes = () => page.evaluate(() => [document.querySelector('#keep-deleted').checked, document.querySelector('#keep-edits').checked]);
  check('both keep switches are off by default', (await boxes()).every((b) => b === false), JSON.stringify(await boxes()));

  const limits = await page.$$eval('label[for="keep-deleted"] em, label[for="keep-edits"] em', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ')));
  check('the deleted switch says it is local and never keeps a self-destructing message',
    /local/.test(limits[0] || '') && /self-destruct/.test(limits[0] || ''), (limits[0] || '').slice(0, 140));
  check('the edits switch says only the last version is kept', /last version/.test(limits[1] || ''), (limits[1] || '').slice(0, 120));

  await page.click('#keep-deleted');
  await new Promise((r) => setTimeout(r, 300));
  const core = await page.evaluate(async () => (await fetch('/api/keep')).json());
  check('turning it on tells the core exactly that', core.keep_deleted === true && core.keep_edits === false, JSON.stringify(core));

  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForSelector('.msg');
  await page.click('#btn-settings');
  await page.click('#settings-tab-privacy');
  await page.waitForSelector('#keep-deleted', { visible: true });
  await new Promise((r) => setTimeout(r, 300));
  check('the choice survives a reload', JSON.stringify(await boxes()) === JSON.stringify([true, false]), JSON.stringify(await boxes()));

  await browser.close();
  let failed = 0;
  for (const r of results) { console.log((r.ok ? 'PASS  ' : 'FAIL  ') + r.name + (r.ok ? '' : '  -> ' + r.detail)); if (!r.ok) failed++; }
  console.log(`${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
