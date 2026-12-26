// The row shows what the composer can do before anything is typed: emoji, the mic
// and Send are all drawn, Send is disabled while there is nothing to send, and the
// mic is absent only when the build cannot record.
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
  if (process.env.UNO_VOICE_PROBE_ONLY === '1') {
    try { await runVoiceProbeOrdering(browser,process.argv[2]); }
    finally { await browser.close(); }
    return;
  }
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
    // The device list belongs to this synthetic fixture from document start.
    // Otherwise a real boot enumeration can still be pending when the fake
    // microphone appears below; its late result can revoke the fake device.
    // No real capture is ever allowed in this row test.
    await page.evaluateOnNewDocument(() => {
      navigator.mediaDevices.enumerateDevices = async () => [];
      navigator.mediaDevices.getUserMedia = async () => {
        throw new DOMException('fixture has no real capture', 'NotAllowedError');
      };
    });
    await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
    await page.waitForFunction(() => state.status?.state === 'ready' && state.active === 'user:1' &&
      !!attachmentTarget() && !document.querySelector('#chat-pane').hidden &&
      !document.querySelector('#composer').hidden);

    const row = () => page.evaluate(() => ({
      mic: !document.querySelector('#btn-mic').hidden,
      send: !document.querySelector('#btn-send').hidden,
      sendDisabled: document.querySelector('#btn-send').disabled,
      bar: !document.querySelector('#voice-bar').hidden,
      composer: !document.querySelector('#composer').hidden,
      time: document.querySelector('#voice-time').textContent,
    }));
    const focused = () => page.evaluate(() => document.activeElement?.id || '');

    // 1. No capability: no mic, and Send behaves exactly as it did before voice
    //    existed, so nothing changes for a build that cannot record.
    // No recorder, so no mic - and an empty composer still disables Send: the
    // capability decides the mic, not whether there is anything to send.
    assert.deepEqual(await row(), { mic: false, send: true, sendDisabled: true, bar: false, composer: true, time: '0:00' },
      'a build without voice support draws no mic and leaves Send alone');
    assert.equal(await page.evaluate(() => {
      startVoice();
      return !document.querySelector('#voice-bar').hidden;
    }), false, 'a mic that is not drawn cannot start a recording');

    // 2. The gate has two halves and either one alone keeps the mic off.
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

    // 2b. The third half: a capture device that exists right now. A container has
    //     no microphone, which is the case the assertion above leaves us in, and
    //     a machine with one is reported here the way Chrome would report it.
    await page.evaluate(() => {
      state.status = Object.assign({}, state.status, { caps: { voice: true } });
      voiceCapture = { start: async () => {}, stop: async () => {}, cancel: async () => {} };
      updateComposerCount();
    });
    assert.equal((await row()).mic, false, 'support and a recorder with no capture device draws no mic');
    await page.evaluate(() => {
      navigator.mediaDevices.enumerateDevices = async () => [{ kind: 'audioinput', deviceId: 'fake-mic' }];
      return probeVoiceInput();
    });
    assert.equal((await row()).mic, true, 'a capture device completes the gate');
    // Real devicechange entry point, still against the fixture's synthetic list.
    await page.evaluate(() => {
      navigator.mediaDevices.enumerateDevices = async () => [];
      navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
    });
    await page.waitForFunction(() => document.querySelector('#btn-mic').hidden);
    await page.evaluate(() => {
      navigator.mediaDevices.enumerateDevices = async () => [{ kind: 'audioinput', deviceId: 'fake-mic' }];
      navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
    });
    await page.waitForFunction(() => !document.querySelector('#btn-mic').hidden);
    await page.evaluate(() => {
      navigator.mediaDevices.enumerateDevices = async () => [{ kind: 'videoinput', deviceId: 'fake-camera' }];
      return probeVoiceInput();
    });
    assert.equal((await row()).mic, false, 'a camera without a microphone is not a microphone');
    await page.evaluate(() => {
      navigator.mediaDevices.enumerateDevices = async () => { throw new Error('no device list'); };
      return probeVoiceInput();
    });
    assert.equal((await row()).mic, false, 'a device list that cannot be read draws no mic');
    await page.evaluate(() => {
      navigator.mediaDevices.enumerateDevices = async () => [{ kind: 'audioinput', deviceId: 'fake-mic' }];
      return probeVoiceInput();
    });

    // 3. With both halves: mic and Send are both on the row, Send disabled while
    //    the composer is empty.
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
    assert.deepEqual(await row(), { mic: true, send: true, sendDisabled: true, bar: false, composer: true, time: '0:00' },
      'an empty composer shows the mic and a disabled Send together');

    await page.click('#composer');
    await page.keyboard.type('hello');
    assert.deepEqual(await row(), { mic: true, send: true, sendDisabled: false, bar: false, composer: true, time: '0:00' },
      'typing enables Send and leaves the mic where it is');
    await page.$eval('#composer', (el) => { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); });
    assert.deepEqual(await row(), { mic: true, send: true, sendDisabled: true, bar: false, composer: true, time: '0:00' },
      'clearing disables Send again and keeps the mic');

    await page.evaluate(() => {
      pendingAttachment = { target: { peer: state.active }, file: new File(['x'], 'note.txt'), sending: false };
      updateComposerCount();
    });
    assert.deepEqual(await row(), { mic: true, send: true, sendDisabled: false, bar: false, composer: true, time: '0:00' },
      'a staged attachment enables Send with the mic still on the row');
    await page.evaluate(() => { pendingAttachment = null; updateComposerCount(); });

    // 4. Recording: the bar takes the row, the timer runs, Escape throws it away.
    await page.click('#btn-mic');
    const started = await row();
    assert.deepEqual({ ...started, time: '' }, { mic: false, send: false, sendDisabled: true, bar: true, composer: false, time: '' },
      'the recording bar replaces the row');
    assert.equal(await focused(), 'voice-send', 'the bar takes focus so the keys land on it');
    assert.equal(await page.evaluate(() => window.__voice.started), 1, 'the mic asks the recorder to start once');
    await new Promise((r) => setTimeout(r, 1300));
    const ticked = (await row()).time;
    assert.match(ticked, /^0:0[1-9]$/, `the timer counts up (${ticked})`);
    await page.keyboard.press('Escape');
    const afterCancel = await row();
    assert.deepEqual({ ...afterCancel, time: ticked }, { mic: true, send: true, sendDisabled: true, bar: false, composer: true, time: ticked },
      'Escape cancels the recording and gives the row back');
    assert.equal(await focused(), 'composer', 'cancelling puts the caret back in the composer');
    assert.equal(await page.evaluate(() => window.__voice.cancelled), 1, 'Escape cancels the recorder');
    assert.equal(await page.evaluate(() => window.__voice.stopped), 0, 'Escape sends nothing');

    // 5. Stop-and-send by button, then by Enter, then Enter from Cancel.
    await page.click('#btn-mic');
    await page.click('#voice-send');
    assert.equal(await page.evaluate(() => window.__voice.stopped), 1, 'Stop-and-send stops the recorder');
    assert.equal((await row()).bar, false, 'the bar is gone after sending');
    await page.click('#btn-mic');
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => window.__voice.stopped), 2, 'Enter sends from the bar');
    assert.equal((await row()).bar, false, 'Enter closes the bar');
    await page.click('#btn-mic');
    await page.focus('#voice-cancel');
    await page.keyboard.press('Enter');
    // This used to assert the opposite: that Enter on a focused Cancel sent the
    // recording and did not cancel. That assertion pinned the defect. Enter does
    // what the control in front of the person does, so on Cancel it cancels.
    assert.equal(await page.evaluate(() => window.__voice.cancelled), 2, 'Enter on Cancel cancels');
    assert.equal(await page.evaluate(() => window.__voice.stopped), 2, 'Enter on Cancel sends nothing');
    assert.equal((await row()).bar, false, 'Enter closes the bar from Cancel too');

    // 6. Cancel by button, and a recorder that cannot start.
    await page.click('#btn-mic');
    await page.click('#voice-cancel');
    assert.equal(await page.evaluate(() => window.__voice.cancelled), 3, 'the cancel button cancels');
    assert.equal((await row()).mic, true, 'cancelling gives the row back');
    await page.evaluate(() => { voiceCapture = { start: async () => { throw new Error('no device'); }, stop: async () => {}, cancel: async () => {} }; });
    await page.click('#btn-mic');
    assert.equal((await row()).bar, false, 'a recorder that fails to start leaves no bar');

    // 7. The core taking the capability away removes the mic and hands Send back.
    await page.evaluate(() => {
      state.status = Object.assign({}, state.status, { caps: {} });
      voiceCapture = null;
      updateComposerCount();
    });
    assert.deepEqual(await row(), { mic: false, send: true, sendDisabled: true, bar: false, composer: true, time: '0:00' },
      'without the capability the row is what it was before');

    // 8. The capture plumbing, with a recorder the harness supplies. This proves
    //    what the real installVoiceCapture hands to the send path - the
    //    negotiated mime, the matching extension, the duration the timer showed,
    //    one send - and that a cancel hands over nothing. Only the audio itself
    //    is unproven after this, which is the honest boundary: no container has
    //    a microphone.
    await page.evaluate(() => {
      window.__sent = [];
      window.sendAttachment = async () => { window.__sent.push(pendingAttachment); pendingAttachment = null; };
      window.MediaRecorder = class {
        static isTypeSupported(type) { return type === 'audio/ogg;codecs=opus'; }
        constructor(stream, options) { this.mimeType = (options && options.mimeType) || ''; this.state = 'inactive'; this.listeners = {}; }
        addEventListener(name, fn) { (this.listeners[name] = this.listeners[name] || []).push(fn); }
        start() { this.state = 'recording'; }
        stop() {
          this.state = 'inactive';
          const blob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: this.mimeType });
          (this.listeners.dataavailable || []).forEach((fn) => fn({ data: blob }));
          (this.listeners.stop || []).forEach((fn) => fn({}));
        }
      };
      navigator.mediaDevices.getUserMedia = async () => ({ getTracks: () => [{ stopped: false, stop() { this.stopped = true; } }] });
      state.status = Object.assign({}, state.status, { caps: { voice: true } });
      installVoiceCapture();
      updateComposerCount();
    });
    assert.equal((await row()).mic, true, 'the real capture half installs when the browser can record');
    await page.click('#btn-mic');
    await new Promise((r) => setTimeout(r, 1100));
    await page.click('#voice-send');
    const handed = await page.evaluate(() => {
      const sent = window.__sent || [];
      const one = sent.length === 1 ? sent[0] : null;
      return {
        sends: sent.length,
        type: one && one.file ? one.file.type : '',
        name: one && one.file ? one.file.name : '',
        size: one && one.file ? one.file.size : 0,
        duration: one ? one.duration : 0,
        silent: one ? one.silent : null,
        staged: pendingAttachment === null,
      };
    });
    assert.equal(handed.sends, 1, 'a finished recording is handed to the send path exactly once');
    assert.equal(handed.type, 'audio/ogg;codecs=opus', 'the file carries the mime the recorder negotiated');
    assert.match(handed.name, /^voice-\d+\.ogg$/, 'the name carries the extension that matches the mime');
    assert.equal(handed.size, 4, 'the recorded bytes travel with the file');
    assert.equal(handed.duration, 1, 'the duration the timer showed travels with the note');
    assert.equal(handed.silent, false, 'a voice note is not sent silently');
    assert.equal(handed.staged, true, 'the note is handed over, not left staged');

    // A cancel hands over nothing at all.
    await page.click('#btn-mic');
    await page.click('#voice-cancel');
    const cancelHandover = await page.evaluate(() => ({ sends: (window.__sent || []).length, staged: pendingAttachment }));
    assert.equal(cancelHandover.sends, 1, 'a cancelled recording never reaches the send path');
    assert.equal(cancelHandover.staged, null, 'a cancelled recording stages nothing');

    // 9. The draft guard, as an assertion rather than a thing someone checked
    //    once: empty disables Send, a restored draft enables it, clearing
    //    disables it again.
    await page.evaluate(() => { pendingAttachment = null; updateComposerCount(); });
    assert.equal((await row()).sendDisabled, true, 'an empty composer disables Send');
    await page.evaluate(() => {
      const box = document.querySelector('#composer');
      box.value = 'a draft that came back';
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    assert.equal((await row()).sendDisabled, false, 'a restored draft enables Send');
    await page.evaluate(() => {
      const box = document.querySelector('#composer');
      box.value = '';
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    assert.equal((await row()).sendDisabled, true, 'clearing the draft disables Send again');

    // The path that actually broke the first time: a draft coming back through
    // restoreDraft, not through a typed input event. A test that covers the same
    // concern on a neighbouring path is how a bug comes back with the suite green.
    await page.evaluate(() => {
      localStorage.setItem(draftKey(), 'a draft restored from storage');
      restoreDraft();
      updateComposerCount();
    });
    assert.equal((await row()).sendDisabled, false, 'restoreDraft brings a draft back and Send is enabled for it');
    await page.evaluate(() => {
      localStorage.removeItem(draftKey());
      restoreDraft();
      updateComposerCount();
    });
    assert.equal((await row()).sendDisabled, true, 'restoring an empty draft leaves Send disabled');

    assert.deepEqual(errors, [], 'no page errors');
    await page.close();
    await runVoiceProbeOrdering(browser,process.argv[2]);
  } catch (error) {
    failures.push(error);
  } finally {
    await browser.close();
  }
  if (failures.length) {
    for (const failure of failures) console.error(failure.message);
    process.exit(1);
  }
  console.log('Voice row: mic and Send drawn together with Send disabled while empty, the mic gated on core support and a recorder, the recording bar, Escape cancels, Enter sends, no dead button.');
})().catch(error=>{ console.error(error.message); process.exitCode=1; });

async function runVoiceProbeOrdering(browser,url) {
  const context=await browser.createBrowserContext();
  const page=await context.newPage();
  page.setDefaultTimeout(10000);
  await page.setViewport({width:1100,height:800});
  // The boot and all devicechange probes use controlled promises from the
  // first document script. No real device enumeration or capture is possible.
  await page.evaluateOnNewDocument(()=>{
    window.__voiceProbes=[];
    window.__voiceNativeCapture=0;
    // The runner's hardware cannot add a request to this controlled source.
    // Synthetic devicechange still traverses the real app listener below.
    navigator.mediaDevices.addEventListener('devicechange',e=>{
      if(e.isTrusted) e.stopImmediatePropagation();
    },true);
    navigator.mediaDevices.enumerateDevices=()=>new Promise((resolve,reject)=>{
      window.__voiceProbes.push({resolve,reject});
    });
    navigator.mediaDevices.getUserMedia=async()=>{
      window.__voiceNativeCapture++;
      throw new DOMException('fixture capture refused','NotAllowedError');
    };
  });
  const failures=[];
  const check=(name,ok,detail)=>{
    console.log((ok?'ok ':'FAIL ')+name+' '+JSON.stringify(detail||''));
    if(!ok) failures.push(name);
  };
  const state=()=>page.evaluate(()=>({
    present:voiceInputPresent,mic:!document.querySelector('#btn-mic').hidden,
    bar:!document.querySelector('#voice-bar').hidden,
    recording:!!voiceRecording,paints:window.__voiceProbePaints,
    started:window.__voiceProbeRecorder.started,cancelled:window.__voiceProbeRecorder.cancelled,
    stopped:window.__voiceProbeRecorder.stopped,actualCapture:window.__voiceNativeCapture,
    focus:document.activeElement?.id||'',
  }));
  // Exercise the installed devicechange listener, not a direct call to the
  // helper. The listener invokes enumerateDevices synchronously before await.
  const launch=()=>page.evaluate(()=>{
    const index=window.__voiceProbes.length;
    navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
    if(window.__voiceProbes.length!==index+1) throw Error('devicechange did not start exactly one probe');
    return index;
  });
  const settle=(index,result)=>page.evaluate(async({index,result})=>{
    const probe=window.__voiceProbes[index];
    if(!probe || probe.done) throw Error('probe already settled or absent');
    probe.done=true;
    if(result==='reject') probe.reject(Error('synthetic device list denied'));
    else probe.resolve(result==='audio'?[{kind:'audioinput',deviceId:'fake-mic'}]:
      result==='camera'?[{kind:'videoinput',deviceId:'fake-camera'}]:[]);
    await new Promise(resolve=>setTimeout(resolve,0));
  },{index,result});
  const current=async(result)=>{
    const index=await launch();
    await settle(index,result);
    return state();
  };
  try {
    await page.goto(url,{waitUntil:'networkidle2'});
    await page.waitForFunction(()=>state.status?.state==='ready' && state.active==='user:1' &&
      !!attachmentTarget() && window.__voiceProbes.length>=1);
    await page.evaluate(()=>{
      state.status=Object.assign({},state.status,{caps:{voice:true}});
      window.__voiceProbeRecorder={started:0,cancelled:0,stopped:0};
      voiceCapture={
        start:async()=>{window.__voiceProbeRecorder.started++;},
        cancel:async()=>{window.__voiceProbeRecorder.cancelled++;},
        stop:async()=>{window.__voiceProbeRecorder.stopped++;},
        destinationCurrent:()=>true,
      };
      updateComposerCount();
      const original=paintComposerControls;
      window.__voiceProbePaints=0;
      paintComposerControls=()=>{window.__voiceProbePaints++;return original();};
    });
    const boot=0;
    const fresh=await current('audio');
    check('new devicechange audio wins while boot is pending',fresh.present && fresh.mic && fresh.paints===1,fresh);
    await settle(boot,'empty');
    const staleBoot=await state();
    check('older boot empty cannot hide newer microphone or repaint',
      staleBoot.present && staleBoot.mic && staleBoot.paints===fresh.paints,staleBoot);

    // Start from an unavailable device, then reverse two later completions.
    await current('empty');
    const oldError=await launch();
    const newerAudio=await current('audio');
    await settle(oldError,'reject');
    const staleError=await state();
    check('older rejected probe cannot hide newer microphone or repaint',
      newerAudio.present && staleError.present && staleError.mic && staleError.paints===newerAudio.paints,staleError);

    const oldPositive=await launch();
    const newerNone=await current('camera');
    await settle(oldPositive,'audio');
    const stalePositive=await state();
    check('older positive probe cannot expose microphone after newer no-device',
      !newerNone.present && !stalePositive.present && !stalePositive.mic &&
      stalePositive.paints===newerNone.paints,stalePositive);

    const audio=await current('audio');
    const rejected=await current('reject');
    check('latest rejected probe still removes microphone once',
      audio.present && !rejected.present && !rejected.mic && rejected.paints===audio.paints+1,rejected);
    const repeated=await current('empty');
    check('unchanged latest no-device does not repaint',repeated.paints===rejected.paints,repeated);

    await current('audio');
    await page.click('#btn-mic');
    await page.waitForFunction(()=>!!voiceRecording && !document.querySelector('#voice-bar').hidden);
    const oldDuringRecording=await launch();
    const latestSame=await current('audio');
    await settle(oldDuringRecording,'empty');
    const during=await state();
    check('stale device report during recording does not repaint or cancel',
      during.recording && during.bar && during.present && during.started===1 &&
      during.cancelled===0 && during.stopped===0 && during.paints===latestSame.paints,during);
    await page.keyboard.press('Escape');
    await page.waitForFunction(()=>!voiceRecording && document.querySelector('#voice-bar').hidden);
    const afterCancel=await state();
    check('Escape restores microphone and cancels only once after stale completion',
      afterCancel.present && afterCancel.mic && !afterCancel.bar && !afterCancel.recording &&
      afterCancel.cancelled===1 && afterCancel.stopped===0 && afterCancel.focus==='composer',afterCancel);
    check('ordering fixture never permits actual capture',afterCancel.actualCapture===0,afterCancel);
  } finally { await context.close(); }
  assert.deepEqual(failures,[],'device probe ordering regressions');
}
