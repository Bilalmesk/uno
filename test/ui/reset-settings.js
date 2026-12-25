const puppeteer = require('puppeteer-core');

// Reset settings puts this profile's preferences back to their defaults and
// touches nothing else. The confirm is the guard: dismissing it must change
// nothing, and accepting it must leave the person signed in with their chats.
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
  await page.click('#streamer-mode');
  await page.click('#settings-tab-privacy');
  await page.waitForSelector('#keep-deleted', { visible: true });
  await page.click('#keep-deleted');
  await new Promise((r) => setTimeout(r, 300));

  const changed = await page.evaluate(() => ({
    streamer: document.documentElement.hasAttribute('data-streamer'),
    keep: document.querySelector('#keep-deleted').checked,
    stored: localStorage.getItem('uno-streamer-mode'),
  }));
  check('a preference and a switch are both changed before the reset', changed.streamer === true && changed.keep === true, JSON.stringify(changed));

  await page.click('#settings-tab-advanced');
  await page.waitForSelector('#reset-settings', { visible: true });
  const note = await page.$eval('#reset-settings-note', (el) => el.textContent.trim());
  check('the note names what is not touched', /chats, files, drafts and sign-in are not touched/.test(note), note.slice(0, 140));

  // Dismissing the confirm changes nothing.
  answer = false;
  await page.click('#reset-settings');
  await new Promise((r) => setTimeout(r, 400));
  check('the confirm asks before resetting', /back to its default/.test(dialogs[0] || ''), (dialogs[0] || '').slice(0, 120));
  const afterDismiss = await page.evaluate(() => ({
    streamer: document.documentElement.hasAttribute('data-streamer'),
    keep: document.querySelector('#keep-deleted').checked,
  }));
  check('dismissing the confirm changes nothing', afterDismiss.streamer === true && afterDismiss.keep === true, JSON.stringify(afterDismiss));

  // Accepting it resets, and the person is still signed in afterwards.
  answer = true;
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'networkidle2' }),
    page.click('#reset-settings'),
  ]);
  await page.waitForSelector('.msg');
  const after = await page.evaluate(() => ({
    streamer: document.documentElement.hasAttribute('data-streamer'),
    stored: localStorage.getItem('uno-streamer-mode'),
    chats: document.querySelectorAll('#chatlist .row').length,
    messages: document.querySelectorAll('.msg').length,
  }));
  check('the local preference is back to its default', after.streamer === false && after.stored === null, JSON.stringify(after));
  check('the chats and messages are still there', after.chats > 0 && after.messages > 0, JSON.stringify(after));
  await page.click('#btn-settings');
  await page.click('#settings-tab-privacy');
  await page.waitForSelector('#keep-deleted', { visible: true });
  await new Promise((r) => setTimeout(r, 300));
  const keepAfter = await page.$eval('#keep-deleted', (el) => el.checked);
  check('the keep switch is back to its default too', keepAfter === false, String(keepAfter));

  await browser.close();
  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ` [${r.detail}]` : ''}`);
  console.log(`${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
