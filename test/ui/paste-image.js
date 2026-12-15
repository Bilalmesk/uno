const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const url = process.argv[2];
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'],
  });
  try {
    const ctx = await browser.createBrowserContext();
    await ctx.overridePermissions(new URL(url).origin, ['clipboard-read', 'clipboard-sanitized-write']);
    const page = await ctx.newPage();
    const uploads = [];
    await page.setRequestInterception(true);
    page.on('request', r => {
      if (new URL(r.url()).pathname !== '/api/upload') return r.continue();
      uploads.push(r);
      return r.respond({ status:200, contentType:'application/json', body:'{"message":null}' });
    });
    await page.goto(url, { waitUntil:'networkidle2' });
    const keyPaste = async () => {
      await page.keyboard.down('Control');
      await page.keyboard.press('v');
      await page.keyboard.up('Control');
    };
    await page.click('#composer');
    await page.evaluate(() => navigator.clipboard.writeText('Keep this text'));
    await keyPaste();
    await page.waitForFunction(() => document.querySelector('#composer').value === 'Keep this text');
    assert.equal(await page.$eval('#attachment-review', el => el.open), false);
    await page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const context = canvas.getContext('2d');
      context.fillStyle = '#004c99';
      context.fillRect(0, 0, 1, 1);
      const screenshot = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      await navigator.clipboard.write([new ClipboardItem({'image/png': screenshot})]);
    });
    await keyPaste();
    await page.waitForSelector('#attachment-review[open]', {timeout:5000});
    await page.waitForFunction(() => document.querySelector('#attachment-preview img')?.naturalWidth === 1);
    assert.equal(await page.$eval('#attachment-caption', el => el.value), 'Keep this text');
    assert.equal(uploads.length, 0);
    await page.keyboard.press('Escape');
    assert.equal(await page.$eval('#composer', el => el.value), 'Keep this text');
    assert.equal(uploads.length, 0);

    await page.click('#composer');
    await keyPaste();
    await page.waitForSelector('#attachment-review[open]');
    await page.evaluate(() => openPeer('user:2'));
    assert.equal(await page.$eval('#attachment-review', el => el.open), false);
    assert.equal(uploads.length, 0, 'changing chats cancels the reviewed image');

    await page.evaluate(() => openPeer('user:1'));
    await page.click('#composer');
    await keyPaste();
    await page.waitForSelector('#attachment-review[open]');
    await page.click('#attachment-send');
    await page.waitForFunction(() => !document.querySelector('#attachment-review').open);
    assert.equal(uploads.length, 1);
    assert.match(await uploads[0].fetchPostData(), /name="peer"\r\n\r\nuser:1/);
    const drop = (selector, names, type = 'drop') => page.$eval(selector, (el, opts) => {
      const dataTransfer = new DataTransfer();
      for (const name of opts.names) dataTransfer.items.add(new File(['fixture bytes'], name, {type:'text/plain'}));
      const e = new DragEvent(opts.type, {bubbles:true, cancelable:true, dataTransfer});
      el.dispatchEvent(e);
      return e.defaultPrevented;
    }, {names, type});
    const pageURL = page.url();
    assert.equal(await drop('#messages', ['fixture.txt'], 'dragover'), true);
    assert.ok(await page.$eval('#chat-pane', el => el.hasAttribute('data-file-drop')));
    assert.equal(await drop('#messages', ['fixture.txt']), true);
    assert.equal(await page.$eval('#chat-pane', el => el.hasAttribute('data-file-drop')), false);
    await page.waitForSelector('#attachment-review[open]');
    assert.equal(await page.$eval('#attachment-filename', el => el.textContent), 'fixture.txt');
    assert.equal(uploads.length, 1, 'a dropped file is never sent without confirmation');
    await page.keyboard.press('Escape');
    assert.equal(await drop('#messages', ['first.txt','second.txt']), true);
    assert.equal(await page.$eval('#attachment-review', el => el.open), false);
    assert.equal(await drop('#chatlist', ['outside.txt']), true, 'block native file navigation outside the target');
    assert.equal(await page.$eval('#attachment-review', el => el.open), false);
    assert.equal(page.url(), pageURL);
    console.log('Ctrl+V and drag/drop in Chromium: normal text, preview, draft, explicit send, drop cue, navigation prevention and chat scope passed.');
    await ctx.close();
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
