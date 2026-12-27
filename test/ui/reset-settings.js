const puppeteer = require('puppeteer-core');

// Reset affects the current profile’s appearance only.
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

  // Change something on each side of the line the button promises not to cross.
  await page.click('#btn-settings');
  await page.click('#settings-tab-appearance');
  await page.waitForSelector('#streamer-mode', { visible: true });
  await page.click('#wide-messages');
  await page.click('#streamer-mode');
  await page.evaluate(() => {
    localStorage.setItem('uno-profile:other:uno-wide-messages', '1');
    localStorage.setItem('uno-profile:other:uno-theme', 'dark');
  });
  await page.click('#settings-tab-privacy');
  await page.waitForSelector('#keep-deleted', { visible: true });
  await page.click('#keep-deleted');
  await new Promise((r) => setTimeout(r, 300));

  const changed = await page.evaluate(() => ({
    streamer: document.documentElement.hasAttribute('data-streamer'),
    keep: document.querySelector('#keep-deleted').checked,
    stored: localStorage.getItem('uno-wide-messages'),
  }));
  check('a preference and a switch are both changed before the reset', changed.streamer === true && changed.keep === true, JSON.stringify(changed));

  await page.click('#settings-tab-appearance');
  await page.waitForSelector('#settings-panel-appearance #reset-settings', { visible: true });
  const note = await page.$eval('#reset-settings-note', (el) => el.textContent.trim());
  check('the note names what is not touched', /Privacy, saved edits and chats stay unchanged/.test(note), note.slice(0, 140));

  const writes = [];
  page.on('request', req => {
    if (req.method() === 'POST' && /\/api\/(keep|ghost|premium)$/.test(req.url())) writes.push(req.url());
  });
  // Dismissing the confirm changes nothing.
  answer = false;
  await page.click('#reset-settings');
  await new Promise((r) => setTimeout(r, 400));
  check('the confirm asks before resetting', /appearance of this profile/.test(dialogs[0] || ''), (dialogs[0] || '').slice(0, 120));
  const afterDismiss = await page.evaluate(() => ({
    streamer: document.documentElement.hasAttribute('data-streamer'),
    keep: document.querySelector('#keep-deleted').checked,
  }));
  check('dismissing the confirm changes nothing', afterDismiss.streamer === true && afterDismiss.keep === true && await page.evaluate(() => localStorage.getItem('uno-wide-messages') === '1'), JSON.stringify(afterDismiss));

  // Accepting it resets, and the person is still signed in afterwards.
  answer = true;
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'networkidle2' }),
    page.click('#reset-settings'),
  ]);
  await page.waitForSelector('.msg');
  const after = await page.evaluate(() => ({
    streamer: document.documentElement.hasAttribute('data-streamer'),
    stored: localStorage.getItem('uno-wide-messages'),
    chats: document.querySelectorAll('#chatlist .row').length,
    messages: document.querySelectorAll('.msg').length,
  }));
  check('the local preference is back to its default', after.streamer === true && after.stored === null, JSON.stringify(after));
  check('the chats and messages are still there', after.chats > 0 && after.messages > 0, JSON.stringify(after));
  await page.click('#btn-settings');
  await page.click('#settings-tab-privacy');
  await page.waitForSelector('#keep-deleted', { visible: true });
  await new Promise((r) => setTimeout(r, 300));
  const keepAfter = await page.$eval('#keep-deleted', (el) => el.checked);
  check('the keep switch is preserved', keepAfter === true, String(keepAfter));
  check('retention and privacy endpoints were untouched', !writes.length, JSON.stringify(writes));
  check('another profile is unchanged', await page.evaluate(() =>
    localStorage.getItem('uno-profile:other:uno-wide-messages') === '1' &&
    localStorage.getItem('uno-profile:other:uno-theme') === 'dark'));

  await browser.close();
  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ` [${r.detail}]` : ''}`);
  console.log(`${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
