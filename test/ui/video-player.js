const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// A video opens in the player, not in the chat row: the click puts the player on
// screen with the poster the card was already showing, and nothing is ever said
// in words where the picture belongs. These checks hold that shape: no status
// text at any moment, the poster until the first decoded frame, a transport that
// drives the element it belongs to, keyboard and RTL, and a close that stops the
// video and puts focus back where it came from.
const row = '.msg[data-id="412"]';
const card = `${row} .play.video`;
const dialog = '#player';
const video = '#player-video';
const STATUS_WORDS = /Preparing video|Getting the video|Opening video|Video ready|downloading metadata|Buffering video/i;


async function accessibleVideoSeek(browser, base) {
  const failures = [];
  const check = (label, ok, detail) => {
    console.log((ok ? 'ok ' : 'FAIL ') + label + ' ' + JSON.stringify(detail));
    if (!ok) failures.push(label);
  };
  for (const lang of ['en', 'ar']) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    await page.setViewport({ width: 1100, height: 720 });
    page.setDefaultTimeout(12000);
    await page.evaluateOnNewDocument(lang => localStorage.setItem('uno-lang', lang), lang);
    let hold = true, held;
    const outside = [];
    const origin = new URL(base).origin;
    await page.setRequestInterception(true);
    page.on('request', req => {
      const url = new URL(req.url());
      if (url.origin !== origin && !['data:', 'blob:'].includes(url.protocol)) {
        outside.push(url.origin);
        return req.abort();
      }
      if (hold && url.pathname === '/api/play') { held = req; return; }
      return req.continue();
    });
    const read = () => page.evaluate(() => {
      const seek = document.querySelector('#player-seek');
      const clock = document.querySelector('#player-time');
      const v = document.querySelector('#player-video');
      return {
        locale: document.documentElement.lang,
        text: seek.getAttribute('aria-valuetext'),
        label: seek.getAttribute('aria-label'),
        live: clock.getAttribute('aria-live'),
        ownLive: seek.getAttribute('aria-live'),
        visible: clock.textContent,
        value: Number(seek.value), duration: v.duration, current: v.currentTime,
        paused: v.paused, focused: document.activeElement === seek,
      };
    });
    const expect = (at, total) => lang === 'ar' ? at + ' من ' + total : at + ' of ' + total;
    const unknown = lang === 'ar' ? 'مدة الفيديو غير معروفة' : 'Video duration unknown';
    const label = lang === 'ar' ? 'التقدّم داخل الفيديو' : 'Seek in the video';
    try {
      await page.goto(base, { waitUntil: 'networkidle2' });
      await page.waitForSelector(card, { visible: true });
      await page.click(card);
      await page.waitForSelector(dialog, { visible: true });
      await page.focus('#player-seek');
      const opening = await read();
      check(lang + ' focused seek before actual metadata', opening.locale === lang &&
        opening.focused && opening.label === label && opening.duration === null &&
        opening.text === unknown, opening);
      check(lang + ' the separate clock is not a live region and slider has no aria-live',
        opening.live === 'off' && opening.ownLive === null, opening);
      assert.ok(held, 'stub play response is held before metadata');
      hold = false;
      await held.continue();
      held = null;
      await page.waitForFunction(() => document.querySelector('#player-video').readyState >= 2);
      await page.evaluate(() => {
        const v = document.querySelector('#player-video');
        v.pause();
        v.currentTime = 0;
      });
      await page.waitForFunction(() => !document.querySelector('#player-video').seeking);
      const start = await read();
      const total = start.visible.split(' / ')[1];
      assert.ok(start.duration >= 1.5 && start.duration < 3, 'actual fixture metadata');
      assert.ok(start.paused && start.focused && start.value === 0, 'the paused focused slider is at the start');
      check(lang + ' metadata replaces the unknown value with elapsed and total',
        start.text === expect('0:00', total), start);

      // Use the existing input path while paused: the thumb previews a second
      // distinct from the element's real place until change commits that seek.
      await page.$eval('#player-seek', el => {
        el.value = '1';
        el.dispatchEvent(new Event('input', { bubbles: true }));
      });
      const preview = await read();
      check(lang + ' paused scrub describes thumb before the seek is committed',
        preview.text === expect('0:01', total) && preview.value === 1 &&
        preview.current < 0.1 && preview.visible === '0:01 / ' + total, preview);

      // A progress event can repaint underneath a held scrub. The accessible
      // value still belongs to the thumb, not the media's old currentTime.
      await page.$eval('#player-video', v => v.dispatchEvent(new Event('progress')));
      const repaint = await read();
      check(lang + ' held scrub retains the accessible thumb value through repaint',
        repaint.text === expect('0:01', total) && repaint.value === 1 &&
        repaint.current < 0.1, repaint);

      await page.$eval('#player-seek', el => el.dispatchEvent(new Event('change', { bubbles: true })));
      await page.waitForFunction(() => {
        const v = document.querySelector('#player-video');
        return !v.seeking && v.currentTime >= 0.99;
      });
      const committed = await read();
      check(lang + ' paused committed seek keeps correct value text',
        committed.paused && committed.text === expect('0:01', total) && committed.focused, committed);

      // Media progress events can be frequent. Do not keep rewriting the
      // same spoken second and provoking redundant accessibility events.
      const writes = await page.evaluate(() => {
        const seek = document.querySelector('#player-seek');
        const v = document.querySelector('#player-video');
        const observer = new MutationObserver(() => {});
        observer.observe(seek, { attributes: true, attributeFilter: ['aria-valuetext'] });
        for (let i = 0; i < 10; i++) v.dispatchEvent(new Event('progress'));
        const count = observer.takeRecords().length;
        observer.disconnect();
        return count;
      });
      check(lang + ' unchanged spoken value is not rewritten on progress', writes === 0, writes);

      await page.evaluate(async () => {
        const v = document.querySelector('#player-video');
        v.currentTime = 0;
        v.playbackRate = 0.5;
        await v.play();
      });
      await page.waitForFunction(() => document.querySelector('#player-time').textContent.startsWith('0:01 / ') &&
        !document.querySelector('#player-video').paused);
      const playing = await read();
      check(lang + ' real playback updates the elapsed value text',
        playing.text === expect(playing.visible.split(' / ')[0], total) &&
        playing.value >= 1 && !playing.paused && playing.focused, playing);
      // Hold the actual played position so the tree and DOM refer to the same
      // instant rather than racing the next whole second.
      await page.$eval('#player-video', v => v.pause());
      const stopped = await read();
      // Probe the actual Chromium accessible tree. A plain native range on
      // the same browser independently establishes whether its CDP provider
      // exposes aria-valuetext, or substitutes the current numeric value.
      // Do not infer accessible spoken text from the DOM in the latter case.
      // Separate Windows WebView2 UIA proof: #902, run 52736325261.
      const readAX = async (client, selector) => {
        const { root } = await client.send('DOM.getDocument');
        const { nodeId } = await client.send('DOM.querySelector', { nodeId: root.nodeId, selector });
        const { nodes } = await client.send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false });
        const node = nodes[0];
        return { role: node?.role?.value, name: node?.name?.value,
          properties: Object.fromEntries((node?.properties || []).map(p => [p.name, p.value?.value])) };
      };
      // Some CDP builds carry Arabic value text as UTF-8 bytes in Latin-1.
      const exactText = (observed, wanted) => typeof observed === 'string' &&
        typeof wanted === 'string' && wanted.length > 0 &&
        (observed === wanted || (lang === 'ar' && Buffer.from(observed, 'latin1').toString('utf8') === wanted));
      const exactNumber = (observed, wanted) => typeof observed === 'string' &&
        /^\d+(?:\.\d+)?$/.test(observed) && Math.abs(Number(observed) - wanted) < 0.00001;
      const control = await context.newPage();
      let controlPositive, controlNegative, controlChanged;
      const probeText = expect('0:01', '0:02'), changedText = expect('0:00', '0:02');
      try {
        await control.setContent('<input id="native-range" type="range" min="0" max="2" step="0.01" value="1.13" aria-label="Independent range">');
        await control.$eval('#native-range', (el, value) => el.setAttribute('aria-valuetext', value), probeText);
        const probe = await control.createCDPSession();
        controlPositive = await readAX(probe, '#native-range');
        await control.$eval('#native-range', el => el.removeAttribute('aria-valuetext'));
        controlNegative = await readAX(probe, '#native-range');
        await control.$eval('#native-range', (el, value) => { el.value = '0.27'; el.setAttribute('aria-valuetext', value); }, changedText);
        controlChanged = await readAX(probe, '#native-range');
        await probe.detach();
      } finally {
        await control.close();
      }
      const positive = controlPositive.properties.valuetext;
      const negative = controlNegative.properties.valuetext;
      const changed = controlChanged.properties.valuetext;
      const validControl = [controlPositive, controlNegative, controlChanged].every(n =>
        n.role === 'slider' && n.name === 'Independent range');
      const supportsText = validControl && exactText(positive, probeText) &&
        !exactText(negative, probeText) && exactText(changed, changedText);
      const numericOnly = validControl && exactNumber(positive, 1.13) &&
        exactNumber(negative, 1.13) && exactNumber(changed, 0.27);
      check(lang + ' independent range provider distinguishes text or numeric fallback',
        supportsText || numericOnly, { controlPositive, controlNegative, controlChanged, supportsText, numericOnly });

      const client = await page.createCDPSession();
      const actual = await readAX(client, '#player-seek');
      const axText = actual.properties.valuetext;
      const expectedText = expect('0:' + String(Math.floor(stopped.value)).padStart(2, '0'), total);
      // Re-focusing after closing the independent page does not alter playback.
      // The product must expose the exact text on capable CDP builds; on the
      // independently measured numeric-only build require the actual DOM text
      // and exact real slider value. Never count that as spoken-value proof.
      check(lang + ' Chromium slider exposes correct provider value',
        actual.role === 'slider' && actual.name === label && stopped.text === expectedText &&
        (supportsText ? exactText(axText, expectedText) : numericOnly && exactNumber(axText, stopped.value)),
        { ...actual, provider: supportsText ? 'localized-value-text' : numericOnly ? 'numeric-only (not spoken-value proof)' : 'unverified',
          expectedText, domText: stopped.text, numericValue: stopped.value });
      const { root } = await client.send('DOM.getDocument');
      const clockNode = await client.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#player-time' });
      const clockAX = await client.send('Accessibility.getPartialAXTree', { nodeId: clockNode.nodeId, fetchRelatives: false });
      const clockProperties = Object.fromEntries((clockAX.nodes[0]?.properties || []).map(p => [p.name, p.value?.value]));
      check(lang + ' Chromium clock does not announce continuously',
        !['polite', 'assertive'].includes(clockProperties.live), clockProperties);
      await client.detach();

      // Reopening must not expose the last video's value while metadata is
      // missing. Hold the actual second response instead of simulating NaN.
      await page.click('#player-close');
      await page.waitForFunction(() => !document.querySelector('#player').open);
      hold = true;
      await page.click(card);
      await page.waitForSelector(dialog, { visible: true });
      await page.focus('#player-seek');
      const reopened = await read();
      check(lang + ' reopened video does not inherit the previous time value',
        reopened.text === unknown && reopened.duration === null && reopened.focused, reopened);
      if (held) await held.abort();
      check(lang + ' refuses all non-fixture requests', outside.length === 0, outside);
    } finally {
      await context.close();
    }
  }
  assert.deepEqual(failures, [], 'accessible full video seek value');
}

async function focusedVideoControls(browser, base) {
  // Independent fresh pages use actual locale selection and trusted keyboard
  // events. Continue after failures so the original handler produces evidence
  // for both locales and each native control, not only the first assertion.
  const failures = [];
  const delay = ms => new Promise(resolve => setTimeout(resolve,ms));
  const check = (label, ok, detail) => {
    console.log((ok ? 'ok ' : 'FAIL ') + label + ' ' + JSON.stringify(detail || ''));
    if (!ok) failures.push(label);
  };
  for (const lang of ['en','ar']) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    await page.setViewport({width:1100,height:720});
    await page.evaluateOnNewDocument(lang => localStorage.setItem('uno-lang',lang),lang);
    let mode = '', plays=0;
    await page.setRequestInterception(true);
    page.on('request', req => {
      if (new URL(req.url()).pathname !== '/api/play') return req.continue();
      plays++;
      if (mode === 'nourl') return req.respond({status:200,contentType:'application/json',body:'{}'});
      if (mode === 'badurl') return req.respond({status:200,contentType:'application/json',
        body:JSON.stringify({url:'http://127.0.0.1:1/gone.mp4'})});
      return req.continue();
    });
    const playerState = () => page.evaluate(() => {
      const v=document.querySelector('#player-video');
      return {open:document.querySelector('#player').open,paused:v.paused,muted:v.muted,
        playEvents:window.__focusedPlayerPlays||0,playCalls:window.__focusedPlayerPlayCalls||0,
        focus:document.activeElement?.id||'',
        source:v.getAttribute('src'),error:!document.querySelector('#player-error').hidden,
        lang:document.documentElement.lang,dir:document.documentElement.dir};
    });
    const awaitError = () => page.waitForFunction(()=>document.querySelector('#player').open &&
      !document.querySelector('#player-error').hidden);
    const open = async () => {
      await page.click(card);
      await page.waitForSelector(dialog,{visible:true});
    };
    const closeFallback = async () => {
      if ((await playerState()).open) await page.click('#player-close');
      await page.waitForFunction(()=>!document.querySelector('#player').open);
    };
    try {
      await page.goto(base,{waitUntil:'networkidle2'});
      await page.waitForSelector(card,{visible:true});
      await open();
      await page.waitForFunction(()=>document.querySelector('#player-video').readyState>=2);
      await page.evaluate(()=>{
        const v=document.querySelector('#player-video');
        v.pause(); v.currentTime=0;
        window.__focusedPlayerPlays=0;
        window.__focusedPlayerPlayCalls=0;
        const play=v.play.bind(v);
        v.play=(...args)=>{window.__focusedPlayerPlayCalls++;return play(...args);};
        window.__focusedPlayerClicks=[];
        v.addEventListener('play',()=>window.__focusedPlayerPlays++);
        for(const id of ['player-mute','player-close','player-retry','player-toggle']) {
          document.getElementById(id).addEventListener('click',e=>window.__focusedPlayerClicks.push([id,e.isTrusted]));
        }
      });
      const localized=await playerState();
      check(lang+' real locale loaded',localized.lang===lang && localized.dir===(lang==='ar'?'rtl':'ltr'),localized);
      for (const key of ['Space','Enter']) {
        // Both keys must act on Mute itself with exactly one trusted click.
        // Reset between checks even after old-handler failure.
        await page.evaluate(()=>{
          const v=document.querySelector('#player-video');
          v.pause(); v.currentTime=0; v.muted=false; v.volume=1;
          window.__focusedPlayerPlays=0; window.__focusedPlayerPlayCalls=0; window.__focusedPlayerClicks=[];
        });
        await page.focus('#player-mute');
        await page.keyboard.press(key);
        await delay(100);
        const s=await playerState(), clicks=await page.evaluate(()=>window.__focusedPlayerClicks);
        check(lang+' focused Mute '+key+' silences paused video without playing',
          s.open && s.paused && s.muted && s.playEvents===0 && s.playCalls===0 && s.focus==='player-mute' &&
          JSON.stringify(clicks)===JSON.stringify([['player-mute',true]]),{...s,clicks});
      }
      await page.focus('#player-mute');
      const legacy=await page.evaluate(()=>{
        const v=document.querySelector('#player-video');
        v.pause(); window.__focusedPlayerPlayCalls=0;
        const e=new KeyboardEvent('keydown',{key:'Spacebar',bubbles:true,cancelable:true});
        document.querySelector('#player-mute').dispatchEvent(e);
        return {prevented:e.defaultPrevented,calls:window.__focusedPlayerPlayCalls};
      });
      check(lang+' legacy Spacebar is not consumed by stage on focused button',
        !legacy.prevented && legacy.calls===0,legacy);
      await closeFallback();

      for (const [failure,key] of [['nourl','Space'],['nourl','Enter'],['badurl','Space'],['badurl','Enter']]) {
        mode=failure;
        await open();
        await awaitError();
        // Retry on the same failing deterministic source must allocate a new
        // request once, not call the stage's play action on a missing source.
        const prior=plays;
        await page.evaluate(()=>{window.__focusedPlayerClicks=[];window.__focusedPlayerPlays=0;window.__focusedPlayerPlayCalls=0;});
        await page.focus('#player-retry');
        await page.keyboard.press(key);
        for(let i=0;i<30 && plays===prior;i++) await delay(50);
        await awaitError();
        const retry=await playerState(), clicks=await page.evaluate(()=>window.__focusedPlayerClicks);
        // A successful retry of an invalid URL legitimately makes one
        // playback attempt for its new request, then fails. A missing URL
        // must never call play. Neither case may add a stage toggle.
        const expectedCalls=failure==='badurl'?1:0;
        check(lang+' focused Retry '+key+' requests exactly once ('+failure+')',plays===prior+1 &&
          retry.open && retry.error && retry.paused && retry.playCalls===expectedCalls &&
          JSON.stringify(clicks)===JSON.stringify([['player-retry',true]]),{...retry,requests:plays-prior,clicks});

        await page.evaluate(()=>{window.__focusedPlayerClicks=[];window.__focusedPlayerPlays=0;window.__focusedPlayerPlayCalls=0;});
        await page.focus('#player-close');
        await page.keyboard.press(key);
        await delay(100);
        const closed=await playerState();
        const closeClicks=await page.evaluate(()=>window.__focusedPlayerClicks);
        const opener=await page.$eval(card,el=>document.activeElement===el);
        check(lang+' focused Close '+key+' closes failed player and restores opener ('+failure+')',
          !closed.open && !closed.source && closed.paused && closed.playEvents===0 && closed.playCalls===0 && opener &&
          JSON.stringify(closeClicks)===JSON.stringify([['player-close',true]]),{...closed,opener,clicks:closeClicks});
        await closeFallback();
      }
    } finally {
      await context.close();
    }
  }
  assert.deepEqual(failures,[], 'focused native player controls');
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required'],
  });
  try {
    const base=process.argv[2] || 'http://127.0.0.1:8907/#peer=user:1';
    if (process.env.UNO_FOCUSED_VIDEO_ONLY === '1') {
      await accessibleVideoSeek(browser,base);
      await focusedVideoControls(browser,base);
      return;
    }
    const page = await browser.newPage();
    await page.setViewport({ width: 1100, height: 720 });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(process.argv[2] || 'http://127.0.0.1:8907/#peer=user:1', { waitUntil: 'networkidle2' });
    await page.waitForSelector(card, { visible: true });

    let plays = 0;
    let held = null;
    let failNext = '';
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (path !== '/api/play') return request.continue();
      plays += 1;
      if (failNext === 'nourl') {
        failNext = '';
        return request.respond({ status: 200, contentType: 'application/json', body: '{}' });
      }
      if (failNext === 'badurl') {
        failNext = '';
        return request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ url: 'http://127.0.0.1:1/gone.mp4' }) });
      }
      if (plays === 1) { held = request; return; }
      return request.continue();
    });

    // Nothing in the page may say what it is doing while the picture is missing.
    const seen = [];
    await page.exposeFunction('noteStatus', (text) => { if (STATUS_WORDS.test(text)) seen.push(text); });
    await page.evaluate(() => {
      const watch = () => {
        const text = document.body.innerText || '';
        const hit = text.match(/Preparing video|Getting the video|Opening video|Video ready|downloading metadata|Buffering video/i);
        if (hit) window.noteStatus(hit[0]);
      };
      new MutationObserver(watch).observe(document.body, { subtree: true, childList: true, characterData: true });
      watch();
    });

    const state = () => page.evaluate((sel) => {
      const box = document.querySelector(sel);
      const v = document.querySelector('#player-video');
      return {
        open: box.open,
        state: box.dataset.state,
        poster: !document.querySelector('#player-poster').hidden,
        time: document.querySelector('#player-time').textContent,
        paused: v.paused,
        muted: v.muted,
        volume: v.volume,
        rate: v.playbackRate,
        current: v.currentTime,
        duration: v.duration,
        ready: v.readyState,
        hasSrc: !!v.getAttribute('src'),
        barHidden: document.querySelector('#player-bar').classList.contains('is-hidden'),
        focused: document.activeElement ? document.activeElement.id || document.activeElement.className : '',
      };
    }, dialog);

    // 1. The click opens the player at once, with the poster, while the core is
    //    still being asked: the request is held here until the check says so.
    const before = await page.evaluate((sel) => document.querySelector(sel).outerHTML.length, row);
    await page.click(card);
    await page.waitForSelector(dialog, { visible: true });
    const opening = await state();
    assert.equal(opening.open, true, 'the player opens on the click');
    assert.equal(opening.poster, true, 'the card poster is the first thing drawn');
    assert.equal(opening.hasSrc, false, 'nothing is played before the core answers');
    assert.equal(await page.evaluate(() => document.body.innerText.includes('Preparing video')), false, 'no preparation text');
    const chatNode = await page.evaluateHandle(() => document.querySelector('#messages'));
    assert.ok(held, 'the play request is in flight');
    await held.continue();

    // 2. The reply plays the video, and the poster leaves only once a frame is
    //    decoded rather than when the reply arrives.
    await page.waitForFunction(() => {
      const v = document.querySelector('#player-video');
      return v && v.readyState >= 2 && !v.paused;
    }, { polling: 50, timeout: 12000 });
    const playing = await state();
    assert.equal(playing.state, 'playing');
    assert.equal(playing.poster, false, 'the poster leaves for the first decoded frame');
    assert.ok(playing.duration > 0, 'the element knows its duration');

    // 3. The chat is not rebuilt while the video plays: same node, same markup.
    assert.equal(await page.evaluate((node) => node === document.querySelector('#messages'), chatNode), true, 'the chat list is the same node');
    assert.equal(await page.evaluate((sel) => document.querySelector(sel).outerHTML.length, row), before, 'the message row is untouched');

    // 4. The transport drives the element it belongs to. The clip is two
    //    seconds long, so it is paused before the rest is measured: seeking a
    //    playing clip would race its own end.
    await page.click('#player-toggle');
    await page.waitForFunction(() => {
      const box = document.querySelector('#player');
      return document.querySelector('#player-video').paused && box.dataset.state === 'paused';
    }, { timeout: 4000 });
    assert.equal(await page.$eval('#player-big', (b) => !b.hidden), true, 'a paused video offers the big play button');

    await page.$eval('#player-seek', (el) => { el.value = '1'; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); });
    await page.waitForFunction(() => document.querySelector('#player-video').currentTime > 0.5, { timeout: 4000 });
    const sought = await state();
    assert.ok(sought.current > 0.5, 'the seek bar moves the element');
    assert.match(sought.time, /^\d:\d\d \/ \d:\d\d$/, 'the clock reads elapsed and total');

    // From the start of the clip: Back cannot move forward and Forward must. A
    // two-second clip cannot show a ten-second step, but it does show a sign.
    await page.$eval('#player-seek', (el) => { el.value = '0'; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); });
    await page.waitForFunction(() => document.querySelector('#player-video').currentTime < 0.3);
    await page.click('#player-back');
    await page.waitForFunction(() => document.querySelector('#player-video').currentTime < 0.3, { timeout: 4000 });
    await page.click('#player-forward');
    await page.waitForFunction(() => {
      const v = document.querySelector('#player-video');
      return v.currentTime >= v.duration - 0.15;
    }, { timeout: 4000 });

    await page.click('#player-mute');
    const muted = await state();
    assert.equal(muted.muted, true, 'mute silences the element');
    await page.click('#player-mute');
    assert.equal((await state()).muted, false, 'unmute restores it');

    await page.select('#player-speed', '1.5');
    assert.equal((await state()).rate, 1.5, 'the speed menu sets the playback rate');

    // 4b. Fullscreen asks the stage, because a dialog element refuses to be the
    //     fullscreen element outright - which is how this button once did
    //     nothing at all while looking wired.
    await page.click('#player-fullscreen');
    assert.equal(await page.waitForFunction(() => !!document.fullscreenElement, { timeout: 6000 }).then(() => true, () => false),
      true, 'the fullscreen button fills the screen');
    assert.equal(await page.evaluate(() => document.fullscreenElement.id), 'player-stage', 'the stage is the fullscreen element');
    await page.waitForFunction(() => document.querySelector('#player-fullscreen').getAttribute('aria-label') === 'Exit fullscreen', { timeout: 6000 });
    await page.click('#player-fullscreen');
    await page.waitForFunction(() => !document.fullscreenElement, { timeout: 6000 });
    await page.waitForFunction(() => document.querySelector('#player-fullscreen').getAttribute('aria-label') === 'Fullscreen', { timeout: 6000 });

    // 5. Keyboard: space plays and pauses, arrows seek, m mutes, Escape closes.
    await page.focus('#player-stage');
    await page.keyboard.press('Space');
    await page.waitForFunction(() => !document.querySelector('#player-video').paused, { timeout: 4000 });
    await page.keyboard.press('Space');
    await page.waitForFunction(() => document.querySelector('#player-video').paused, { timeout: 4000 });
    await page.$eval('#player-seek', (el) => { el.value = '0'; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); });
    await page.waitForFunction(() => document.querySelector('#player-video').currentTime < 0.3, { timeout: 4000 });
    // The fixture clip is two seconds long, so a ten-second step forward lands
    // on the end: the check is that the key steps at all and clamps, not the
    // size of the step, which a two-second clip cannot measure.
    const dur = (await state()).duration;
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction((end) => document.querySelector('#player-video').currentTime >= end - 0.15, { timeout: 4000 }, dur);
    await page.keyboard.press('ArrowLeft');
    await page.waitForFunction(() => document.querySelector('#player-video').currentTime <= 0.15, { timeout: 4000 });
    await page.keyboard.press('KeyM');
    assert.equal((await state()).muted, true, 'the m key mutes');
    await page.keyboard.press('KeyM');

    // 6. Closing stops it, forgets the source, and returns focus to the card.
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#player').open, { timeout: 4000 });
    const closed = await state();
    assert.equal(closed.hasSrc, false, 'closing drops the source');
    assert.equal(await page.evaluate((sel) => document.activeElement === document.querySelector(sel), card), true, 'focus goes back to the card');

    // 7. A player closed while the core is still answering never starts playing.
    plays = 0;
    held = null;
    await page.click(card);
    await page.waitForSelector(dialog, { visible: true });
    await page.click('#player-close');
    await page.waitForFunction(() => !document.querySelector('#player').open, { timeout: 4000 });
    assert.ok(held, 'the second play request is held');
    await held.continue();
    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.equal((await state()).hasSrc, false, 'a closed player never takes the late reply');

    // 8. A reply that cannot be played says so, in one sentence, and offers the
    //    retry that is the only thing a person can do about it. Both ways it can
    //    fail are checked: the core answering without a playable address, and an
    //    address the element cannot load, which is the same sentence the round
    //    video already uses for a source it cannot decode.
    const failWith = async (mode, sentence) => {
      failNext = mode;
      await page.click(card);
      await page.waitForSelector(dialog, { visible: true });
      await page.waitForFunction(() => !document.querySelector('#player-error').hidden, { timeout: 12000 });
      assert.equal(await page.$eval('#player-error-text', (el) => el.textContent.trim()), sentence);
      assert.equal(await page.$eval('#player-retry', (el) => !el.hidden), true, 'the failure offers a retry');
      assert.equal(await page.$eval('#player-bar', (el) => getComputedStyle(el).display), 'none', 'a video that cannot play shows no transport');
      await page.click('#player-close');
      await page.waitForFunction(() => !document.querySelector('#player').open, { timeout: 4000 });
    };
    await failWith('nourl', 'Video could not be played. Try again.');
    await failWith('badurl', 'This video format cannot be played in Uno.');

    // 9. Arabic: the transport mirrors, and the timeline does not. A right-to-left
    //    reader must still see the start of the video at the left-hand edge.
    await page.evaluate(() => { document.documentElement.dir = 'rtl'; });
    await page.click(card);
    await page.waitForSelector(dialog, { visible: true });
    const mirrored = await page.evaluate(() => {
      const box = document.querySelector('#player');
      const close = document.querySelector('#player-close').getBoundingClientRect();
      const bar = document.querySelector('#player-bar').getBoundingClientRect();
      const seek = getComputedStyle(document.querySelector('#player-seek')).direction;
      return { closeLeft: close.left < window.innerWidth / 2, barWidth: Math.round(bar.width), seek };
    });
    assert.equal(mirrored.closeLeft, true, 'the close button moves to the reading-start corner');
    assert.equal(mirrored.seek, 'ltr', 'time runs left to right in both languages');
    // The labels say Back and Forward, so the arithmetic has to as well: a row
    // that mirrors the buttons must not mirror what they do.
    await page.$eval('#player-seek', (el) => { el.value = '0'; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); });
    await page.waitForFunction(() => document.querySelector('#player-video').currentTime < 0.3);
    await page.click('#player-back');
    await page.waitForFunction(() => document.querySelector('#player-video').currentTime < 0.3, { timeout: 4000 });
    await page.click('#player-forward');
    await page.waitForFunction(() => {
      const v = document.querySelector('#player-video');
      return v.currentTime >= v.duration - 0.15;
    }, { timeout: 4000 });
    await page.click('#player-close');
    await page.evaluate(() => { document.documentElement.dir = 'ltr'; });

    // 9b. Opening does not depend on a load event that has already happened:
    //     the clip's metadata is in before the click, the window opens, closes,
    //     and opens again a beat later.
    await page.click(card);
    await page.waitForSelector(dialog, { visible: true });
    await page.waitForFunction(() => {
      const v = document.querySelector('#player-video');
      return v && v.readyState >= 2;
    }, { timeout: 12000 });
    await page.click('#player-close');
    await page.waitForFunction(() => !document.querySelector('#player').open, { timeout: 4000 });
    await new Promise((r) => setTimeout(r, 300));
    await page.click(card);
    await page.waitForSelector(dialog, { visible: true });
    const reopened = await page.waitForFunction(() => {
      const v = document.querySelector('#player-video');
      return v && v.readyState >= 2;
    }, { timeout: 12000 }).then(() => true).catch(() => false);
    assert.equal(reopened, true, 'a second click opens the same clip again without waiting on a fresh load');
    await page.click('#player-close');
    await page.waitForFunction(() => !document.querySelector('#player').open, { timeout: 4000 });

    // 10. A paused video whose message loses its media closes the window. This
    //     is the case a stale player would linger in: nothing is ticking, so the
    //     guard cannot depend on playback events alone.
    await page.click(card);
    await page.waitForSelector(dialog, { visible: true });
    await page.waitForFunction(() => {
      const v = document.querySelector('#player-video');
      return v && v.readyState >= 2;
    }, { timeout: 12000 });
    await page.click('#player-toggle');
    await page.waitForFunction(() => document.querySelector('#player-video').paused);
    assert.equal((await state()).open, true, 'the window is open on a paused clip');
    // The close has to happen as the row is replaced, not when a media event
    // happens to arrive later: a paused clip fires none, and a harness that
    // waited for one would be measuring its own patience. So the window's state
    // is read in the same evaluate that replaces the row.
    const closedOnReplacement = await page.evaluate(() => {
      const row = state.messages.find((m) => m.msg_id === 412);
      window.__unoEvent('message', { peer_key: state.active, message: { ...row, text: 'Attachment replaced', media_kind: '', media_json: '' } });
      return document.querySelector('#player').open === false;
    });
    assert.equal(closedOnReplacement, true,
      'a paused video whose message loses its media closes the window as the row is replaced, not on a later media event');
    await page.waitForFunction(() => !document.querySelector('#player').open, { timeout: 5000 });
    assert.equal(await page.evaluate(() => !!document.querySelector('#player-video').getAttribute('src')), false,
      'a paused video whose message loses its media closes the window and drops the source');

    assert.deepEqual(seen, [], 'no status sentence was ever shown: ' + seen.join(', '));
    assert.deepEqual(errors, [], 'no page errors: ' + errors.join(', '));
    console.log('Video player: opens on the click with the poster, plays with no status text, transport, keyboard, RTL, close and failure recovery passed.');
    await page.close();
    await accessibleVideoSeek(browser,base);
    await focusedVideoControls(browser,base);
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
