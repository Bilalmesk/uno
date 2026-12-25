const puppeteer = require('puppeteer-core');

// Storage names the media the core fetched, and the one action there frees
// exactly those files. The confirm is the guard: dismissing it must leave the
// cache alone, and only accepting it may clear the count.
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
  const dialogs = [];
  let answer = false;
  page.on('dialog', async (d) => { dialogs.push(d.message()); await (answer ? d.accept() : d.dismiss()); });
  await page.goto(URL, { waitUntil: 'networkidle2' });
  await page.waitForSelector('.msg');

  await page.click('#btn-settings');
  await page.click('#settings-tab-storage');
  await page.waitForSelector('#storage-media', { visible: true });
  await new Promise((r) => setTimeout(r, 500));

  const readout = () => page.$eval('#storage-media', (e) => e.textContent.trim());
  const disabled = () => page.$eval('#storage-media-clear', (e) => e.disabled);
  const status = () => page.$eval('#storage-media-status', (e) => e.textContent.trim());

  const first = await readout();
  check('Storage names the cached media it measured', /37/.test(first) && /MB|KB|GB/.test(first), first);
  check('the clear button is offered when there is something to clear', (await disabled()) === false);
  const hint = await page.$eval('#storage-media-hint', (e) => e.textContent.trim());
  check('the hint says nothing in Telegram changes and a message refetches',
    /nothing in Telegram changes/.test(hint) && /fetches it again/.test(hint), hint.slice(0, 120));

  // Dismissing the confirm leaves everything where it was.
  answer = false;
  await page.click('#storage-media-clear');
  await new Promise((r) => setTimeout(r, 400));
  check('the confirm names what is kept', /files you saved are not affected/.test(dialogs[0] || ''), (dialogs[0] || '').slice(0, 120));
  check('dismissing the confirm clears nothing', (await readout()) === first && (await disabled()) === false, await readout());
  check('nothing is reported as cleared after a dismissal', (await status()) === '', await status());

  // Accepting it clears, and the panel says so.
  answer = true;
  await page.click('#storage-media-clear');
  await new Promise((r) => setTimeout(r, 600));
  const after = await readout();
  check('accepting the confirm clears the count', after === 'Nothing cached yet', after);
  check('the button goes away once there is nothing to clear', (await disabled()) === true);
  check('the panel says the media was cleared', (await status()) === 'Cached media cleared.', await status());

  await page.screenshot({ path: require('node:path').join(require('node:os').tmpdir(), 'storage-clear.png') });
  await browser.close();

  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ` [${r.detail}]` : ''}`);
  console.log(`${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
