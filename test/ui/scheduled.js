const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'],
  });
  try {
    for (const [lang, width, height] of [['en', 1100, 720], ['ar', 360, 540]]) {
      const page = await browser.newPage();
      page.setDefaultTimeout(6000);
      await page.setViewport({ width, height });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      // The queue is promised in local time. Pin the zone, or a UTC runner
      // cannot tell a local formatter from a hard-coded UTC one.
      await page.emulateTimezone('Asia/Tokyo');
      await page.evaluateOnNewDocument(language => {
        localStorage.setItem('uno-lang', language);
        const original = window.fetch;
        window.calls = [];
        window.pending = [];
        window.schedules = [];
        window.immediate = 0;
        window.fetch = (path, options) => {
          const url = new URL(path, location.href);
          if (url.pathname === '/api/send') window.immediate++;
          if (url.pathname === '/api/schedule-text') {
            window.schedules.push([options.method, JSON.parse(options.body)]);
            return new Promise(resolve => {
              window.ack = data => resolve(new Response(JSON.stringify(data), { status: 200 }));
            });
          }
          if (url.pathname !== '/api/scheduled') return original(path, options);
          window.calls.push([url.search, options?.method || 'GET', options?.cache]);
          // Deliberately deliver late responses even after cancellation, as
          // a native reply already in flight can outlive the web request.
          return new Promise(resolve => window.pending.push((data, status) =>
            resolve(new Response(JSON.stringify(data), { status }))));
        };
      }, lang);
      await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
      await page.waitForSelector('.msg');
      // The menu targets the chat and its load. A history load landing under
      // the open menu closes it, so wait for the load to settle before
      // opening rather than racing it for the harness's own setup.
      const settled = async () => {
        let last = -1;
        for (let i = 0; i < 20; i++) {
          const now = await page.evaluate(() => state.chatLoad);
          if (now === last) return;
          last = now;
          await sleep(50);
        }
      };
      const open = async () => {
        await settled();
        await page.focus('#btn-peer-profile');
        await page.keyboard.down('Shift');
        await page.keyboard.press('F10');
        await page.keyboard.up('Shift');
        const action = '[data-chat-header-action="scheduled"]';
        await page.waitForSelector(action, { visible: true });
        await page.focus(action);
        await page.keyboard.press('Enter');
        await page.waitForSelector('#scheduled[open]');
      };
      const count = () => page.evaluate(() => window.calls.length);
      const finish = async (data, status = 200) => {
        await page.evaluate((data, status) => window.pending.shift()(data, status), data, status);
        await page.waitForFunction(() => !document.querySelector('#scheduled-refresh').hasAttribute('aria-disabled'));
      };
      const read = sel => page.$eval(sel, el => el.textContent);
      const item = { date: 1900000000, preview: '<b>literal</b>', processing: false, repeats: true };
      const reply = { peer: 'user:1', items: [], partial: false };
      assert.equal(await count(), 0);
      await open();
      assert.equal(await read('#scheduled-title'), lang === 'ar' ? 'الرسائل المجدولة' : 'Scheduled messages');
      await page.click('#scheduled-refresh');
      assert.equal(await count(), 1);
      await finish({ ...reply, items: [item, { ...item, preview: '', date: 0x7ffffffe },
        { ...item, preview: '', processing: true }] });
      assert.equal(await read('#scheduled-items p'), item.preview);
      assert.equal(await page.$('#scheduled-items b'), null);
      assert.ok((await read('#scheduled-items')).includes(lang === 'ar' ? 'عند الاتصال بالإنترنت' : 'When online'));
      assert.ok((await read('#scheduled-items')).includes(lang === 'ar' ? 'جارٍ تجهيز الفيديو' : 'Processing video'));
      assert.ok(await page.$eval('#scheduled', box => box.scrollWidth <= box.clientWidth));
      await page.click('#scheduled-refresh');
      assert.equal(await read('#scheduled-items'), '');
      await finish({ ...reply, peer: 'user:2', items: [item] });
      assert.equal(await read('#scheduled-items'), '');
      const unavailable = await read('#scheduled-status');
      assert.ok(unavailable);
      await page.click('#scheduled-refresh');
      await finish({ error: 'private' }, 502);
      assert.equal(await read('#scheduled-status'), unavailable);
      await page.click('#scheduled-refresh');
      await finish(reply);
      assert.equal(await read('#scheduled-status'), lang === 'ar' ? 'لا توجد رسائل مجدولة في هذه المحادثة.' : 'No scheduled messages in this chat.');
      await page.click('#scheduled-refresh');
      await page.keyboard.press('Escape');
      await page.waitForSelector('#scheduled:not([open])');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-peer-profile');
      await open();
      await page.evaluate(data => window.pending.shift()(data, 200), { ...reply, items: [item] });
      assert.equal(await read('#scheduled-items'), '');
      await finish({ ...reply, partial: true });
      assert.equal(await read('#scheduled-status'), lang === 'ar' ? 'تعذّر عرض بعض الرسائل المجدولة.' : 'Some scheduled messages could not be shown.');
      await page.click('#scheduled-refresh');
      await page.evaluate(() => void openPeer('user:2'));
      await page.waitForSelector('#scheduled:not([open])');
      await page.evaluate(data => window.pending.shift()(data, 200), { ...reply, items: [item] });
      assert.equal(await read('#scheduled-items'), '');
      await page.evaluate(() => openPeer('user:1'));
      await open();
      await page.evaluate(() => setAccountSwitchBusy(true));
      await page.waitForSelector('#scheduled:not([open])');
      await page.evaluate(data => window.pending.shift()(data, 200), { ...reply, items: [item] });
      assert.equal(await read('#scheduled-items'), '');
      assert.equal(await read('#scheduled-peer'), '');
      for (const call of await page.evaluate(() => window.calls)) assert.deepEqual(call, ['?peer=user%3A1', 'GET', 'no-store']);

      // The previous rows left the app mid account switch, which hides every
      // header action; put it back before opening the menu again.
      await page.evaluate(() => setAccountSwitchBusy(false));
      // The time is the local zone's, not UTC's. 1900000000 is 17 Mar 2030
      // 17:46 in UTC and 18 Mar 02:46 in Tokyo, so a UTC formatter cannot
      // produce this string.
      await open();
      await page.click('#scheduled-refresh');
      await finish({ ...reply, items: [item] });
      const when = await read('#scheduled-items li:first-child strong');
      assert.match(when, /18/, `the queue shows the local day: ${when}`);
      assert.match(when, /(?:0?2:46)/, `the queue shows the local time: ${when}`);
      assert.ok(!/\b17\b/.test(when), `the queue does not show the UTC day: ${when}`);

      // An open dialog owns the keyboard: Ctrl+K must not open search over it,
      // and Escape must close it rather than fall through to the page.
      await page.keyboard.down('Control');
      await page.keyboard.press('k');
      await page.keyboard.up('Control');
      assert.ok(await page.evaluate(() => document.querySelector('#overlay').hidden),
        'Ctrl+K over an open scheduled dialog does not open search');
      assert.notEqual(await page.evaluate(() => document.activeElement.id), 'search',
        'focus stays in the dialog, not in a search box behind it');
      await page.keyboard.press('Escape');
      await page.waitForSelector('#scheduled:not([open])');
      assert.ok(await page.evaluate(() => document.querySelector('#overlay').hidden),
        'Escape closed the dialog without opening search');

      // Saved Messages: the entry is offered for the account's own chat, and
      // the request asks for the account's own peer, not the chat that was
      // open before it.
      await page.evaluate(() => openPeer('user:5012345678'));
      await page.waitForSelector('.msg');
      await open();
      await page.click('#scheduled-refresh');
      await finish({ ...reply, peer: 'user:5012345678', items: [item] });
      const saved = await page.evaluate(() => window.calls[window.calls.length - 1]);
      assert.deepEqual(saved, ['?peer=user%3A5012345678', 'GET', 'no-store'],
        'Saved Messages asks for the account\'s own peer key');
      assert.equal(await read('#scheduled-peer'), lang === 'ar' ? 'الرسائل المحفوظة' : 'Saved Messages');
      await page.evaluate(() => document.querySelector('#scheduled').close());

      await page.waitForFunction(() => !scheduledView);
      await page.evaluate(() => { document.querySelector('#composer').value = 'keep my draft'; });
      await page.click('#btn-plus');
      await page.click('#btn-schedule');
      await page.waitForSelector('#schedule-text:focus');
      const ahead = await page.$eval('#schedule-date', el => new Date(el.value).getTime() - Date.now());
      assert.ok(ahead >= 590000 && ahead <= 660000, 'suggest a time about ten minutes ahead');
      assert.ok(await page.$eval('#scheduled', el => el.scrollWidth <= el.clientWidth));
      assert.equal(await read('#schedule-new summary'), lang === 'ar' ? 'جدولة رسالة' : 'Schedule message');
      await page.type('#schedule-text', 'remember this');
      const setDate = value => page.$eval('#schedule-date', (el, v) => {
        el.value = v;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }, value);
      await setDate('2020-01-01T12:00');
      await page.click('#schedule-submit');
      assert.equal(await page.evaluate(() => window.schedules.length), 0);
      assert.ok(await read('#schedule-result'));
      await setDate('2035-01-04T08:30');
      assert.ok((await read('#schedule-submit')).includes(lang === 'ar' ? 'ذكّرني' : 'Remind me'));
      await page.emulateTimezone('Europe/Paris');
      await page.click('#schedule-submit');
      assert.equal(await page.evaluate(() => window.schedules.length), 0, 'a time zone change requires review');
      assert.equal(await read('#schedule-zone'), 'Europe/Paris');
      await page.emulateTimezone('Asia/Tokyo');
      await page.click('#schedule-submit');
      assert.equal(await read('#schedule-zone'), 'Asia/Tokyo');
      await page.click('#schedule-silent');
      await page.click('#schedule-submit');
      await page.waitForFunction(() => window.schedules.length === 1);
      const expected = { account: '5012345678', peer: 'user:5012345678', text: 'remember this',
        schedule_date: Date.parse('2035-01-04T08:30:00+09:00') / 1000, silent: true, repeat_period: 0 };
      // The nonce is the intent's, not the attempt's: it is sent with the
      // submission so a retry after an ambiguous receipt repeats the same one
      // rather than asking the queue for a second item.
      const payload = await page.evaluate(() => window.schedules[0][1]);
      const { nonce: firstNonce, ...firstBody } = payload;
      assert.ok(Number.isSafeInteger(firstNonce) && firstNonce > 0, `a positive intent nonce is sent: ${firstNonce}`);
      assert.deepEqual(firstBody, expected);
      assert.equal(await page.$eval('#schedule-submit', el => el.disabled), true);
      await page.evaluate(d => window.ack({ ...d, scheduled: true, peer: 'user:4' }), expected);
      await page.waitForFunction(() => !document.querySelector('#schedule-submit').disabled);
      assert.equal(await page.$eval('#schedule-text', el => el.value), expected.text);
      assert.ok(await read('#schedule-result'));
      await page.click('#schedule-submit');
      await page.waitForFunction(() => window.schedules.length === 2);
      // The first submission was never confirmed for this peer, so this is a
      // retry of the same intent and carries the same nonce.
      const retry = await page.evaluate(() => window.schedules[1][1]);
      assert.equal(retry.nonce, firstNonce, 'a retry of the same intent reuses its nonce');
      assert.deepEqual({ ...retry, nonce: undefined }, { ...expected, nonce: undefined });
      await page.evaluate(d => window.ack({ ...d, scheduled: true }), expected);
      await page.waitForFunction(() => !document.querySelector('#schedule-new').open);
      assert.equal(await page.$eval('#schedule-text', el => el.value), '');
      assert.equal(await page.$eval('#composer', el => el.value), 'keep my draft');
      assert.equal(await page.evaluate(() => window.immediate), 0);
      // The initial snapshot predates the write. Its late response must be
      // followed by a new request, even when it returns an empty queue.
      await page.evaluate(peer => window.pending.shift()({ peer, items: [], partial: false }, 200), expected.peer);
      await page.waitForFunction(() => window.pending.length === 1);
      await finish({ peer: expected.peer, items: [{ ...item, preview: expected.text }], partial: false });
      assert.equal(await read('#scheduled-items p'), expected.text);
      await page.click('#scheduled-close');
      await page.evaluate(() => { state.status.self.premium = true; });
      await open();
      await page.click('#schedule-new summary');
      assert.equal(await page.$eval('#schedule-repeat', el => el.value), '0');
      await page.select('#schedule-repeat', '604800');
      assert.equal(await page.$eval('#schedule-repeat-note', el => el.hidden), false);
      await page.type('#schedule-text', 'weekly');
      await setDate('2035-01-04T08:30');
      await page.click('#schedule-submit');
      await page.waitForFunction(() => window.schedules.length === 3);
      const weekly = { ...expected, text: 'weekly', repeat_period: 604800, silent: false };
      const weeklyPayload = await page.evaluate(() => window.schedules.at(-1)[1]);
      assert.notEqual(weeklyPayload.nonce, firstNonce, 'different text is a different intent and a different nonce');
      assert.deepEqual({ ...weeklyPayload, nonce: undefined }, { ...weekly, nonce: undefined });
      await page.evaluate(d => window.ack({ ...d, scheduled: true }), weekly);
      await page.waitForFunction(() => !document.querySelector('#schedule-new').open);
      assert.equal(await page.$eval('#schedule-repeat', el => el.value), '0');
      await page.evaluate(peer => window.pending.shift()({ peer, items: [], partial: false }, 200), weekly.peer);
      await page.waitForFunction(() => window.pending.length === 1);
      await finish({ peer: weekly.peer, items: [{ ...item, repeat_period: 604800 }], partial: false });
      assert.ok((await read('#scheduled-items strong')).includes(lang === 'ar' ? 'كل أسبوع' : 'Every week'));
      await page.click('#scheduled-close');
      await page.evaluate(() => { state.status.self.premium = false; });
      await open();
      assert.equal(await page.$eval('#schedule-repeat-options', el => el.hidden), true);
      await page.click('#scheduled-close');
      await page.emulateTimezone('America/New_York');
      for (const legacy of [false, true]) {
        assert.deepEqual(await page.evaluate(legacy => {
          const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'Temporal');
          if (legacy) Object.defineProperty(globalThis, 'Temporal', { configurable: true, value: undefined });
          try {
            return ['2035-03-11T02:30', '2035-11-04T01:30', '2035-11-04T03:30'].map(value => {
              try { return scheduleSeconds({ value }); } catch { return null; }
            });
          } finally {
            if (legacy && descriptor) Object.defineProperty(globalThis, 'Temporal', descriptor);
            else if (legacy) delete globalThis.Temporal;
          }
        }, legacy), [null, null, Date.parse('2035-11-04T03:30:00-05:00') / 1000], 'reject skipped and ambiguous wall times');
      }

      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log('Scheduled messages passed in English and Arabic including silent reminders, local time, clock changes, stale replies and draft isolation.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
