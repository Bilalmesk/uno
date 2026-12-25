// A chat where this account cannot post draws no composer: the bar says why
// instead of offering a field that would fail at Send. The three cases that
// matter are the two extremes and the middle one - a channel whose rights never
// arrived must keep its composer, because Telegram sends channel objects with
// no rights at all in a dialog list and treating that as a no would take the
// field away from a channel the account administers.
//
//   node test/ui/channel-composer.js http://127.0.0.1:8901/#peer=channel:901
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
    // A hash-only change does not reload the page, and the chat switch it
    // triggers is a different path from opening a chat cold. Each case here is
    // the cold one, so the page is reloaded rather than trusted to re-render.
    const open = async (peer) => {
      await page.goto(`${base}#peer=${peer}`, { waitUntil: 'networkidle2' });
      await page.reload({ waitUntil: 'networkidle2' });
      await page.waitForSelector('#chat-title');
      await page.waitForFunction(() => (document.querySelector('#chat-title')?.textContent || '').trim() !== '');
    };
    const read = () => page.evaluate(() => {
      const composer = document.querySelector('.composer');
      const bar = document.querySelector('#channel-join');
      return {
        composerShown: !!composer && getComputedStyle(composer).display !== 'none',
        barShown: !!bar && !bar.hidden,
        label: (document.querySelector('#channel-join-label')?.textContent || '').trim(),
        status: (document.querySelector('#channel-join-status')?.textContent || '').trim(),
        joinShown: !!document.querySelector('#channel-join-btn') && !document.querySelector('#channel-join-btn').hidden,
        title: (document.querySelector('#chat-title')?.textContent || '').trim(),
      };
    });

    await open('channel:901');
    let v = await read();
    assert.equal(v.composerShown, false, 'a channel the account cannot post in draws no composer');
    assert.equal(v.barShown, true, 'the bar takes its place');
    assert.equal(v.label, 'You cannot post in this channel', 'the bar names the reason');
    assert.equal(v.status, 'Only admins can post here.', 'the bar says who can');
    assert.equal(v.joinShown, false, 'there is no join button for a channel already subscribed to');

    await open('channel:902');
    v = await read();
    assert.equal(v.composerShown, true, 'a group the account may post in keeps its composer');
    assert.equal(v.barShown, false, 'no bar where posting works');

    await open('channel:903');
    v = await read();
    assert.equal(v.composerShown, true, 'a channel whose rights never arrived keeps its composer');
    assert.equal(v.barShown, false, 'and shows no bar');

    // A hidden composer must not eat a draft. Type into the group that can
    // post, switch to the channel that cannot, and come back: the text is
    // still there, and so is the composer.
    await page.evaluate(() => localStorage.setItem('uno-lang', 'en'));
    await open('channel:902');
    await page.click('#composer');
    await page.type('#composer', 'half written thought');
    await page.evaluate(async () => { await openPeer('channel:901'); });
    await page.waitForFunction(() => (document.querySelector('#chat-title')?.textContent || '').trim() !== '');
    const hidden = await read();
    assert.equal(hidden.composerShown, false, 'the draft does not bring the composer back');
    await page.evaluate(async () => { await openPeer('channel:902'); });
    await page.waitForFunction(() => (document.querySelector('#chat-title')?.textContent || '').trim() !== '');
    const kept = await page.evaluate(() => ({
      draft: document.querySelector('#composer')?.value || '',
      shown: getComputedStyle(document.querySelector('.composer')).display !== 'none',
    }));
    assert.equal(kept.draft, 'half written thought', 'the draft survives a visit to a channel that cannot post');
    assert.equal(kept.shown, true, 'and the composer is back with it');

    await page.evaluate(() => localStorage.setItem('uno-lang', 'ar'));
    await open('channel:901');
    v = await read();
    assert.equal(v.composerShown, false, 'the Arabic page hides the composer too');
    assert.equal(v.label, 'لا يمكنك النشر في هذه القناة', 'the bar reads in Arabic');
    console.log('ok channel-composer');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exit(1); });
