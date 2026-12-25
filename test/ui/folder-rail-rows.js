const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// The row spec for the folder rail, asserted rather than described: every row
// is the same box, on the same axis, whether or not it has an icon and whether
// its name is Arabic or Latin. This is the guard against a fourth alignment
// being invented later.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const url = process.argv[2] || 'http://127.0.0.1:8916/';
  const dialogs = Array.from({ length: 8 }, (_, i) => ({
    peer: { key: 'user:' + (i + 1), kind: 'user', title: 'Fixture contact ' + (i + 1) },
    dialog: { peer_key: 'user:' + (i + 1), order_ts: 8 - i, folder: 0, unread: 2 },
  }));
  const filters = [
    { id: 0 },
    // An emoji icon, a long Arabic name.
    { id: 21, title: 'مجلد مشروعات تجريبي طويل جدا', emoticon: '📚', include: ['user:1'] },
    // No icon at all, a long Latin name: this row is the one that used to slide
    // its name into the icon's place.
    { id: 22, title: 'Independent project folder with a long name', include: ['user:2'] },
    // A short name with no icon, so the axis is checked without a long label.
    { id: 23, title: 'work' },
    // A placeholder title is not a name: "." and "" are what a folder left
    // half-made looks like, and the row used to be a bare dot.
    { id: 24, title: '.' },
    { id: 25, title: '' },
    { id: 26, title: '...' },
    // An emoji is a name someone chose. Two of them must not collapse into the
    // same fallback, which is what a letters-and-digits-only rule did.
    { id: 27, title: '🎬' },
    { id: 28, title: '📚' },
  ];
  try {
    for (const [lang, width] of [['en', 1120], ['ar', 1120], ['en', 380], ['ar', 380]]) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      try {
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.setViewport({ width, height: width < 900 ? 570 : 780 });
        await page.evaluateOnNewDocument((lang) => localStorage.setItem('uno-lang', lang), lang);
        await page.setRequestInterception(true);
        page.on('request', req => {
          const dest = new URL(req.url());
          if (dest.origin !== new URL(url).origin) return req.abort();
          if (dest.pathname !== '/api/dialogs') return req.continue();
          return req.respond({ contentType: 'application/json', body: JSON.stringify({ dialogs, chat_folders: { filters } }) });
        });
        await page.goto(url, { waitUntil: 'networkidle2' });
        await page.waitForSelector('#folders .chip', { visible: true });
        // The sidebar is the only placement now: the strip above the chat list
        // and the folder-position switch went with it.
        assert.deepEqual(errors, [], lang + ' ' + width + ' raised no page error');

        const rows = await page.$$eval('#folders .chip', (chips) => chips.map((chip) => {
          const label = chip.querySelector('.folder-label');
          const box = chip.getBoundingClientRect();
          const text = label.getBoundingClientRect();
          const icon = chip.querySelector('.folder-icon');
          return {
            id: chip.dataset.folder,
            height: Math.round(box.height),
            x: Math.round(box.left),
            width: Math.round(box.width),
            labelX: Math.round(text.left),
            labelWidth: Math.round(text.width),
            dir: getComputedStyle(label).direction,
            hasIconEl: !!icon,
            hasIcon: !!icon && getComputedStyle(icon).display !== 'none',
            label: label.textContent,
            active: chip.classList.contains('active'),
          };
        }));
        const name = lang + ' ' + width;
        assert.ok(rows.length >= 4, name + ' drew every folder: ' + rows.length);
        assert.equal(new Set(rows.map(r => r.height)).size, 1,
          name + ' every row is one height: ' + rows.map(r => r.height).join('/'));
        assert.equal(new Set(rows.map(r => r.x)).size, 1,
          name + ' every row starts at the same edge: ' + rows.map(r => r.x).join('/'));
        assert.equal(new Set(rows.map(r => r.width)).size, 1,
          name + ' every row is the same width: ' + rows.map(r => r.width).join('/'));
        // The axis: the label starts at one x in every row, in both directions,
        // with or without an icon.
        assert.equal(new Set(rows.map(r => r.labelX)).size, 1,
          name + ' labels start on one axis: ' + rows.map(r => r.id + '@' + r.labelX).join(' '));
        assert.equal(new Set(rows.map(r => r.labelWidth)).size, 1,
          name + ' labels are one width, so no row is a different shape');
        // A row with no icon must keep the icon's place rather than take it.
        const bare = rows.find(r => r.id === 'telegram:22');
        const iconed = rows.find(r => r.id === 'telegram:21');
        assert.ok(bare && iconed, name + ' both rows are drawn');
        // Every row fills the icon column with one thing or the other - the
        // icon when there is one, the empty slot when there is not - so the
        // label never moves into the icon's place.
        for (const row of rows) {
          // A row always has a name to read. A title with no letters or digits
          // in it is a placeholder, and the row says "Folder" rather than
          // showing a bare dot.
          assert.ok(/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(row.label), name + ' ' + row.id + ' has a readable name: ' + JSON.stringify(row.label));
          assert.notEqual(row.label.trim(), '.', name + ' ' + row.id + ' is not a bare dot');
          if (row.id === 'telegram:27' || row.id === 'telegram:28') {
            assert.notEqual(row.label, 'Folder', name + ' ' + row.id + ' keeps its emoji name');
          }
        }
        assert.equal(bare.labelX, iconed.labelX, name + ' the rows line up on one axis');
        // The narrow-width rule went with the strip and the rail: the sidebar is
        // one width until the person collapses it, so at 380px it still draws
        // icons and labels, and the axis is the same one it has at 1120px.
        if (width < 900) {
          assert.equal(rows.every(r => r.hasIcon === true), true,
            name + ' the sidebar still draws every row icon this narrow');
          assert.equal(new Set(rows.map(r => r.labelX)).size, 1,
            name + ' the labels stay on one axis this narrow');
          // Below 520 the window decides the width, so the sidebar renders
          // compact there whatever the stored preference says.
          const sidebar = await page.$eval('#sidebar', (el) => Math.round(el.getBoundingClientRect().width));
          assert.equal(sidebar, width < 520 ? 60 : 184,
            name + ' the sidebar width follows the window below 520 and the choice above it');
        }
        // The applied row is the same box as its neighbours, not a different one.
        const active = rows.filter(r => r.active);
        assert.equal(active.length, 1, name + ' exactly one row is applied');
        assert.equal(active[0].height, rows[0].height, name + ' the applied row is the same height');
        assert.equal(active[0].x, rows[0].x, name + ' the applied row starts at the same edge');
        assert.equal(active[0].width, rows[0].width, name + ' the applied row is the same width');
        // Direction: each label aligns by its own direction inside that one axis.
        const arabic = rows.find(r => r.id === 'telegram:21');
        const latin = rows.find(r => r.id === 'telegram:22');
        assert.equal(arabic.dir, 'rtl', name + ' the Arabic name runs right to left');
        assert.equal(latin.dir, 'ltr', name + ' the Latin name runs left to right');
      } finally {
        // The checks above are the verdict. A browser that has already exited
        // is a teardown race, not a failed assertion, and it must not turn a
        // pass into a red build - but any other close error still escapes.
        await context.close().catch((error) => {
          if (!/Connection closed|Target closed/i.test(error.message)) throw error;
        });
      }
    }

    // Two states a real person meets and nobody had photographed: a fresh
    // account with only the built-in folders, and more folders than the rail
    // has room for. The second is where a card used to run under the settings
    // button, which is the one thing the rail must never hide.
    const openRail = async (settings) => {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.setViewport({ width: 1120, height: settings.height || 700 });
      await page.evaluateOnNewDocument((lang) => localStorage.setItem('uno-lang', lang), settings.lang || 'en');
      await page.setRequestInterception(true);
      page.on('request', (req) => {
        const dest = new URL(req.url());
        if (dest.origin !== new URL(url).origin) return req.abort();
        if (dest.pathname !== '/api/dialogs') return req.continue();
        return req.respond({
          contentType: 'application/json',
          body: JSON.stringify({ dialogs, chat_folders: { filters: settings.filters } }),
        });
      });
      await page.goto(url, { waitUntil: 'networkidle2' });
      await page.waitForSelector('#folders .chip', { visible: true });
      return { page, errors, context };
    };
    // A card the list clips away is not drawn over anything, so the overlap is
    // measured against the part of the card the list actually shows.
    const cardsOverSettings = (page) => page.evaluate(() => {
      const btn = document.querySelector('#btn-settings').getBoundingClientRect();
      const list = document.querySelector('#folders').getBoundingClientRect();
      return [...document.querySelectorAll('#folders .chip')].filter((chip) => {
        const r = chip.getBoundingClientRect();
        const top = Math.max(r.top, list.top);
        const bottom = Math.min(r.bottom, list.bottom);
        return bottom > top && bottom > btn.top && top < btn.bottom && r.right > btn.left && r.left < btn.right;
      }).length;
    });

    {
      // A fresh account: Telegram's built-in folders and nothing custom.
      const { page, errors, context } = await openRail({ filters: [{ id: 0 }] });
      try {
        const labels = await page.$$eval('#folders .chip .folder-label', (els) => els.map((el) => el.textContent));
        const heights = await page.$$eval('#folders .chip', (els) => els.map((el) => Math.round(el.getBoundingClientRect().height)));
        assert.ok(labels.length >= 5, 'a fresh account draws its built-in folders: ' + JSON.stringify(labels));
        assert.equal(new Set(heights).size, 1, 'the built-in cards are one height: ' + heights.join('/'));
        assert.equal(await cardsOverSettings(page), 0, 'no card sits over the settings button on a fresh account');
        assert.deepEqual(errors, [], 'a fresh account raises no page error');
      } finally { await context.close(); }
    }

    {
      // More folders than fit: the list scrolls, the settings button stays
      // clear, and the last card can be reached.
      const many = [{ id: 0 },
        ...Array.from({ length: 16 }, (_, i) => ({ id: 31 + i, title: 'Project ' + (31 + i), emoticon: i % 3 === 0 ? '📁' : '' }))];
      const { page, errors, context } = await openRail({ filters: many, height: 620 });
      try {
        const box = await page.$eval('#folders', (el) => ({ scroll: el.scrollHeight, client: el.clientHeight }));
        assert.ok(box.scroll > box.client, 'more folders than fit makes the list scroll: ' + JSON.stringify(box));
        assert.equal(await cardsOverSettings(page), 0, 'no card is drawn over the settings button when the rail overflows');
        // Set and read in one evaluate: the app redraws the chips on live
        // updates, and a redraw between two round trips would reset the scroll
        // and make a scrollable list look unscrollable.
        const scrolled = await page.$eval('#folders', (el) => {
          el.scrollTop = el.scrollHeight;
          return Math.round(el.scrollTop);
        });
        assert.ok(scrolled > 0, 'the overflowing list actually scrolls, scrollTop ' + scrolled);
        const last = await page.evaluate(() => {
          const el = document.querySelector('#folders');
          const chips = [...el.querySelectorAll('.chip')];
          const chip = chips[chips.length - 1].getBoundingClientRect();
          const list = el.getBoundingClientRect();
          const btn = document.querySelector('#btn-settings').getBoundingClientRect();
          return {
            visible: chip.bottom <= list.bottom + 1 && chip.top >= list.top - 1,
            overButton: Math.min(chip.bottom, list.bottom) > Math.max(chip.top, list.top) &&
              Math.min(chip.bottom, list.bottom) > btn.top && Math.max(chip.top, list.top) < btn.bottom,
            listBottom: Math.round(list.bottom), cardBottom: Math.round(chip.bottom), buttonTop: Math.round(btn.top),
          };
        });
        assert.equal(last.visible, true, 'scrolling reaches the last card: ' + JSON.stringify(last));
        // A resize is not a choice: the rail keeps the position the person put
        // it in instead of snapping back to the applied folder.
        const before = await page.$eval('#folders', (el) => Math.round(el.scrollTop));
        await page.setViewport({ width: 1120, height: 560 });
        await new Promise((r) => setTimeout(r, 150));
        await page.setViewport({ width: 1120, height: 620 });
        await new Promise((r) => setTimeout(r, 150));
        const after = await page.$eval('#folders', (el) => Math.round(el.scrollTop));
        assert.ok(after > 0 && Math.abs(after - before) <= 8,
          'the rail keeps its scroll position across a resize: before ' + before + ', after ' + after);
        assert.equal(last.overButton, false, 'the last card stays clear of the settings button: ' + JSON.stringify(last));
        assert.deepEqual(errors, [], 'an overflowing rail raises no page error');
      } finally { await context.close(); }
    }

    // A classic scrollbar needs its own space even in the 60px rail.
    // Reserve a real non-overlay gutter in headless Chromium; the native
    // WebView2 proof separately observes the system's actual scrollbar.
    for (const lang of ['en', 'ar']) {
      const many = [{ id: 0 },
        ...Array.from({ length: 20 }, (_, i) => ({
          id: 51 + i, title: 'Uno ' + i + ' مجلد', include: ['user:2'],
        }))];
      const { page, errors, context } = await openRail({ filters: many, height: 620, lang });
      try {
        await page.click('#btn-sidebar-collapse');
        await page.waitForFunction(() => Math.abs(document.querySelector('#sidebar').getBoundingClientRect().width - 60) < 1);
        await page.addStyleTag({ content: '#folders { scrollbar-gutter: stable !important; scrollbar-width: thin !important; }' });
        const result = await page.$eval('#folders', (list) => {
          const bounds = list.getBoundingClientRect();
          const left = bounds.left + list.clientLeft;
          const right = left + list.clientWidth;
          const rows = [...list.querySelectorAll('.chip')];
          const bad = [];
          for (const row of rows) {
            row.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
            const r = row.getBoundingClientRect();
            const icon = row.querySelector('.folder-icon')?.getBoundingClientRect();
            const y = (r.top + r.bottom) / 2;
            const hit = (x) => row.contains(document.elementFromPoint(x, y));
            if (Math.abs(r.width - 44) > 1 || r.left < left - 1 || r.right > right + 1 ||
                !icon?.width || !hit(r.left + 2) || !hit(r.right - 2)) {
              bad.push({ id: row.dataset.folder, left: r.left, right: r.right });
            }
          }
          const last = rows[rows.length - 1].getBoundingClientRect();
          return { gutter: list.offsetWidth - list.clientWidth, client: list.clientWidth,
            scrollable: list.scrollHeight > list.clientHeight, reachedLast: last.bottom <= bounds.bottom + 1,
            bad };
        });
        assert.ok(result.gutter >= 8, lang + ' actual classic gutter: ' + JSON.stringify(result));
        assert.ok(result.scrollable && result.reachedLast, lang + ' scroll reaches last row');
        assert.deepEqual(result.bad, [], lang + ' full compact hit area inside scrollbar-adjusted viewport: ' + JSON.stringify(result));
        assert.equal(await cardsOverSettings(page), 0);
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    }

    console.log('Every rail row is one box on one axis, with or without an icon, in both directions; a fresh account and an overflowing rail keep the settings button clear.');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exit(1); });
