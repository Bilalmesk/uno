// The composer row carries one primary control: the mic while the composer is
// empty, Send the moment there is text or a staged attachment. The mic exists
// only when the core reports voice support and a recorder is installed, so a
// build without capture draws no button at all rather than one that does
// nothing.
//
//   python3 test/ui/stub.py 8940 app &
//   node test/ui/voice-button.js http://127.0.0.1:8940/#peer=user:1
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox'],
  });
  const failures = [];
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1100, height: 800 });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => {
      const text = m.text();
      if (m.type() === 'error' && !/avatar|404/.test(text)) errors.push(text);
    });
    await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
    await page.waitForSelector('#composer');

    const row = () => page.evaluate(() => ({
      mic: !document.querySelector('#btn-mic').hidden,
      send: !document.querySelector('#btn-send').hidden,
      bar: !document.querySelector('#voice-bar').hidden,
      composer: !document.querySelector('#composer').hidden,
      time: document.querySelector('#voice-time').textContent,
    }));
    const focused = () => page.evaluate(() => document.activeElement?.id || '');

    // 1. No capability, no button. This is the state every build ships in until
    //    the capture half reports in.
    assert.deepEqual(await row(), { mic: false, send: true, bar: false, composer: true, time: '0:00' },
      'a build without voice support draws Send and no mic');
    assert.equal(await page.evaluate(() => {
      startVoice();
      return !document.querySelector('#voice-bar').hidden;
    }), false, 'a mic that is not drawn cannot start a recording');

    // 2. The gate has two halves and either one alone keeps the mic off: a
    //    recorder the core does not back, and core support with nothing to
    //    record with.
    await page.evaluate(() => {
      voiceCapture = { start: async () => {}, stop: async () => {}, cancel: async () => {} };
      updateComposerCount();
    });
    assert.equal((await row()).mic, false, 'a recorder without core support draws no mic');
    await page.evaluate(() => {
      state.status = Object.assign({}, state.status, { caps: { voice: true } });
      voiceCapture = null;
      updateComposerCount();
    });
    assert.equal((await row()).mic, false, 'core support with no recorder draws no mic');

    // 3. With both halves in place, the row swaps on content.
    await page.evaluate(() => {
      window.__voice = { started: 0, stopped: 0, cancelled: 0 };
      state.status = Object.assign({}, state.status, { caps: { voice: true } });
      voiceCapture = {
        start: async () => { window.__voice.started += 1; },
        stop: async () => { window.__voice.stopped += 1; },
        cancel: async () => { window.__voice.cancelled += 1; },
      };
      updateComposerCount();
    });
    assert.deepEqual(await row(), { mic: true, send: false, bar: false, composer: true, time: '0:00' },
      'an empty composer shows the mic where Send was');

    await page.click('#composer');
    await page.keyboard.type('hello');
    assert.deepEqual(await row(), { mic: false, send: true, bar: false, composer: true, time: '0:00' },
      'typing brings Send back');
    await page.$eval('#composer', (el) => { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); });
    assert.equal((await row()).mic, true, 'clearing the composer brings the mic back');

    // A staged attachment is a thing to send, so Send stays.
    await page.evaluate(() => {
      pendingAttachment = { target: { peer: state.active }, file: new File(['x'], 'note.txt'), sending: false };
      updateComposerCount();
    });
    assert.deepEqual(await row(), { mic: false, send: true, bar: false, composer: true, time: '0:00' },
      'a staged attachment keeps Send beside the mic slot');
    await page.evaluate(() => { pendingAttachment = null; updateComposerCount(); });

    // Opening a chat is not typing. A saved draft comes back through the draft
    // path, which used to leave the row painted from before the draft existed:
    // the mic stayed where Send belonged until the person typed and deleted
    // something. Both directions are asserted, because a row that only ever
    // shows the mic on opening would pass a one-sided check.
    await page.evaluate(() => {
      localStorage.setItem(draftKey(), 'a saved draft');
      restoreDraft();
    });
    assert.deepEqual(await row(), { mic: false, send: true, bar: false, composer: true, time: '0:00' },
      'opening a chat with a saved draft shows Send without touching the composer');
    await page.evaluate(() => {
      localStorage.removeItem(draftKey());
      restoreDraft();
    });
    assert.deepEqual(await row(), { mic: true, send: false, bar: false, composer: true, time: '0:00' },
      'opening a chat with no draft shows the mic without touching the composer');

    // 3. Recording: the bar takes the row, the timer runs, Escape throws it away.
    await page.click('#btn-mic');
    const started = await row();
    assert.deepEqual({ ...started, time: '' }, { mic: false, send: false, bar: true, composer: false, time: '' },
      'the recording bar replaces the row');
    assert.equal(await focused(), 'voice-send', 'the bar takes focus so the keys land on it');
    assert.equal(await page.evaluate(() => window.__voice.started), 1, 'the mic asks the recorder to start once');
    await new Promise((r) => setTimeout(r, 1300));
    const ticked = (await row()).time;
    assert.match(ticked, /^0:0[1-9]$/, `the timer counts up (${ticked})`);
    await page.keyboard.press('Escape');
    assert.deepEqual(await row(), { mic: true, send: false, bar: false, composer: true, time: ticked },
      'Escape cancels the recording and gives the row back');
    assert.equal(await focused(), 'composer', 'cancelling puts the caret back in the composer');
    assert.equal(await page.evaluate(() => window.__voice.cancelled), 1, 'Escape cancels the recorder');
    assert.equal(await page.evaluate(() => window.__voice.stopped), 0, 'Escape sends nothing');

    // 4. Stop-and-send by button, then by Enter.
    await page.click('#btn-mic');
    await page.click('#voice-send');
    assert.equal(await page.evaluate(() => window.__voice.stopped), 1, 'Stop-and-send stops the recorder');
    assert.equal((await row()).bar, false, 'the bar is gone after sending');
    await page.click('#btn-mic');
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => window.__voice.stopped), 2, 'Enter sends from the bar');
    assert.equal((await row()).bar, false, 'Enter closes the bar');

    // Enter sends from anywhere in the bar, not only from the button that has
    // focus: on Cancel it would otherwise throw the recording away.
    await page.click('#btn-mic');
    await page.focus('#voice-cancel');
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => window.__voice.stopped), 3, 'Enter sends even with Cancel focused');
    assert.equal(await page.evaluate(() => window.__voice.cancelled), 1, 'Enter on Cancel does not cancel');
    assert.equal((await row()).bar, false, 'Enter closes the bar from Cancel too');

    // 5. Cancel by button.
    await page.click('#btn-mic');
    await page.click('#voice-cancel');
    assert.equal(await page.evaluate(() => window.__voice.cancelled), 2, 'the cancel button cancels');
    assert.equal((await row()).mic, true, 'cancelling gives the row back');

    // 6. A recorder that cannot start leaves no bar and no claim.
    await page.evaluate(() => { voiceCapture = { start: async () => { throw new Error('no device'); }, stop: async () => {}, cancel: async () => {} }; });
    await page.click('#btn-mic');
    assert.equal((await row()).bar, false, 'a recorder that fails to start leaves no bar');

    // 7. The core taking the capability away removes the mic again.
    await page.evaluate(() => {
      state.status = Object.assign({}, state.status, { caps: {} });
      voiceCapture = null;
      updateComposerCount();
    });
    assert.deepEqual(await row(), { mic: false, send: true, bar: false, composer: true, time: '0:00' },
      'without the capability the row is what it was before');

    assert.deepEqual(errors, [], 'no page errors');
  } catch (error) {
    failures.push(error);
  } finally {
    await browser.close();
  }
  if (failures.length) {
    for (const failure of failures) console.error(failure.message);
    process.exit(1);
  }
  console.log('Voice row: mic only with core support, mic-to-Send swap on content, recording bar, Escape cancels, Enter sends, no dead button.');
})();
