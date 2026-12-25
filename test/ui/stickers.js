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
      await page.click('#sticker-body button[data-sticker-doc="7361600000000000001"]');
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
