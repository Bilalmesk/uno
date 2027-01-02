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
        window.dials = [];
        window.ends = [];
        const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = async constraints => {
          if (window.denyNextCapture) {
            window.denyNextCapture = false;
            throw new DOMException('synthetic device denial', 'NotAllowedError');
          }
          const stream = await capture(constraints);
          captured.push(stream);
          if (window.deferNextCapture) {
            window.deferNextCapture = false;
            await new Promise(resolve => { window.grantCapture = resolve; });
          }
          return stream;
        };
        const original = window.fetch;
        window.fetch = (url, options) => {
          const path = new URL(url, location.href).pathname;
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
      // An unready core advertises false and older cores omit the capability.
      // Exercise both before granting the browser-only synthetic test cap.
      for (const caps of [{}, { outgoing_calls: false }, { outgoing_calls: 'true' }]) {
        await page.evaluate(caps => {
          handleEvent('state', { ...state.status, caps });
          showOutgoingCall(false);
          showOutgoingCall(true);
        }, caps);
        assert.deepEqual(await page.evaluate(() => [
          document.querySelector('#btn-voice-call').hidden,
          document.querySelector('#btn-video-call').hidden,
          document.querySelector('#outgoing-call').open, captured.length, dials.length,
        ]), [true, true, false, 0, 0], 'unverified calling never opens devices or a dial request');
      }
      await page.evaluate(() => handleEvent('state', {
        ...state.status, caps: { ...state.status.caps, outgoing_calls: true },
      }));
      // Exercise a terminal event without opening a microphone or contacting a peer.
      const refusal = await page.evaluate(() => {
        showOutgoingCall(false);
        outgoingCall.sent = true;
        handleEvent('outgoing_call', { id: outgoingCall.id, phase: 'relay', turn: '3', usable: '1', reflectors: '2' });
        return document.querySelector('.toast.bad:last-child')?.textContent || '';
      });
      for (const label of lang === 'ar'
        ? ['تعذّر الاتصال', 'عروض TURN: 3', 'صالحة للإعداد: 1', 'خوادم الانعكاس: 2']
        : ['Could not connect', 'TURN offered: 3', 'Configurable: 1', 'Reflectors: 2']) {
        assert.ok(refusal.includes(label), label + ' missing from ' + refusal);
      }
      assert.equal(await page.evaluate(() => dials.length), 0);
      // A terminal event for a call that is not the current one must not publish,
      // and the same event for the current call must. The window is reused, so a
      // late refusal from the previous call would put its counts on this screen.
      const stale = await page.evaluate(() => {
        showOutgoingCall(false);
        outgoingCall.sent = true;
        const current = outgoingCall.id;
        const before = document.querySelector('.toast.bad:last-child')?.textContent || '';
        handleEvent('outgoing_call', { id: current + '-previous', phase: 'relay', turn: '9', usable: '9', reflectors: '9' });
        const afterStale = document.querySelector('.toast.bad:last-child')?.textContent || '';
        handleEvent('outgoing_call', { id: current, phase: 'relay', turn: '4', usable: '2', reflectors: '0' });
        return { before, afterStale, afterCurrent: document.querySelector('.toast.bad:last-child')?.textContent || '' };
      });
      assert.equal(stale.afterStale, stale.before, 'a previous call republished to the window: ' + stale.afterStale);
      assert.ok(!stale.afterStale.includes('9'), 'a previous call reached the screen: ' + stale.afterStale);
      for (const label of lang === 'ar'
        ? ['عروض TURN: 4', 'صالحة للإعداد: 2']
        : ['TURN offered: 4', 'Configurable: 2']) {
        assert.ok(stale.afterCurrent.includes(label), label + ' missing after a stale event: ' + stale.afterCurrent);
      }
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
        await page.waitForFunction(() => !document.querySelector('#call-mute').disabled);
        assert.equal(await page.evaluate(() => outgoingCall.microphoneSender.track === null), true);
        await page.evaluate(() => {
          const sender = outgoingCall.microphoneSender;
          const replace = sender.replaceTrack.bind(sender);
          sender.replaceTrack = track => {
            sender.replaceTrack = replace;
            return Promise.reject(new Error('synthetic restore failure'));
          };
        });
        await page.click('#call-mute');
        await page.waitForFunction(() => !document.querySelector('#call-mute').disabled);
        assert.equal(await page.evaluate(() => !captured.at(-1).getAudioTracks()[0].enabled && !outgoingCall.microphoneSender.track), true);
        await page.click('#call-mute');
        await page.waitForFunction(() => {
          const track = captured.at(-1).getAudioTracks()[0];
          return track.enabled && outgoingCall.microphoneSender.track === track;
        });
        assert.equal(await page.evaluate(() => captured.length), video ? 2 : 1);
        await page.click('#call-mute');
        await page.waitForFunction(() => !outgoingCall.microphoneSender.track);
        if (video) {
          await page.evaluate(() => handleEvent('outgoing_call', {id: dials[0].id, phase: 'ended'}));
          assert.equal(await page.$eval('#outgoing-call', el => el.open), true);
          await page.evaluate(() => handleEvent('outgoing_call', {id: dials[1].id, phase: 'relay_timeout'}));
          await page.waitForFunction(() => document.querySelector('#toasts').textContent.includes(
            t('The call relay timed out. Check your connection and try again.')));
          await page.evaluate(() => window.refuse());
          await page.waitForSelector('#outgoing-call', { hidden: true });
        } else {
          await page.click('#call-end');
          await page.evaluate(() => window.refuse());
        }
        assert.equal(await page.evaluate(() => captured.every(s => s.getTracks().every(t => t.readyState === 'ended'))), true);
      }
      assert.equal(await page.evaluate(() => ends[0].id === dials[0].id), true);
      // A capability loss after opening the confirmation retires it before
      // there is any opportunity to request a microphone or camera.
      await page.click('#btn-voice-call');
      await page.waitForSelector('#outgoing-call[open]');
      await page.evaluate(() => handleEvent('state', { ...state.status, caps: { outgoing_calls: false } }));
      assert.deepEqual(await page.evaluate(() => [
        document.querySelector('#outgoing-call').open,
        document.querySelector('#btn-voice-call').hidden, captured.length, dials.length,
      ]), [false, true, 2, 2]);
      await page.evaluate(() => handleEvent('state', { ...state.status, caps: { outgoing_calls: true } }));
      // Device denial must never reach the core dial route.
      await page.evaluate(() => { window.denyNextCapture = true; });
      await page.click('#btn-voice-call');
      await page.click('#call-start');
      await page.waitForSelector('#outgoing-call', { hidden: true });
      assert.equal(await page.evaluate(() => dials.length), 2, 'denied device does not dial');

      // Explicit Cancel while the permission promise is pending. It must
      // retire the attempt even if a real synthetic stream arrives later.
      await page.evaluate(() => { window.deferNextCapture = true; delete window.grantCapture; });
      await page.click('#btn-voice-call');
      await page.click('#call-start');
      await page.waitForFunction(() => typeof window.grantCapture === 'function');
      await page.click('#call-end');
      await page.evaluate(() => window.grantCapture());
      await page.waitForFunction(() => captured.at(-1).getTracks().every(t => t.readyState === 'ended'));
      assert.equal(await page.evaluate(() => dials.length), 2, 'late device grant cannot dial after Cancel');

      // A delayed camera grant arrives only after an account transition.
      // Distinct fake tracks must be stopped, with no dial in either account.
      await page.evaluate(() => { window.deferNextCapture = true; delete window.grantCapture; });
      await page.click('#btn-video-call');
      await page.click('#call-start');
      await page.waitForFunction(() => typeof window.grantCapture === 'function');
      const originalStatus = await page.evaluate(() => state.status);
      await page.evaluate(() => {
        handleEvent('state', { ...state.status, self: { ...state.status.self, id: Number(state.status.self.id) + 1 } });
      });
      await page.waitForSelector('#outgoing-call', { hidden: true });
      await page.evaluate(() => window.grantCapture());
      await page.waitForFunction(() => captured.at(-1).getTracks().every(t => t.readyState === 'ended'));
      assert.equal(await page.evaluate(() => dials.length), 2, 'late device grant does not dial after account change');
      await page.evaluate(status => handleEvent('state', status), originalStatus);
      // The switch retired the previous account's conversation, so the header is
      // back to its list state and the call buttons are hidden until a chat is
      // open again. Reopen it instead of assuming the old one survived - the old
      // one must not survive, that is the rule this branch added.
      await page.waitForSelector('#chatlist .row[data-peer="user:1"]', { timeout: 8000 });
      await page.click('#chatlist .row[data-peer="user:1"]');
      await page.waitForSelector('#btn-voice-call', { visible: true, timeout: 8000 });

      // The same account can start a new normal attempt after both late
      // grants have been retired; its own fake dial and cleanup still work.
      await page.click('#btn-voice-call');
      await page.click('#call-start');
      await page.waitForFunction(() => dials.length === 3);
      await page.click('#call-end');
      await page.evaluate(() => window.refuse());
      assert.equal(await page.evaluate(() => captured.every(s => s.getTracks().every(t => t.readyState === 'ended'))), true);

      await page.click('#btn-voice-call');
      await page.click('#call-start');
      await page.waitForFunction(() => dials.length === 4);
      await page.evaluate(() => {
        outgoingCall.microphoneSender.replaceTrack = () => Promise.reject(new Error('synthetic detach failure'));
      });
      await page.click('#call-mute');
      await page.waitForSelector('#outgoing-call', { hidden: true });
      assert.equal(await page.evaluate(() => captured.at(-1).getTracks().every(t => t.readyState === 'ended')), true);
      await page.evaluate(() => window.refuse());
      assert.equal(await page.evaluate(() => ends.some(e => e.id === dials.at(-1).id)), true);

      await page.click('#btn-voice-call');
      await page.evaluate(() => { handleEvent('peer_deleted', { peer_key: 'user:1' }); });
      assert.equal(await page.$eval('#outgoing-call', el => el.open), false);
      assert.equal(await page.$eval('#btn-voice-call', el => el.hidden), true);
      assert.equal(await page.evaluate(() => dials.length), 4);
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log('Header actions and confirmed voice/video capture, stale events and cleanup passed.');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
