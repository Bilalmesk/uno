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
        body: JSON.stringify(fail ? { error: 'Telegram connection dropped after sendMedia' } : { message: null }),
      });
    });
    await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
    await page.waitForSelector('#btn-plus', { visible: true });

    async function choose() {
      const waiting = page.waitForFileChooser();
      if (!(await page.$eval('#attach-menu', el => !el.hidden))) await page.click('#btn-plus');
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
    // A gateway error may arrive after Telegram has accepted the message.
    // An error body by itself does not prove non-delivery.
    await page.waitForFunction(() => document.querySelector('#attachment-error').textContent.trim());
    const uncertain = await page.$eval('#attachment-error', el => el.textContent);
    assert.match(uncertain, /Could not confirm the upload.*Check the chat/);
    assert.doesNotMatch(uncertain, /file (was not|wasn.t) sent/i);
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
    if (!(await page.$eval('#attach-menu', el => !el.hidden))) await page.click('#btn-plus');
    await page.click('#btn-attach');
    const picker = await waiting;
    await page.evaluate(() => { void openPeer('user:2'); });
    await picker.accept([file]);
    await page.waitForFunction(() => document.querySelector('#toasts').textContent.includes('conversation changed'));
    assert.equal(await page.$eval('#attachment-review', el => el.open), false);
    assert.equal(uploads.length, 2, 'file picked for a previous conversation cannot be sent');
    const native = await page.evaluate(async () => {
      const requests = [];
      let response = { status: 502, body: { error: 'upstream reply lost after sendMedia' } };
      let finishRead = null;
      const setReader = (mode) => {
        window.FileReader = class {
          readAsDataURL() {
            const finish = () => {
              this.result = 'data:application/vnd.android.package-archive;base64,c3ludGhldGlj';
              this.onload();
            };
            if (mode === 'hold') finishRead = finish;
            else if (mode === 'abort') queueMicrotask(() => this.onabort());
            else queueMicrotask(finish);
          }
        };
      };
      window.ipc = {
        postMessage(raw) {
          const request = JSON.parse(raw);
          if (request.path !== '/api/upload-b64') return;
          requests.push(request);
          queueMicrotask(() => __unoReply(request.id, response.status, response.body, request.account_scope));
        },
      };
      accountView.snapshot = { scope: 'synthetic-account-scope' };
      const selected = new File(['synthetic'], 'sample.apk', { type: 'application/vnd.android.package-archive' });
      setReader('auto');
      reviewAttachment(selected, attachmentTarget());
      $('#attachment-caption').value = 'Keep this reviewed caption';
      // Confirmation safety is independent of the optional original-file
      // control. With the control present, still verify that retries preserve it.
      const original = $('#attachment-original');
      if (original) original.checked = true;
      await sendAttachment();
      const uncertain = $('#attachment-error').textContent;
      response = { status: 503, body: { error: 'native queue full', code: 'upload_busy', not_sent: true } };
      await sendAttachment();
      const busy = $('#attachment-error').textContent;
      response = { status: 503, body: { error: 'no Telegram connection', code: 'upload_offline', not_sent: true } };
      await sendAttachment();
      const offline = $('#attachment-error').textContent;
      const earlyFailure = { status: 502, body: {
        error: 'a local or Telegram part-upload error', code: 'upload_not_submitted', not_sent: true,
      } };
      response = earlyFailure;
      await sendAttachment();
      const notSubmitted = $('#attachment-error').textContent;
      const originalLanguage = LANG;
      try {
        LANG = 'ar';
        await sendAttachment();
      } finally {
        LANG = originalLanguage;
      }
      const notSubmittedAR = $('#attachment-error').textContent;
      response = { status: 500, body: { error: 'an unnamed gateway fault', code: 'upload_part_lost' } };
      try {
        LANG = 'ar';
        await sendAttachment();
      } finally {
        LANG = originalLanguage;
      }
      const unnamedAR = $('#attachment-error').textContent;
      response = { status: 502, body: { error: 'upstream reply lost', code: 'upload_not_submitted' } };
      await sendAttachment();
      const missingProof = $('#attachment-error').textContent;
      const caption = $('#attachment-caption').value;
      const optionsAfterFailure = $('#attachment-original')?.checked;
      setReader('abort');
      await sendAttachment();
      const unreadable = $('#attachment-error').textContent;
      const before = requests.length;
      setReader('hold');
      const rotating = sendAttachment();
      accountView.snapshot = { scope: 'new-synthetic-scope' };
      finishRead();
      await rotating;
      const afterScope = requests.length;
      reviewAttachment(selected, attachmentTarget());
      const racing = sendAttachment();
      void openPeer('user:1');
      finishRead();
      await racing;
      return {
        uncertain, busy, offline, notSubmitted, notSubmittedAR, unnamedAR, missingProof, unreadable, caption, hasOriginalMode: !!original,
        optionsAfterFailure, before, afterScope, after: requests.length,
        scopes: requests.map(r => r.account_scope),
        originalModes: requests.map(r => r.body.send_as_document ?? null),
        recipients: requests.map(r => r.body.peer),
        fileMatches: requests.every(r => r.body.filename === 'sample.apk' &&
          r.body.mime === 'application/vnd.android.package-archive' && r.body.data_b64 === 'c3ludGhldGlj'),
      };
    });
    assert.match(native.uncertain, /Could not confirm the upload.*Check the chat/);
    assert.doesNotMatch(native.uncertain, /file (was not|wasn.t) sent/i);
    assert.match(native.busy, /file wasn.t sent/i, 'a known pre-send refusal is not an ambiguous result');
    assert.match(native.offline, /isn.t connected to Telegram.*file wasn.t sent/i);
    assert.match(native.notSubmitted, /couldn.t finish uploading.*wasn.t sent to the chat/i);
    assert.match(native.notSubmittedAR, /تعذّر .* إكمال رفع .* لم يُرسَل إلى المحادثة/);
    // An unnamed failure names its code, and the sentence around that code is
    // the reader's language, not English with a code dropped into it.
    assert.match(native.missingProof, /Could not confirm the upload \(upload_not_submitted\)\. Check the chat/);
    assert.match(native.unnamedAR, /تعذّر تأكيد الإرسال \(upload_part_lost\)\. تحقّق من المحادثة/);
    assert.doesNotMatch(native.unnamedAR, /Could not confirm the upload/);
    assert.equal(native.fileMatches, true, 'native review carries the original file name, MIME and bytes');
    assert.match(native.unreadable, /couldn.t read this file/i);
    assert.equal(native.caption, 'Keep this reviewed caption');
    assert.equal(native.optionsAfterFailure, native.hasOriginalMode ? true : undefined);
    assert.equal(native.before, 7, 'only deliberate send attempts reached the bridge');
    assert.equal(native.afterScope, 7, 'new profile scope must not inherit a reviewed upload');
    assert.equal(native.after, 7, 'switching conversations while reading a file must not post it');
    assert.deepEqual(native.scopes, Array(7).fill('synthetic-account-scope'));
    const originalMode = native.hasOriginalMode ? true : null;
    assert.deepEqual(native.originalModes, Array(7).fill(originalMode));
    assert.deepEqual(native.recipients, Array(7).fill('user:2'));
    console.log('Attachment review: ambiguous HTTP/native results, typed busy/read failures, preview, original mode and pre-post scope guard passed.');
  } finally {
    await browser.close();
    fs.rmSync(temp, { recursive: true, force: true });
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
