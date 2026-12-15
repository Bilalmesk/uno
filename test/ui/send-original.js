const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const puppeteer = require('puppeteer-core');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uno-send-original-'));
  const png = path.join(dir, 'first.png');
  const next = path.join(dir, 'second.png');
  const text = path.join(dir, 'fixture.txt');
  const gif = path.join(dir, 'already-file.gif');
  const bytes = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jB1sAAAAASUVORK5CYII=';
  fs.writeFileSync(png, Buffer.from(bytes, 'base64'));
  fs.copyFileSync(png, next);
  fs.writeFileSync(text, 'synthetic attachment');
  fs.writeFileSync(gif, Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64'));
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'],
  });
  try {
    for (const native of [false, true]) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      await page.setViewport(native ? { width: 340, height: 530 } : { width: 960, height: 600 });
      const multipart = [];
      await page.setRequestInterception(true);
      page.on('request', async request => {
        if (new URL(request.url()).pathname !== '/api/upload') return request.continue();
        multipart.push(await request.fetchPostData());
        return request.respond({status: 200, contentType: 'application/json', body: '{}'});
      });
      await page.evaluateOnNewDocument(native => localStorage.setItem('uno-lang', native ? 'ar' : 'en'), native);
      await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
      async function choose(button, file) {
        const waiting = page.waitForFileChooser();
        await page.click(button);
        await (await waiting).accept([file]);
      }
      async function state() {
        return page.$eval('#attachment-original-option', el => [
          el.hidden, el.querySelector('input').checked,
        ]);
      }
      await choose('#btn-attach', png);
      await page.waitForSelector('#attachment-review[open]');
      assert.deepEqual(await state(), [false, false]);
      await page.click('#attachment-original');
      await choose('#attachment-choose', next);
      assert.deepEqual(await state(), [false, true]);
      await choose('#attachment-choose', text);
      assert.deepEqual(await state(), [true, false]);
      await choose('#attachment-choose', png);
      assert.deepEqual(await state(), [false, false]);
      await page.click('#attachment-original');
      await page.click('#attachment-remove');
      assert.deepEqual(await state(), [true, false]);
      assert.equal(await page.$eval('#attachment-send', el => el.disabled), true);
      await choose('#attachment-choose', gif);
      assert.deepEqual(await state(), [true, false]);
      await choose('#attachment-choose', next);
      assert.deepEqual(await state(), [false, false]);
      await page.click('#attachment-original');
      await page.keyboard.press('Escape');
      await page.waitForSelector('#attachment-review[open]', { hidden: true });
      await choose('#btn-attach', png);
      assert.deepEqual(await state(), [false, false], 'new review resets the choice');
      assert.equal(multipart.length, 0, 'choices and previews never upload');
      if (native) {
        // Switch transport only after boot so all account state still comes
        // from the normal isolated fixture. The actual api() and bridge code
        // handle FormData and generate the JSON payload.
        await page.evaluate(() => {
          window.nativeSends = [];
          window.ipc = { postMessage(raw) {
            const req = JSON.parse(raw);
            if (req.path === '/api/upload-b64') window.nativeSends.push(req);
            queueMicrotask(() => window.__unoReply(req.id, 200, {}, req.account_scope || ''));
          }};
        });
        assert.equal(await page.evaluate(() => window.nativeSends.length), 0);
      }
      await page.click('#attachment-send');
      await page.waitForSelector('#attachment-review[open]', { hidden: true });
      if (native) {
        const requests = await page.evaluate(() => window.nativeSends);
        assert.equal(requests.length, 1);
        assert.equal('send_as_document' in requests[0].body, false);
      } else {
        assert.equal(multipart.length, 1);
        assert.doesNotMatch(multipart[0], /name="send_as_document"/);
      }
      await choose('#btn-attach', next);
      await page.click('#attachment-original');
      await page.type('#attachment-caption', native ? 'تعليق' : 'Original image');
      await page.click('#attachment-send');
      await page.waitForSelector('#attachment-review[open]', { hidden: true });
      if (native) {
        const requests = await page.evaluate(() => window.nativeSends);
        assert.equal(requests.length, 2);
        const { body } = requests[1];
        assert.equal(body.send_as_document, true);
        assert.equal(body.data_b64, bytes);
        assert.equal(body.filename, 'second.png');
        assert.equal(body.peer, 'user:1');
        assert.equal(body.caption, 'تعليق');
        assert.equal(multipart.length, 0);
      } else {
        assert.equal(multipart.length, 2);
        assert.match(multipart[1], /name="send_as_document"\r?\n\r?\n1/);
        assert.match(multipart[1], /name="peer"\r?\n\r?\nuser:1/);
        assert.match(multipart[1], /Original image/);
      }
      await context.close();
    }
    console.log('Send-original opt-in and reset rules passed for multipart and mocked native IPC, with no upload before Send.');
  } finally {
    await browser.close();
    fs.rmSync(dir, {recursive:true, force:true});
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
