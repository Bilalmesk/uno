// The chat header says how many people are in the group or subscribed to the
// channel, instead of the words "group" and "channel". A channel that never
// said how many is not "0 subscribers": it keeps the word or the username.
//
//   node test/ui/header-count.js http://127.0.0.1:8901/#peer=channel:901
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
    defaultViewport: { width: 1280, height: 800 },
  });
  const page = await browser.newPage();
  const url = process.argv[2];
  const base = url.split('#')[0];
  try {
    const open = async (peer) => {
      await page.goto(`${base}#peer=${peer}`, { waitUntil: 'networkidle2' });
      await page.reload({ waitUntil: 'networkidle2' });
      await page.waitForFunction(() => (document.querySelector('#chat-title')?.textContent || '').trim() !== '');
    };
    const sub = () => page.$eval('#chat-sub', (el) => el.textContent.trim());

    await open('channel:901');
    assert.equal(await sub(), '128,400 subscribers', 'a broadcast channel counts its subscribers');
    await open('channel:902');
    assert.equal(await sub(), '47 members', 'a group counts its members');
    await open('channel:903');
    assert.equal(await sub(), '@telegramtips', 'a channel that never said how many keeps its username');

    // The profile is the freshest word on the count, and the header takes it
    // without asking Telegram again: this channel said nothing in the dialog
    // list, and its profile knows it has 50,000 subscribers.
    await page.click('#btn-peer-profile');
    await page.waitForFunction(() => /50,000/.test((document.querySelector('#chat-sub')?.textContent || '')), { timeout: 5000 });
    assert.equal(await sub(), '50,000 subscribers', 'opening the profile fills in the count the header was missing');
    await page.keyboard.press('Escape');

    await page.evaluate(() => localStorage.setItem('uno-lang', 'ar'));
    await open('channel:901');
    assert.equal(await sub(), '128,400 مشترك', 'the count reads in Arabic');
    await open('channel:902');
    assert.equal(await sub(), '47 عضو');
    console.log('ok header-count');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exit(1); });
