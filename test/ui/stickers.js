// The sticker picker in the composer.
//
// The interesting cases are the ones a screenshot cannot argue with: the panel
// fits its window in both directions, the pack strip runs the way the interface
// does, a sticker without a preview draws as an empty cell rather than a broken
// picture, and a click sends the document the cell named.
//
//   node test/ui/stickers.js http://127.0.0.1:8901/#peer=user:1
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');
const { overflow } = require('./overflow');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox'],
  });
  const failures = [];
  const check = (name, ok, detail) => {
    if (!ok) failures.push(`${name}${detail ? `: ${detail}` : ''}`);
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` [${detail}]` : ''}`);
  };
  try {
    for (const [width, height, lang, theme] of [
      [1000, 700, 'en', 'telegram-dark'],
      [480, 700, 'ar', 'telegram-dark'],
      [1000, 700, 'ar', 'telegram-light'],
    ]) {
      const page = await browser.newPage();
      await page.setViewport({ width, height, deviceScaleFactor: 1 });
      await page.evaluateOnNewDocument((lang, theme) => {
        localStorage.setItem('uno-lang', lang);
        localStorage.setItem('uno-theme', theme);
        localStorage.setItem('uno-theme-followed-default', '1');
        // The picker remembers the last pack under the profile's own key, so
        // every case starts from the same state.
        for (const key of Object.keys(localStorage)) {
          if (key.includes('sticker-pack')) localStorage.removeItem(key);
        }
      }, lang, theme);
      await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
      await page.waitForSelector('#btn-sticker', { visible: true });
      const label = `${lang} ${width}x${height}`;

      const button = await page.$eval('#btn-sticker', (el) => {
        const r = el.getBoundingClientRect();
        return { label: el.getAttribute('aria-label'), w: Math.round(r.width), h: Math.round(r.height) };
      });
      check(`${label}: the sticker button is labelled in the interface language`,
        button.label === (lang === 'ar' ? 'الملصقات' : 'Stickers'), button.label);
      check(`${label}: the sticker button is the same 48px box as the other two`,
        button.w === 48 && button.h === 48, `${button.w}x${button.h}`);

      const batches = [];
      page.on('request', req => {
        const url = new URL(req.url());
        if (url.pathname === '/api/sticker') batches.push(url.searchParams.get('doc'));
      });
      await page.click('#btn-sticker');
      await page.waitForSelector('#sticker-pop:not([hidden])', { visible: true });
      await page.waitForSelector('#sticker-packs [data-sticker-set]', { visible: true });
      await page.waitForSelector('#sticker-body [data-sticker-doc="6361600000000000002"] img');

      const packs = await page.evaluate(() => [...document.querySelectorAll('#sticker-packs [data-sticker-set]')]
        .map((b) => ({ id: b.dataset.stickerSet, title: b.textContent.trim(), x: Math.round(b.getBoundingClientRect().x), selected: b.getAttribute('aria-selected') })));
      check(`${label}: both installed packs are listed`, packs.length === 2, packs.map((p) => p.title).join(' | '));
      check(`${label}: the first pack is the one drawn`, packs[0].selected === 'true');
      if (lang === 'ar') {
        check(`${label}: the pack strip starts at the right in Arabic`,
          packs[0].x > packs[1].x, `${packs[0].x} then ${packs[1].x}`);
      }

      const cells = await page.evaluate(() => [...document.querySelectorAll('#sticker-body button[data-sticker-doc]')]
        .map((b) => ({ doc: b.dataset.stickerDoc, img: !!b.querySelector('img'), missing: !!b.querySelector('.sticker-missing'), label: b.getAttribute('aria-label') })));
      check(`${label}: the pack's four stickers are drawn`, cells.length === 4, cells.map((c) => c.doc).join(','));
      check(`${label}: two of them carry a picture`, cells.filter((c) => c.img).length === 2);
      check(`${label}: the animated sticker with no preview draws an empty cell, not a broken image`,
        cells.filter((c) => c.doc === '6361600000000000003').every((c) => !c.img && c.missing));
      check(`${label}: a cell is named by the sticker's emoji`, cells[0].label.length > 0, cells[0].label);

      check(label + ' retries only the deferred picture once',
        batches.join('|') === '6361600000000000001,6361600000000000002,6361600000000000004,6361600000000000003|6361600000000000002',
        JSON.stringify(batches));
      const panel = await page.$eval('#sticker-pop', (el) => {
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.x), right: Math.round(r.right), w: Math.round(r.width), h: Math.round(r.height), bg: getComputedStyle(el).backgroundColor };
      });
      check(`${label}: the panel stays inside the window`,
        panel.x >= 0 && panel.right <= width, `${panel.x}..${panel.right} of ${width}`);
      const over = await overflow(page, '#sticker-pop');
      check(`${label}: the panel does not clip its contents`, !over.horizontal, JSON.stringify(over));

      const mutations = [];
      page.on('request', req => {
        if (new URL(req.url()).pathname === '/api/sticker-collection') mutations.push(JSON.parse(req.postData()));
      });
      // The old grid remains visible until Telegram acknowledges a change.
      // A matching cell (or an idle picker) alone can describe the old state.
      const commitChange = async (selector, action) => {
        const [response] = await Promise.all([
          page.waitForResponse(res => new URL(res.url()).pathname === '/api/sticker-collection' &&
            JSON.parse(res.request().postData()).action === action),
          page.click(selector),
        ]);
        assert.ok(response.ok(), action + ' response ' + response.status());
        await page.waitForSelector('#sticker-pop:not([aria-busy])');
      };
      const collection = async (value, id) => {
        await page.select('#sticker-source', value);
        const selector = '#sticker-body button[data-sticker-doc="' + id + '"]';
        await page.waitForSelector(selector, {visible:true});
        return selector;
      };
      const recent = await collection('recent', '6361600000000000001');
      assert.ok(await page.$eval('#sticker-packs', el => el.hidden));
      await page.click('#sticker-manage');
      await commitChange(recent, 'favorite');
      assert.deepEqual(mutations, [{action:'favorite', doc:'6361600000000000001'}]);
      await page.click('#sticker-manage');
      await page.click('#sticker-clear');
      await page.waitForSelector('#action-confirm[open]');
      await page.click('#action-confirm-cancel');
      assert.equal(mutations.length, 1);
      await page.click('#sticker-clear');
      await page.waitForSelector('#action-confirm[open]');
      await commitChange('#action-confirm-approve', 'clear-recent');
      await page.waitForSelector(recent);
      assert.equal(mutations.at(-1).action, 'clear-recent');
      const favorite = await collection('favorites', '6361600000000000002');
      await page.click('#sticker-manage');
      await commitChange(favorite, 'unfavorite');
      assert.equal(mutations.at(-1).action, 'unfavorite');
      const gif = await collection('gifs', '7361600000000000002');
      assert.equal(await page.$eval(gif, el => el.title), 'GIF 1');
      await page.click('#sticker-manage');
      await page.click(gif);
      await page.waitForSelector('#action-confirm[open]');
      await commitChange('#action-confirm-approve', 'remove-gif');
      assert.deepEqual(mutations.at(-1), {action:'remove-gif', doc:'7361600000000000002'});
      const queries = [];
      page.on('request', req => {
        if (new URL(req.url()).pathname === '/api/sticker-search') queries.push(JSON.parse(req.postData()));
      });
      await page.select('#sticker-source', 'search');
      await page.type('#sticker-query', 'cat');
      assert.equal(queries.length, 0, 'typing alone never submits the search');
      await page.keyboard.press('Enter');
      await page.waitForSelector('#sticker-body [title="Match"]');
      await page.$eval('#sticker-query', el => el.value = '😺');
      await page.click('#sticker-find');
      await page.waitForSelector('#sticker-body [title="Match"]');
      assert.deepEqual(queries, [{query:'cat',emoji:'',lang}, {query:'',emoji:'😺',lang}]);
      await collection('packs', '6361600000000000001');
      assert.equal(await page.$eval('#sticker-query', el => el.value), '');
      check(label + ': sticker collections and saved GIF controls', mutations.length === 4);

      // Switching packs.
      await page.click('#sticker-packs [data-sticker-set="5361600000000000002"]');
      await page.waitForSelector('#sticker-body [data-sticker-doc="7361600000000000001"] img');
      const switched = await page.evaluate(() => ({
        cells: [...document.querySelectorAll('#sticker-body button[data-sticker-doc]')].map((b) => b.dataset.stickerDoc),
        selected: document.querySelector('#sticker-packs [aria-selected="true"]')?.dataset.stickerSet,
      }));
      check(`${label}: switching to the second pack draws its stickers`,
        switched.selected === '5361600000000000002' && switched.cells.join(',') === '7361600000000000001,7361600000000000002', `${switched.selected}: ${switched.cells.join(',')}`);

      // Sending. The request the page makes is the evidence: a harness that
      // read the page's own state could not tell a sticker that went from one
      // that only looked like it did.
      const rowsBefore = await page.evaluate(() => document.querySelectorAll('#messages .msg').length);
      const sends = [];
      page.on('request', (req) => {
        if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/send-sticker') {
          sends.push(JSON.parse(req.postData() || '{}'));
        }
      });
      await page.$eval('#confirm-sticker', el => { el.checked = !el.checked; el.dispatchEvent(new Event('change')); });
      const chosenSticker = '#sticker-body button[data-sticker-doc="7361600000000000001"]';
      await page.click(chosenSticker);
      await page.waitForSelector('#action-confirm[open]');
      assert.equal(sends.length, 0);
      await page.click('#action-confirm-cancel');
      await page.waitForSelector(chosenSticker + ':not([aria-disabled])');
      assert.equal(sends.length, 0, 'cancelling leaves the sticker in the picker');
      await page.click(chosenSticker);
      await page.waitForSelector('#action-confirm[open]');
      await page.click('#action-confirm-approve');
      await page.$eval('#confirm-sticker', el => { el.checked = !el.checked; el.dispatchEvent(new Event('change')); });
      await page.waitForSelector('#sticker-pop[hidden]');
      check(`${label}: the click sent exactly one sticker`, sends.length === 1, `${sends.length} requests`);
      check(`${label}: it sent the document the cell named`,
        sends.length === 1 && sends[0].doc === '7361600000000000001', JSON.stringify(sends[0] || null));
      check(`${label}: it sent no caption and named the open chat`,
        sends.length === 1 && !sends[0].text && typeof sends[0].peer === 'string' && sends[0].peer.length > 0,
        JSON.stringify(sends[0] || null));
      check(`${label}: the picker closed after the send`,
        await page.$eval('#sticker-pop', (el) => el.hidden));
      const rowsAfter = await page.evaluate(() => document.querySelectorAll('#messages .msg').length);
      check(`${label}: a row appeared in the conversation`, rowsAfter === rowsBefore + 1, `${rowsBefore} then ${rowsAfter}`);

      // Escape closes it again.
      await page.click('#btn-sticker');
      await page.waitForSelector('#sticker-pop:not([hidden])', { visible: true });
      await page.waitForSelector('#sticker-packs [aria-selected="true"][data-sticker-set="5361600000000000002"]');
      check(label + ' remembers the exact second pack', await page.evaluate(() =>
        localStorage.getItem(profileKey('sticker-pack')) === '5361600000000000002'));
      await page.keyboard.press('Escape');
      await page.waitForSelector('#sticker-pop[hidden]');
      check(`${label}: Escape closes the picker`, await page.$eval('#sticker-pop', (el) => el.hidden));

      // Plain keyboard input, not clicks/focus on the controls under test. The
      // tabs sit below the grid; moving focus alone must not fetch a pack or send.
      const setLoads = [];
      page.on('request', req => {
        const url = new URL(req.url());
        if (url.pathname === '/api/sticker-set') setLoads.push(url.searchParams.get('set'));
      });
      const focus = () => page.evaluate(() => document.activeElement?.dataset.stickerSet ||
        document.activeElement?.dataset.stickerDoc || document.activeElement?.id);
      const first = packs[0].id, second = packs[1].id;
      const stops = () => page.$$eval('#sticker-pop [tabindex="0"]', nodes =>
        nodes.map(node => node.dataset.stickerDoc || node.dataset.stickerSet));
      const panelPack = () => page.$eval('#sticker-body', panel =>
        document.getElementById(panel.getAttribute('aria-labelledby'))?.dataset.stickerSet);
      await page.keyboard.press('Enter'); // Escape above returned to the original trigger.
      await page.waitForSelector('#sticker-body [data-sticker-doc="7361600000000000001"]');
      await page.keyboard.press('Tab');
      assert.equal(await focus(), '7361600000000000001', label + ': Tab reaches a sendable sticker');
      await page.keyboard.press('Tab');
      assert.equal(await focus(), second, label + ': a second Tab reaches the pack strip');
      assert.deepEqual(await stops(), ['7361600000000000001', second]);
      assert.equal(await panelPack(), second);
      const before = setLoads.length;
      await page.keyboard.press(lang === 'ar' ? 'ArrowRight' : 'ArrowLeft');
      assert.equal(await focus(), first, label + ': arrow reaches the neighboring pack');
      assert.deepEqual(await stops(), ['7361600000000000001', first]);
      assert.equal(await panelPack(), second, 'focus is not activation');
      assert.equal(await page.$eval('#sticker-packs [aria-selected="true"]', el => el.dataset.stickerSet), second);
      await page.keyboard.press('End');
      assert.equal(await focus(), second);
      await page.keyboard.press('Home');
      assert.equal(await focus(), first);
      assert.equal(setLoads.length, before, label + ': moving between tabs fetched no packs');
      await page.keyboard.press('Enter');
      await page.waitForSelector('#sticker-body [data-sticker-doc="6361600000000000001"]');
      assert.equal(await focus(), first, label + ': activating a pack kept keyboard focus');
      assert.equal(await panelPack(), first);
      assert.deepEqual(setLoads.slice(before), [first]);
      const forward = lang === 'ar' ? 'ArrowLeft' : 'ArrowRight';
      await page.keyboard.press('ArrowUp');
      assert.equal(await focus(), cells[0].doc);
      await page.keyboard.press(forward);
      assert.equal(await focus(), cells[1].doc, label + ': physical direction follows the grid');
      assert.deepEqual(await stops(), [cells[1].doc, first]);
      await page.keyboard.press('End');
      assert.equal(await focus(), cells.at(-1).doc);
      await page.keyboard.press(forward);
      assert.equal(await focus(), cells.at(-1).doc, label + ': the row does not wrap');
      await page.keyboard.press('ArrowDown');
      assert.equal(await focus(), first, label + ': below the last row is the selected pack');

      // A second, partial row exercises vertical moves and non-wrapping row
      // boundaries in the production grid, using two extra synthetic stickers.
      await page.evaluate(docs => paintStickerGrid(docs.map(doc => ({ doc }))),
        [...cells.map(cell => cell.doc), '60005', '60006']);
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('ArrowDown');
      assert.equal(await focus(), '60005');
      await page.keyboard.press(forward);
      assert.equal(await focus(), '60006');
      await page.keyboard.press('ArrowUp');
      assert.equal(await focus(), cells[1].doc);
      await page.keyboard.press(forward);
      await page.keyboard.press('ArrowDown');
      assert.equal(await focus(), '60006', label + ': missing column clamps to the last cell');
      await page.keyboard.press('ArrowDown');
      assert.equal(await focus(), first);
      await page.keyboard.down('Shift');
      await page.keyboard.press('End');
      await page.keyboard.up('Shift');
      assert.equal(await focus(), first);
      await page.keyboard.press('ArrowUp');
      assert.equal(await focus(), cells[0].doc);
      await page.evaluate(() => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'End', keyCode: 229, bubbles: true, cancelable: true,
      })));
      assert.equal(await focus(), cells[0].doc, 'IME processing leaves focus alone');
      assert.deepEqual(setLoads.slice(before), [first], 'grid navigation did not reload the pack');
      assert.equal(sends.length, 1, label + ': navigation never sends');
      await page.keyboard.press(forward);
      await page.keyboard.press('Space');
      await page.waitForSelector('#sticker-pop[hidden]');
      assert.equal(sends.length, 2, label + ': native Space sent exactly one additional sticker');
      assert.equal(sends[1].doc, cells[1].doc);
      assert.equal(await focus(), 'btn-sticker');
      await page.keyboard.press('Enter');
      await page.waitForSelector('#sticker-body [data-sticker-doc="6361600000000000001"]');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      assert.equal(await focus(), first);
      await page.keyboard.press('Tab');
      assert.equal(await focus(), 'sticker-source');
      await page.keyboard.press('Tab');
      assert.equal(await focus(), 'sticker-manage');
      await page.keyboard.press('Tab');
      assert.equal(await page.$eval('#sticker-pop', el => el.contains(document.activeElement)), false,
        label + ': Tab can leave the picker; no focus trap');
      assert.equal(sends.length, 2);
      console.log('ok  ' + label + ': keyboard-only pack switching and sticker selection/send');

      if (width === 1000 && lang === 'en') {
        // Hold the real synthetic send. Repeated activations must not double
        // send; a server error must leave the cell available for a keyboard retry.
        await page.focus('#composer');
        await page.focus('#btn-sticker');
        await page.keyboard.press('Enter');
        await page.waitForSelector('#sticker-body [data-sticker-doc="6361600000000000001"]');
        await page.keyboard.press('Tab');
        const pending = [];
        await page.setRequestInterception(true);
        const intercept = req => {
          if (new URL(req.url()).pathname === '/api/send-sticker') pending.push(req);
          else void req.continue();
        };
        page.on('request', intercept);
        try {
          for (const action of ['stay', 'next cell', 'change pack']) {
            await page.keyboard.press('Home');
            const start = sends.length;
            const sent = page.waitForRequest(req => new URL(req.url()).pathname === '/api/send-sticker');
            await page.keyboard.press('Space');
            await sent;
            assert.equal(await focus(), cells[0].doc, 'focused sticker stays reachable while sending');
            assert.equal(await page.$eval('#sticker-body :focus', el => el.getAttribute('aria-disabled')), 'true');
            await page.keyboard.press('Space');
            await page.keyboard.press('Enter');
            if (action === 'next cell') await page.keyboard.press(forward);
            if (action === 'change pack') {
              await page.keyboard.press('ArrowDown');
              await page.keyboard.press('End');
              await page.keyboard.press('Enter');
              await page.waitForSelector('#sticker-body [data-sticker-doc="7361600000000000001"]');
            }
            assert.equal(pending.length, 1, 'only the explicit first send is pending');
            const done = page.waitForResponse(r => new URL(r.url()).pathname === '/api/send-sticker');
            await pending.shift().respond({ status: 502, contentType: 'application/json',
              body: JSON.stringify({ error: 'Fixture: send refused' }) });
            await (await done).text();
            if (action === 'change pack') {
              await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
              assert.equal(await focus(), second);
              assert.equal(await panelPack(), second);
              assert.equal(await page.$eval('#sticker-status', el => el.hidden), true, 'stale error stays out of the new pack');
            } else {
              await page.waitForFunction(() => !document.querySelector('#sticker-status').hidden);
              assert.equal(await focus(), cells[action === 'next cell' ? 1 : 0].doc, 'failure neither loses nor takes focus');
            }
            assert.equal(sends.length, start + 1);
          }
        } finally {
          for (const req of pending) await req.abort().catch(() => {});
          page.off('request', intercept);
          await page.setRequestInterception(false);
        }
        await page.keyboard.press('Escape');
        assert.equal(await focus(), 'btn-sticker');
        console.log('ok   refused sends: guarded activation, keyboard retry, moved focus and stale pack');
      }

      // A late response for the very same set must lose to a newer opening.
      if (width === 1000 && lang === 'en') {
        const races = await page.evaluate(async () => {
          const real = api, peer = state.active, account = state.status.self.id;
          const set = '5361600000000000002', doc = '7361600000000000001';
          const pop = document.querySelector('#sticker-pop');
          const results = {};
          const open = () => {
            pop.hidden = false;
            stickerCurrent = textSendView(state.active);
          };
          const ready = { stickers: [{ doc, alt: 'Latest' }, { doc: 5361600000000000001 }, { doc: '01' }] };
          try {
            open();
            let release;
            api = () => new Promise(resolve => { release = resolve; });
            const old = openStickerSet(set);
            closeStickers();
            open();
            api = async () => ready;
            await openStickerSet(set);
            release({ stickers: [] });
            await old;
            results.reopened = stickerButtons().length === 1 && stickerButtons()[0].dataset.stickerDoc === doc;
            results.strict = ['0', '01', '9223372036854775808', '-1', '1e3', 1, 5361600000000000001]
              .every(id => !stickerID(id)) && stickerID('9223372036854775807');
            for (const reason of ['close', 'peer', 'account', 'reopen', 'budget']) {
              open();
              stickerArt.clear();
              let requests = 0;
              let started;
              const pending = new Promise(resolve => { started = resolve; });
              api = async path => {
                if (path.startsWith('/api/sticker-set?')) return ready;
                requests++;
                if (requests > 1) return { stickers: {}, deferred: [doc] };
                return new Promise(resolve => { release = resolve; started(); });
              };
              const loading = openStickerSet(set);
              await pending;
              if (reason === 'peer') state.active = 'channel:999';
              if (reason === 'account') state.status.self.id++;
              if (reason === 'close') closeStickers();
              if (reason === 'reopen') {
                api = async () => ({ stickers: [] });
                await openStickerSet(set);
              }
              release({ stickers: {}, deferred: [doc] });
              await loading;
              results[reason] = requests === (reason === 'budget' ? 2 : 1) && !stickerArt.has(doc);
              state.active = peer;
              state.status.self.id = account;
            }
          } finally {
            api = real;
            closeStickers();
            state.active = peer;
            state.status.self.id = account;
          }
          return results;
        });
        for (const [name, ok] of Object.entries(races)) check('sticker ownership / ' + name, ok);
      }

      await page.close();
    }
  } finally {
    await browser.close();
  }
  if (failures.length) {
    console.error(`\n${failures.length} failed:\n- ${failures.join('\n- ')}`);
    process.exit(1);
  }
  console.log('\nall sticker checks passed');
})();
