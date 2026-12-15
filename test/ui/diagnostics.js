const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// Copy diagnostics exists so one paste can explain a failure. The paste has to
// open with what broke: the last refused upload and the last failed thumbnail,
// then the warnings and errors, and only then the message sample and the log.
// A paste that opens with a sample is scrolled past, and the failure that it
// was copied for is at the bottom where nobody reads it.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1100, height: 800 });
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
    await page.waitForFunction(() => state.status?.state === 'ready');

    const info = await page.evaluate(() => api('/api/diagnostics'));
    // The default paste carries no log and no message sample: the log is asked
    // for, and the sample is gone.
    const text = await page.evaluate((i) => diagnosticsText(i, null), info);

    assert.match(text, /^--- last failures ---\n/,
      'the paste does not open with the failures');
    const uploadAt = text.indexOf('request up-1750000000');
    const thumbAt = text.indexOf('request thumb-user:2-411');
    const errorsAt = text.indexOf('--- last 2 warnings and errors');
    const sampleAt = text.indexOf('a sample message');
    const logAt = text.indexOf('--- log ---');
    assert.ok(uploadAt > 0, 'the refused upload is missing from the paste');
    assert.ok(thumbAt > 0, 'the failed thumbnail is missing from the paste');
    assert.ok(uploadAt < thumbAt, 'the upload does not come before the thumbnail');
    assert.ok(thumbAt < errorsAt, 'the failures do not come before the errors');
    assert.equal(sampleAt, -1, 'a message sample is in the default paste');
    assert.equal(logAt, -1, 'the log is in the default paste without being asked for');
    assert.match(text, /--- log not included/, 'the paste does not say the log was left out');
    assert.match(text, /peer user:1, 4194304 bytes, image\/png/,
      'the upload entry does not carry the peer, size and type');
    assert.match(text, /FILE_PART_INVALID: part 2 of 4 was refused/,
      'the server’s own words about the refusal are missing');
    assert.match(text, /ERROR upload peer=user:1 refused/,
      'the kept error line is missing or lost its level and operation');
    assert.match(text, /log level is|"log_level": "warn"/,
      'the paste does not say which log level produced it');
    assert.equal(text.includes('AQAD1234567890abcdefg'), false,
      'an access hash from a media URL reached the paste');
    assert.match(text, /https:\/\/cdn\.example\/<redacted>/,
      'the media URL was not masked down to its host');

    // The person pasting it is told what is in it, so it is a decision. The
    // button lives in Updates and about, so open that panel first.
    await page.click('#btn-settings');
    await page.click('#settings-tab-updates');
    await page.waitForSelector('#copy-diagnostics', { visible: true });
    const note = await page.$('.diag-note');
    assert.ok(note, 'the diagnostics panel does not say what a paste contains');
    const noteText = await page.evaluate(el => el.textContent, note);
    assert.match(noteText, /masked/i, 'the note does not say that links are masked');
    assert.match(noteText, /nothing else about your messages/i, 'the note does not say the paste carries nothing else about messages');
    const box = await page.$('#diag-include-log');
    assert.ok(box, 'there is no way to ask for the log');
    assert.equal(await page.evaluate(el => el.checked, box), false, 'the log is included by default');

    // The same text is what the button puts on the clipboard, so the two paths
    // cannot drift apart.
    // Asked for, the log is added, and the panel says which paste was copied.
    const withLog = await page.evaluate((i) => diagnosticsText(i, ['a log line']), info);
    assert.match(withLog, /--- log ---\na log line/, 'the log was not added when asked for');

    // A core that has nothing to report still says so in the same shape, so an
    // empty section reads as "nothing failed" and not as a broken paste.
    const empty = await page.evaluate(() => diagnosticsText({ failures: [], errors: [] }, []));
    assert.match(empty, /^--- last failures ---\nnone\n/);
    assert.match(empty, /--- last 0 warnings and errors[^\n]*---\nnone\n/);

    assert.deepEqual(errors, [], 'the page raised an error while building the paste');
    console.log('PASS diagnostics paste: the last refused upload and failed thumbnail come first, then the kept errors, and the log only when it is asked for.');
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error('FAIL diagnostics paste:', err && err.message ? err.message : err);
  process.exit(1);
});
