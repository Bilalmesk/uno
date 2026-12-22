// Capture uses synthetic tracks only. The stub never contacts Telegram.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  });
  try {
    for (const [width, lang] of [[1240, 'en'], [360, 'ar']]) {
      const page = await browser.newPage();
      page.setDefaultTimeout(8000);
      await page.setViewport({ width, height: 720 });
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.evaluateOnNewDocument(lang => {
        localStorage.setItem('uno-lang', lang);
        window.captured = [];
        window.captureAttempts = 0;
        window.capabilityReads = 0;
        window.capabilityResponse = 'held';
        window.dials = [];
        window.ends = [];
        const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = async constraints => {
          captureAttempts++;
          const stream = await capture(constraints);
          if (window.holdCapture) await new Promise(resolve => { window.finishCapture = resolve; });
          captured.push(stream);
          return stream;
        };
        const original = window.fetch;
        window.fetch = (url, options) => {
          const path = new URL(url, location.href).pathname;
          if (path === '/api/state') {
            capabilityReads++;
            const mode = capabilityResponse;
            return original(url, options).then(r => r.json()).then(status => {
              window.fixtureStatus = status;
              if (mode === 'hold') return new Promise(resolve => {
                window.finishCapability = () => resolve(Response.json({...status, outgoing_calls_ready: true}));
              });
              if (mode === 'error') return Response.json({}, { status: 503 });
              if (mode === 'wrong') return Response.json({...status, self: {...status.self, id: 42}, outgoing_calls_ready: true});
              if (mode === 'truthy') return Response.json({...status, outgoing_calls_ready: 'true'});
              if (mode === 'ready') return Response.json({...status, outgoing_calls_ready: true});
              return Response.json(status); // held or old core: no positive capability
            });
          }
          if (path === '/api/call') {
            dials.push(JSON.parse(options.body));
            return new Promise(resolve => { window.refuse = () => resolve(Response.json({}, { status: 403 })); });
          }
          if (path === '/api/call/end') {
            ends.push(JSON.parse(options.body));
            return Promise.resolve(Response.json({ ok: true }));
          }
          return original(url, options);
        };
      }, lang);
      await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
      await page.waitForSelector('#btn-chat-actions', { visible: true });
      await page.waitForSelector('.play.voice');
      const counts = () => page.evaluate(() => [captureAttempts, dials.length, ends.length]);
      const hidden = () => page.evaluate(() => ['#btn-voice-call', '#btn-video-call']
        .every(selector => document.querySelector(selector).hidden));
      assert.equal(await hidden(), true, 'ordinary core neither exposes voice nor video call');
      assert.equal(await page.evaluate(() => capabilityReads), 1, 'no capability polling on chat open');
      // A stale control can still be clicked; the handler must independently deny it.
      await page.$eval('#btn-video-call', el => { el.hidden = false; });
      await page.click('#btn-video-call');
      assert.equal(await page.$eval('#outgoing-call', el => el.open), false);
      assert.deepEqual(await counts(), [0, 0, 0]);
      await page.evaluate(() => {
        capabilityResponse = 'ready';
        handleEvent('state', {...fixtureStatus, outgoing_calls_ready: true});
      });
      for (const mode of ['held', 'error', 'wrong', 'truthy']) {
        await page.evaluate(mode => { capabilityResponse = mode; }, mode);
        await page.click('#btn-video-call');
        await page.waitForSelector('#outgoing-call[open]');
        await page.click('#call-start');
        await page.waitForFunction(() => !document.querySelector('#outgoing-call').open || captureAttempts > 0);
        assert.deepEqual(await counts(), [0, 0, 0], mode + ': no permission request, capture or signaling');
      }
      await page.evaluate(() => { capabilityResponse = 'hold'; });
      await page.click('#btn-voice-call');
      await page.click('#call-start');
      await page.waitForFunction(() => typeof window.finishCapability === 'function');
      await page.evaluate(() => {
        setAccountSwitchBusy(true);
        setAccountSwitchBusy(false); // failed switch back to A must not resurrect A's call
        finishCapability();
      });
      await page.waitForSelector('#outgoing-call', { hidden: true });
      assert.deepEqual(await counts(), [0, 0, 0], 'late approval after switch cannot request devices');
      await page.evaluate(() => { capabilityResponse = 'ready'; });
      for (const narrow of [320, 390, 540, 901, width]) {
        await page.setViewport({ width: narrow, height: 720 });
        const clipped = await page.evaluate(() => {
          const rect = selector => document.querySelector(selector).getBoundingClientRect();
          const history = rect('#messages');
          const voice = rect('.play.voice');
          const errors = [];
          if (voice.left < history.left || voice.right > history.right) errors.push('voice note');
          for (const id of ['btn-peer-profile', 'btn-voice-call', 'btn-video-call', 'btn-chat-actions']) {
            const b = rect('#' + id);
            if (b.width < 28 || document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.closest('button')?.id !== id) errors.push(id);
          }
          return errors;
        });
        assert.deepEqual(clipped, [], lang + ' at ' + narrow + 'px');
      }
      await page.click('#btn-chat-actions');
      await page.waitForSelector('#chat-header-menu:not([hidden])');
      assert.equal(await page.$eval('#btn-chat-actions', el => el.getAttribute('aria-expanded')), 'true');
      await page.keyboard.press('Escape');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-chat-actions');
      assert.equal(await page.$eval('#btn-chat-actions', el => el.getAttribute('aria-expanded')), 'false');
      await page.$eval('#btn-voice-call', el => el.click());
      assert.equal(await page.$eval('#outgoing-call', el => el.open), false, 'synthetic clicks cannot place calls');
      for (const video of [false, true]) {
        const selector = video ? '#btn-video-call' : '#btn-voice-call';
        await page.click(selector);
        await page.waitForSelector('#outgoing-call[open]');
        const disclosure = await page.$eval('#call-status', el => el.textContent);
        assert.match(disclosure, /IP/);
        assert.match(disclosure, /Telegram relay|الترحيل/);
        assert.equal(await page.evaluate(() => captured.length), Number(video), 'no capture before confirmation');
        await page.click('#call-start');
        await page.waitForFunction(n => dials.length === n, {}, video ? 2 : 1);
        const target = await page.evaluate(() => {
          const { peer, video, offer } = dials.at(-1);
          return [peer, video, offer.includes('m=audio '), offer.includes('m=video '), captured.at(-1).getVideoTracks().length];
        });
        assert.deepEqual(target, ['user:1', video, true, video, Number(video)]);
        await page.click('#call-mute');
        assert.equal(await page.evaluate(() => captured.at(-1).getAudioTracks()[0].enabled), false);
        if (video) {
          await page.evaluate(() => handleEvent('outgoing_call', {id: dials[0].id, phase: 'ended'}));
          assert.equal(await page.$eval('#outgoing-call', el => el.open), true);
          await page.evaluate(() => window.refuse());
          await page.waitForSelector('#outgoing-call', { hidden: true });
        } else {
          await page.click('#call-end');
          await page.evaluate(() => window.refuse());
        }
        assert.equal(await page.evaluate(() => captured.every(s => s.getTracks().every(t => t.readyState === 'ended'))), true);
      }
      assert.equal(await page.evaluate(() => ends[0].id === dials[0].id), true);
      await page.evaluate(() => { window.holdCapture = true; });
      await page.click('#btn-video-call');
      await page.click('#call-start');
      await page.waitForFunction(() => typeof window.finishCapture === 'function');
      await page.evaluate(() => {
        setAccountSwitchBusy(true);
        setAccountSwitchBusy(false);
        finishCapture();
      });
      await page.waitForFunction(() => captured.length === 3 &&
        captured[2].getTracks().every(t => t.readyState === 'ended'));
      assert.equal(await page.evaluate(() => dials.length), 2, 'late device grant cannot signal after switch');
      await page.click('#btn-voice-call');
      await page.evaluate(() => { handleEvent('peer_deleted', { peer_key: 'user:1' }); });
      assert.equal(await page.$eval('#outgoing-call', el => el.open), false);
      assert.equal(await page.$eval('#btn-voice-call', el => el.hidden), true);
      assert.equal(await page.evaluate(() => dials.length), 2);
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log('Held and stale call capability never asks for devices; confirmed synthetic voice/video and switch cleanup pass in English and Arabic.');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
