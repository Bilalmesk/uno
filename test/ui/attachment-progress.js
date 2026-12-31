const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 385, height: 740, deviceScaleFactor: 1.5 });
    await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
    await page.waitForSelector('#btn-plus', { visible: true });
    await page.evaluate(() => {
      window.attempts = [];
      window.readyFile = () => reviewAttachment(new File(['0123456789'], 'example.bin'), attachmentTarget());
      accountView.snapshot = { scope: 'current' };
      window.ipc = { postMessage(raw) {
        const request = JSON.parse(raw);
        if (request.path !== '/api/upload-b64') return;
        attempts.push(request.id);
        // Even a synchronous frame must find the observer already registered.
        __unoEvent('upload_progress', { request_id: request.id, stage: 'uploading', acked: 2, total: 10 }, 'current');
      } };
      window.update = (acked, stage = 'uploading', total = 10, scope = 'current', id = attempts.at(-1)) =>
        __unoEvent('upload_progress', { request_id: id, stage, acked, total }, scope);
      window.rejectSend = () => __unoReply(attempts.at(-1), 502, { error: 'lost final reply' }, 'current');
      $('#composer').value = 'keep my draft';
      readyFile();
      $('#attachment-caption').value = 'keep my caption';
    });
    const result = () => page.evaluate(() => [
      $('#attachment-stage').textContent, $('#attachment-percent').textContent,
      $('#attachment-progress').getAttribute('value'), $('#attachment-transfer').hidden,
    ]);
    // FileReader is still running in this turn of the event loop.
    assert.equal(await page.evaluate(() => {
      $('#attachment-send').click();
      return $('#attachment-stage').textContent;
    }), 'Preparing file…');
    await page.waitForFunction(() => attempts.length === 1);
    assert.deepEqual(await result(), ['Uploading file…', '20%', '20', false]);
    await page.evaluate(() => {
      update(1); update(-1); update(4.5); update(13); update(8, 'uploading', 12);
      update(10, 'confirming', 10, 'retired'); update(9, 'uploading', 10, 'current', attempts[0] + 50);
      update(4, 'confirming'); update(10, 'delivered');
      state.chatLoad++; update(8); state.chatLoad--;
      accountView.changing = true; update(7); accountView.changing = false;
    });
    assert.deepEqual(await result(), ['Uploading file…', '20%', '20', false]);
    await page.evaluate(() => update(10));
    assert.deepEqual(await result(), ['Uploading file…', '99%', '99', false]);
    await page.evaluate(() => { update(10, 'confirming'); update(8); });
    assert.deepEqual(await result(), ['Confirming send…', '', null, false]);
    assert.equal(await page.$eval('#attachment-send', el => el.disabled), true);
    await page.evaluate(() => { rejectSend(); update(10); });
    await page.waitForFunction(() => $('#attachment-error').textContent.includes('The upload ended without a receipt'));
    assert.deepEqual(await result(), ['', '', null, true]);
    assert.deepEqual(await page.evaluate(() => [attempts.length, $('#attachment-caption').value, $('#composer').value]),
      [1, 'keep my caption', 'keep my draft']);

    await page.evaluate(() => { LANG = 'ar'; document.documentElement.dir = 'rtl'; });
    await page.click('#attachment-send');
    await page.waitForFunction(() => attempts.length === 2);
    await page.evaluate(() => update(10, 'confirming', 10, 'current', attempts[0]));
    assert.deepEqual(await result(), ['جارٍ رفع الملف…', '20%', '20', false]);
    await page.evaluate(() => update(10, 'confirming'));
    assert.deepEqual(await result(), ['جارٍ تأكيد الإرسال…', '', null, false]);
    assert.equal(await page.$eval('#attachment-transfer', el => el.scrollWidth <= el.clientWidth), true);
    await page.evaluate(() => {
      discardAttachment();
      readyFile();
      update(10);
      __unoReply(attempts[1], 200, { message: null }, 'current');
    });
    assert.deepEqual(await result(), ['', '', null, true]);
    assert.deepEqual(await page.evaluate(() => [attempts.length, $('#attachment-review').open, $('#composer').value]),
      [2, true, 'keep my draft']);
    console.log('Attachment progress: private, monotonic and separate from confirmation, including RTL and stale replies.');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
