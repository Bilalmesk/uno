const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1100, height: 800 });
    await page.evaluateOnNewDocument(() => {
      window.supportClipboard = [];
      Object.defineProperty(navigator, 'clipboard', { value: {
        writeText: async text => { window.supportClipboard.push(text); },
      }});
    });
    const paths = [];
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    let mode = 'safe';
    let heldRequest;
    const delayed = new Promise(resolve => { heldRequest = resolve; });
    await page.setRequestInterception(true);
    page.on('request', req => {
      const path = new URL(req.url()).pathname;
      paths.push(path);
      if (path === '/api/diagnostics' && mode === 'delayed') {
        heldRequest(req);
        return; // Test releases this response after close/scope change.
      }
      if (path === '/api/diagnostics' && mode === 'failed') {
        return req.respond({ status: 503, contentType: 'application/json',
          body: '{"error":"PRIVATE_SENTINEL unavailable"}' });
      }
      if (path === '/api/diagnostics' && mode === 'old') {
        return req.respond({ status: 200, contentType: 'application/json',
          body: '{"sample_messages":[{"text":"PRIVATE_SENTINEL legacy"}]}' });
      }
      return req.continue();
    });
    await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
    await page.waitForFunction(() => state.status?.state === 'ready');
    await page.click('#btn-settings');
    await page.click('#settings-tab-updates');
    assert.match(await page.$eval('#support-note', el => el.textContent),
      /do not include chats, files, account details, or logs/);
    await page.click('#preview-diagnostics');
    await page.waitForSelector('#diagnostics', { visible: true });
    const report = await page.$eval('#diagnostics', el => el.textContent);
    assert.match(report, /^Uno support report\nVersion: 0\.1\.55/);
    assert.match(report, /Cached: 2 chats, 5 peers/);
    assert.match(report, /Uploads: 1 succeeded, 2 failed \(last: refused\)/);
    assert.match(report, /Thumbnails: 4 succeeded, 1 failed \(last: unknown\)/);
    assert.doesNotMatch(report, /PRIVATE_SENTINEL/);
    assert.deepEqual(await page.evaluate(() => window.supportClipboard), [], 'preview copied without permission');
    await page.click('#copy-diagnostics');
    await page.waitForFunction(() => window.supportClipboard.length === 1);
    assert.deepEqual(await page.evaluate(() => window.supportClipboard), [report]);

    // Stale settings events cannot copy a previous scope's preview.
    await page.evaluate(() => {
      accountView.snapshot = { scope: 'synthetic-next-scope' };
      document.querySelector('#copy-diagnostics').click();
      accountView.snapshot = null;
      document.querySelector('#settings').close();
      document.querySelector('#copy-diagnostics').click();
    });
    assert.deepEqual(await page.evaluate(() => window.supportClipboard), [report]);

    // Resolve an old response after both close and scope change, with no
    // data or account action outside this browser fixture.
    await page.click('#btn-settings');
    await page.click('#settings-tab-updates');
    mode = 'delayed';
    await page.click('#preview-diagnostics');
    const pending = await delayed;
    await page.evaluate(() => {
      document.querySelector('#settings').close();
      accountView.snapshot = { scope: 'synthetic-next-scope' };
    });
    await pending.respond({
      status: 200, contentType: 'application/json',
      body: '{"schema":1,"version":"9.9.9","connection":"ready"}',
    });
    await page.waitForFunction(() => !document.querySelector('#preview-diagnostics').disabled);
    assert.equal(await page.$eval('#diagnostics', el => el.hidden), true);
    assert.deepEqual(await page.evaluate(() => window.supportClipboard), [report]);
    await page.evaluate(() => { accountView.snapshot = null; });
    await page.click('#btn-settings');
    await page.click('#settings-tab-updates');

    mode = 'old';
    await page.click('#preview-diagnostics');
    await page.waitForFunction(() => document.querySelector('#diagnostics').textContent.includes('Support report unavailable.'));
    await page.click('#copy-diagnostics');
    await page.waitForFunction(() => window.supportClipboard.length === 2);
    assert.equal((await page.evaluate(() => window.supportClipboard))[1],
      'Uno support report\nSupport report unavailable.');

    mode = 'failed';
    await page.evaluate(() => {
      document.querySelector('#settings').close();
      bootFailed(new Error('Synthetic core startup failure'));
    });
    await page.click('#boot-diagnostics');
    await page.waitForFunction(() => window.supportClipboard.length === 3);
    const startupReport = 'Uno support report\nStartup: the core did not answer.';
    assert.equal((await page.evaluate(() => window.supportClipboard))[2], startupReport);
    assert.equal(await page.$eval('#boot-diagnostics-text', el => el.textContent), startupReport);
    mode = 'safe';
    await page.evaluate(() => localStorage.setItem('uno-lang', 'ar'));
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForFunction(() => state.status?.state === 'ready');
    assert.equal(await page.$eval('html', el => el.dir), 'rtl');
    await page.click('#btn-settings');
    await page.click('#settings-tab-updates');
    assert.match(await page.$eval('#support-note', el => el.textContent),
      /لا تتضمن الرسائل أو الملفات أو بيانات الحساب أو السجلات/);
    await page.click('#preview-diagnostics');
    await page.waitForSelector('#diagnostics', { visible: true });
    const ar = await page.$eval('#diagnostics', el => el.textContent);
    assert.match(ar, /^تقرير دعم Uno\nالإصدار: 0\.1\.55/);
    assert.doesNotMatch(ar, /PRIVATE_SENTINEL/);
    assert.deepEqual(await page.evaluate(() => window.supportClipboard), []);
    await page.click('#copy-diagnostics');
    await page.waitForFunction(() => window.supportClipboard.length === 1);
    assert.deepEqual(await page.evaluate(() => window.supportClipboard), [ar]);
    assert.equal(paths.filter(p => p === '/api/diagnostics').length, 5);
    assert.ok(!paths.some(p => ['/api/log', '/__shell/info', '/__shell/log'].includes(p)), 'support copy requested raw logs');
    assert.deepEqual(errors, []);
    console.log('PASS support report: allowlisted preview and clipboard, no raw startup fallback.');
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error('FAIL support report:', err && err.message ? err.message : err);
  process.exit(1);
});
