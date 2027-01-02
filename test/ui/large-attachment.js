const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const puppeteer = require('puppeteer-core');

const size = 64 * 1024 * 1024 + 1;
const chunk = 2 * 1024 * 1024;
const stage = '80'.repeat(16);
const scope = '73'.repeat(16);

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uno-large-ui-'));
  const fixture = path.join(dir, 'large-fixture.mp4');
  const fd = fs.openSync(fixture, 'w');
  fs.ftruncateSync(fd, size);
  fs.closeSync(fd);
  const boundary = path.join(dir, 'small-boundary.dat');
  const boundaryFD = fs.openSync(boundary, 'w');
  fs.ftruncateSync(boundaryFD, size - 1);
  fs.closeSync(boundaryFD);
  let browser;
  try {
    browser = await puppeteer.launch({
      executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
      headless: true, args: ['--no-sandbox', '--disable-gpu'],
    });
    const page = await browser.newPage();
    await page.setViewport({ width: 385, height: 720, deviceScaleFactor: 1.5 });
    await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
    await page.waitForSelector('#btn-plus', { visible: true });
    await page.evaluate((size, chunk, stage, scope) => {
      window.flow = { mode: 'limit', traffic: [], issues: [], received: 0 };
      accountView.snapshot = { scope };
      const later = window.setTimeout;
      window.setTimeout = (fn, delay, ...args) => {
        if (delay >= 2 * 60 * 60 * 1000 && delay < 2 ** 31) flow.expire = fn;
        return later(fn, delay, ...args);
      };
      window.ipc = { postMessage(raw) {
        const req = JSON.parse(raw);
        const action = req.path.split('/').at(-1);
        const reply = (status, body) => window.__unoReply(req.id, status, body, scope);
        if (req.path === '/api/upload-b64') {
          flow.traffic.push('single request');
          if (req.body.filename !== 'small-boundary.dat' || req.body.data_b64 !== 'AA==') {
            flow.issues.push('wrong single request at the boundary');
          }
          return reply(200, { message: null });
        }
        if (!req.path.startsWith('/api/large-upload/')) return;
        if (req.account_scope !== scope || req.method !== 'POST') flow.issues.push('wrong scope or method');
        flow.traffic.push(action);
        if (!bridge.pending.get(req.id)?.timer) flow.issues.push('no deadline for ' + action);
        if (action === 'begin') {
          flow.received = 0;
          if (req.body.silent !== (flow.mode !== 'cancel')) flow.issues.push('wrong silent delivery setting');
          if (req.body.peer !== 'user:1' || req.body.size !== size || req.body.name !== 'large-fixture.mp4' ||
              req.body.caption !== 'draft kept' || 'premium' in req.body) flow.issues.push('wrong approval payload');
          if (flow.mode === 'limit') return reply(413, {
            code: 'upload_size_limit', not_sent: true, limit_bytes: 67108864,
          });
          return reply(200, { id: stage, chunk_bytes: chunk });
        }
        if (req.body.id !== stage) flow.issues.push('wrong staging ID');
        if (action === 'chunk') {
          const decoded = atob(req.body.data_b64);
          const expected = Math.min(size - flow.received, chunk);
          if (req.body.offset !== flow.received || decoded.length !== expected ||
              decoded.charCodeAt(0) !== 0 || decoded.charCodeAt(decoded.length - 1) !== 0) {
            flow.issues.push('wrong chunk bytes, size, or offset');
          }
          flow.received += decoded.length;
          if (flow.mode === 'cancel') {
            flow.paused = () => reply(200, { received: flow.received });
            return;
          }
          return reply(200, { received: flow.received });
        }
        if (action === 'cancel') {
          if (flow.mode !== 'cancel') return reply(200, { ok: true });
          if (!flow.cancelRefused) {
            flow.cancelRefused = true;
            return reply(503, { code: 'upload_cancel_busy' });
          }
          flow.cancelAck = () => reply(200, { ok: true });
          return;
        }
        if (action === 'send') {
          if (flow.received !== size) flow.issues.push('send before full staged bytes');
          window.__unoEvent('upload_progress', {
            request_id: req.id, stage: 'uploading', total: size, acked: Math.floor(size / 2),
          }, scope);
          flow.finish = (body = { message: {
            peer_key: 'user:1', msg_id: 9001, ts: 1700000100, out: true, text: 'draft kept',
          } }) => reply(200, body);
        }
      } };
    }, size, chunk, stage, scope);
    const selectAttachment = async localPath => {
      // Drive the chooser rather than racing a synthetic change against its
      // real cancel event, which clears the review's captured destination.
      const waiting = page.waitForFileChooser();
      if (!(await page.$eval('#attach-menu', el => !el.hidden))) await page.click('#btn-plus');
      await page.click('#btn-attach');
      await (await waiting).accept([localPath]);
      await page.waitForSelector('#attachment-review[open]');
    };
    const choose = async () => {
      await page.evaluate(() => { $('#composer').value = 'draft kept'; });
      await selectAttachment(fixture);
      assert.match(await page.$eval('#attachment-details', e => e.textContent), /Large attachments are sent as files/);
      assert.equal(await page.$('#attachment-preview video'), null, 'large videos are reviewed as files, not decoded');
    };
    await page.evaluate(() => $('#btn-silent').click());
    await choose();
    await page.evaluate(() => $('#btn-silent').click());
    assert.deepEqual(await page.evaluate(() => flow.traffic), [], 'no checking or upload on selection');
    await page.click('#attachment-send');
    await page.waitForFunction(() => $('#attachment-error').textContent.includes('wasn’t sent'));
    assert.deepEqual(await page.evaluate(() => flow.traffic), ['begin']);
    assert.equal(await page.$eval('#composer', e => e.value), 'draft kept');

    // A 200 without an actual receipt, a foreign message or a lost reply
    // cannot prove delivery. No retry, no draft loss, and no stuck dialog.
    for (const failure of ['empty', 'foreign', 'timeout']) {
      await page.evaluate(() => {
        flow.mode = 'ambiguous'; flow.traffic = []; flow.finish = null; flow.expire = null;
      });
      await page.click('#attachment-send');
      await page.waitForFunction(() => Boolean(flow.finish), { timeout: 20000 });
      await page.evaluate(mode => {
        if (mode === 'timeout') flow.expire();
        else if (mode === 'empty') flow.finish(null);
        else flow.finish({ message: { peer_key: 'user:2', msg_id: 9001, out: true } });
      }, failure);
      await page.waitForFunction(() => !$('#attachment-review').open || $('#attachment-error').textContent);
      if (failure === 'timeout') await page.evaluate(() => flow.finish()); // late receipt
      assert.equal(await page.$eval('#attachment-review', e => e.open), true, failure);
      assert.match(await page.$eval('#attachment-error', e => e.textContent), /Check the chat/);
      assert.equal(await page.$eval('#attachment-cancel', e => e.disabled), false);
      assert.equal(await page.$eval('#composer', e => e.value), 'draft kept');
      assert.equal(await page.evaluate(() => flow.traffic.filter(v => v === 'send').length), 1);
    }

    await page.evaluate(() => { flow.mode = 'pass'; flow.traffic = []; flow.finish = null; });
    await page.click('#attachment-send');
    await page.waitForFunction(() => Boolean(flow.finish), { timeout: 20000 });
    assert.equal(await page.$eval('#attachment-stage', e => e.textContent), 'Uploading file…');
    assert.ok(await page.$eval('#attachment-progress', e => e.value > 0));
    assert.equal(await page.$eval('#attachment-cancel', e => e.disabled), true);
    assert.deepEqual(await page.evaluate(() => flow.traffic), ['begin', ...Array(33).fill('chunk'), 'send']);
    assert.deepEqual(await page.evaluate(() => flow.issues), []);
    await page.evaluate(() => flow.finish());
    await page.waitForSelector('#attachment-review:not([open])');
    assert.equal(await page.$eval('#composer', e => e.value), '');

    await page.evaluate(() => { flow.mode = 'cancel'; flow.traffic = []; });
    await choose();
    await page.click('#attachment-send');
    await page.waitForFunction(() => Boolean(flow.paused));
    assert.equal(await page.$eval('#attachment-stage', e => e.textContent),
      'Preparing the file on this device uses disk space. Close to cancel without sending.');
    await page.evaluate(() => { flow.cancelledDraft = pendingAttachment; });
    assert.equal(await page.$eval('#attachment-cancel', e => e.disabled), false);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#attachment-review:not([open])');
    await page.waitForFunction(() => Boolean(flow.cancelRefused));
    assert.equal(await page.evaluate(() => flow.cancelledDraft.stageID), stage, 'a busy refusal does not discard the token');
    await page.evaluate(() => flow.paused()); // stopped preparation also requests cleanup
    await page.waitForFunction(() => Boolean(flow.cancelAck));
    assert.equal(await page.evaluate(() => flow.cancelledDraft.stageID), stage, 'the token stays until the core acknowledges cleanup');
    await page.evaluate(() => flow.cancelAck());
    await page.waitForFunction(() => flow.cancelledDraft.stageID === '');
    assert.deepEqual(await page.evaluate(() => flow.traffic), ['begin', 'chunk', 'cancel', 'cancel']);
    assert.deepEqual(await page.evaluate(() => flow.issues), []);
    assert.equal(await page.$eval('#composer', e => e.value), 'draft kept');

    // The exact old boundary should still use one request. Stub FileReader
    // only for this case; allocating/encoding another 64 MiB adds no proof.
    await page.evaluate(size => {
      flow.traffic = [];
      window.FileReader = class {
        readAsDataURL(file) {
          if (file.size !== size - 1 || file.name !== 'small-boundary.dat') flow.issues.push('wrong boundary file');
          this.result = 'data:application/octet-stream;base64,AA==';
          this.onload();
        }
      };
    }, size);
    await selectAttachment(boundary);
    assert.doesNotMatch(await page.$eval('#attachment-details', e => e.textContent), /Large attachments are sent as files/);
    await page.click('#attachment-send');
    await page.waitForSelector('#attachment-review:not([open])');
    assert.deepEqual(await page.evaluate(() => flow.traffic), ['single request']);
    assert.deepEqual(await page.evaluate(() => flow.issues), []);
    console.log('Large attachment: picker, 64 MiB crossover, live-size refusal, bounded pipe frames, progress, one final send and cancel passed.');
  } finally {
    if (browser) await browser.close();
    fs.rmSync(dir, { force: true, recursive: true });
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
