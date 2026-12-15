const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'],
  });
  try {
    const page = await browser.newPage();
    await page.goto(process.argv[2], {waitUntil:'networkidle2'});
    await page.waitForSelector('.msg[data-id="402"]');
    const found = await page.evaluate(() => {
      const event = (peer_key, id) => window.__unoEvent('delete', {peer_key, ids:[id]});
      const has = id => state.messages.some(m => m.msg_id === id);
      // Use one fixture message to represent channels with an independent
      // sequence and then the ordinary private-chat sequence.
      state.active = 'channel:9';
      event('', 402);
      const keptChannel = has(402);
      event('channel:8', 402);
      const keptOtherChannel = has(402);
      event('channel:9', 402);
      const removedTargetChannel = !has(402);
      state.active = 'user:1';
      event('', 403);
      return {keptChannel, keptOtherChannel, removedTargetChannel, removedPrivate:!has(403)};
    });
    assert.deepEqual(found, {keptChannel:true,keptOtherChannel:true,removedTargetChannel:true,removedPrivate:true});
    console.log('Delete events preserve same-numbered messages in unrelated channels.');
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
