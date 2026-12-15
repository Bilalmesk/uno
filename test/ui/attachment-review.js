const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const puppeteer = require('puppeteer-core');

(async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'uno-attachment-'));
  const file = path.join(temp, 'preview-test.txt');
  fs.writeFileSync(file, 'synthetic attachment');
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const page = await browser.newPage();
  const uploads = [];
  let fail = true;
  try {
    await page.setRequestInterception(true);
    page.on('request', async (request) => {
      if (new URL(request.url()).pathname !== '/api/upload') return request.continue();
      uploads.push(await request.fetchPostData());
      await request.respond({
        status: fail ? 502 : 200,
        contentType: 'application/json',
        body: JSON.stringify(fail ? { error: 'Could not confirm upload' } : { message: null }),
      });
    });
    await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
    await page.waitForSelector('#btn-attach', { visible: true });

    async function choose() {
      const waiting = page.waitForFileChooser();
      await page.click('#btn-attach');
      await (await waiting).accept([file]);
      await page.waitForSelector('#attachment-review[open]');
    }
    await page.type('#composer', 'Preserve this draft');
    await choose();
    assert.equal(uploads.length, 0, 'selecting the file must not start an upload');
    assert.match(await page.$eval('#attachment-filename', el => el.textContent), /preview-test\.txt/);
    assert.ok(await page.$eval('#attachment-destination', el => el.textContent.trim()));
    assert.equal(await page.$eval('#attachment-caption', el => el.value), 'Preserve this draft');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#attachment-review').open);
    assert.equal(await page.$eval('#composer', el => el.value), 'Preserve this draft');
    assert.equal(uploads.length, 0, 'canceling cannot send the attachment');
    await choose();
    await page.type('#attachment-caption', ' with edited caption');
    await page.click('#attachment-send');
    // A refusal from the core means the file did not go, so the dialog says that
    // and passes the reason on; "could not confirm" is for a lost reply only.
    await page.waitForFunction(() => document.querySelector('#attachment-error').textContent.includes('The file was not sent'));
    assert.match(await page.$eval('#attachment-error', el => el.textContent), /Could not confirm upload/);
    assert.equal(uploads.length, 1, 'failed upload must not auto-retry');
    assert.match(uploads[0], /name="peer"\r?\n\r?\nuser:1/);
    assert.match(uploads[0], /Preserve this draft with edited caption/);
    assert.equal(await page.$eval('#attachment-caption', el => el.value), 'Preserve this draft with edited caption');
    assert.equal(await page.$eval('#composer', el => el.value), 'Preserve this draft');
    fail = false;
    await page.click('#attachment-send');
    await page.waitForFunction(() => !document.querySelector('#attachment-review').open);
    assert.equal(uploads.length, 2);
    assert.equal(await page.$eval('#composer', el => el.value), '');

    const waiting = page.waitForFileChooser();
    await page.click('#btn-attach');
    const picker = await waiting;
    await page.evaluate(() => { void openPeer('user:2'); });
    await picker.accept([file]);
    await page.waitForFunction(() => document.querySelector('#toasts').textContent.includes('conversation changed'));
    assert.equal(await page.$eval('#attachment-review', el => el.open), false);
    assert.equal(uploads.length, 2, 'file picked for a previous conversation cannot be sent');
    const native = await page.evaluate(async () => {
      const requests = [];
      let finishRead = null;
      const setReader = (controlled) => {
        window.FileReader = class {
          readAsDataURL() {
            const finish = () => {
              this.result = 'data:image/png;base64,c3ludGhldGlj';
              this.onload();
            };
            if (controlled) finishRead = finish;
            else queueMicrotask(finish);
          }
        };
      };
      window.ipc = {
        postMessage(raw) {
          const request = JSON.parse(raw);
          if (request.path !== '/api/upload-b64') return;
          requests.push(request);
          queueMicrotask(() => __unoReply(request.id, 503, {
            error: 'driver details',
            code: 'upload_busy',
          }, request.account_scope));
        },
      };
      const file = new File(['synthetic'], 'sample.png', { type: 'image/png' });
      setReader(false);
      reviewAttachment(file, attachmentTarget());
      await sendAttachment();
      const busy = $('#attachment-error').textContent;
      const before = requests.length;
      setReader(true);
      const rotating = sendAttachment();
      accountView.snapshot = { scope: 'new-synthetic-scope' };
      finishRead();
      await rotating;
      const afterScope = requests.length;
      reviewAttachment(file, attachmentTarget());
      const racing = sendAttachment();
      void openPeer('user:1');
      finishRead();
      await racing;
      return { busy, before, afterScope, after: requests.length };
    });
    assert.match(native.busy, /file wasn.t sent/i, 'a known pre-send refusal is not an ambiguous result');
    assert.equal(native.before, 1);
    assert.equal(native.afterScope, 1, 'new profile scope must not inherit a reviewed upload');
    assert.equal(native.after, 1, 'switching conversations while reading a file must not post it');
    console.log('Attachment review: no automatic send, named recipient, retained caption, explicit retry, and chat-switch safety passed.');
  } finally {
    await browser.close();
    fs.rmSync(temp, { recursive: true, force: true });
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
