const assert = require('node:assert/strict');
const path = require('node:path');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const url = process.argv[2] || 'http://127.0.0.1:8901/';
  const titles = ['مجلد مشروعات تجريبي طويل <b>', 'Independent project folder with a long name'];
  const dialogs = Array.from({ length: 102 }, (_, i) => ({
    peer: { key: 'user:' + (i + 1), kind: 'user', title: 'Fixture contact ' + (i + 1) },
    dialog: { peer_key: 'user:' + (i + 1), order_ts: 102 - i, folder: 0, unread: 3 },
  }));
  const filters = [{ id: 0 },
    { id: 12, title: titles[0], emoticon: '📚', non_contacts: true, contacts: true },
    { id: 13, title: titles[1], include: ['user:1'] },
    { id: 14, title: 'Fixture archive' },
  ];
  const arabic = '#folders [data-folder="telegram:12"]';
  const english = '#folders [data-folder="telegram:13"]';
  try {
    for (const [lang, theme, width] of [
      ['en', 'telegram-light', 1120], ['ar', 'telegram-dark', 1120],
      ['en', 'telegram-dark', 380], ['ar', 'telegram-light', 380],
    ]) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      try {
        const writes = [], errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.setViewport({ width, height: width < 900 ? 570 : 780 });
        await page.evaluateOnNewDocument((lang, theme) => {
          localStorage.setItem('uno-lang', lang);
          // Chosen, not defaulted, so the one-time move of the old default stays out of it.
          localStorage.setItem('uno-theme', theme);
          localStorage.setItem('uno-theme-followed-default', '1');
        }, lang, theme);
        await page.setRequestInterception(true);
        page.on('request', req => {
          const dest = new URL(req.url());
          if (dest.origin !== new URL(url).origin) return req.abort();
          if (/^\/api\/(?:read|dialog\/action)$/.test(dest.pathname)) writes.push(dest.pathname);
          if (dest.pathname !== '/api/dialogs') return req.continue();
          return req.respond({ contentType: 'application/json', body: JSON.stringify({
            dialogs, chat_folders: { filters },
          }) });
        });
        await page.goto(url, { waitUntil: 'networkidle2' });
        await page.waitForSelector(arabic, { visible: true });
        // Below 520 the window forces the compact width. The expanded row is
        // still reachable by hand, and that is the shape this pass measures.
        if (await page.$eval('#sidebar', el => el.dataset.width) === 'compact') {
          await page.click('#btn-sidebar-collapse');
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        }
        await page.focus(arabic);
        await page.keyboard.press('Enter');
        assert.equal(await page.$eval(arabic, el => el.getAttribute('aria-pressed')), 'true');
        // One placement now. The strip above the chat list and the folder-position
        // switch went with the rail; the sidebar is the only host, so this is a
        // single pass rather than a matrix over a setting that no longer exists.
        for (const placement of ['sidebar']) {
          const measure = sel => page.$eval(sel, chip => {
            const label = chip.querySelector('.folder-label');
            const icon = chip.querySelector('.folder-icon');
            const badge = chip.querySelector('.folder-badge');
            const n = getComputedStyle(chip), m = getComputedStyle(label);
            const on = getComputedStyle(chip, '::before');
            const inline = chip.getBoundingClientRect();
            const b = badge.getBoundingClientRect(), t = label.getBoundingClientRect();
            // Chrome resolves a color-mix() to color(srgb r g b) with channels
            // in 0..1, so those are scaled before anything compares them with a
            // colour read from another element.
            const rgb = value => {
              const nums = value.match(/[\d.]+/g).map(Number);
              return value.startsWith('color(') ? nums.map((v, i) => (i < 3 ? v * 255 : v)) : nums;
            };
            const base = rgb(getComputedStyle(document.querySelector('#sidebar')).backgroundColor);
            const comp = (front, back) => front.slice(0, 3).map((v, i) => v * (front[3] ?? 1) + back[i] * (1 - (front[3] ?? 1)));
            const l = color => color
              .map(x => x / 255)
              .map(x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)
              .reduce((total, x, i) => total + x * [0.2126, 0.7152, 0.0722][i], 0);
            const ratio = (a, b) => (Math.max(l(a), l(b)) + 0.05) / (Math.min(l(a), l(b)) + 0.05);
            const bg = comp(rgb(n.backgroundColor), base);
            const marker = rgb(on.backgroundColor);
            return {
              parent: chip.parentElement.parentElement.id,
              title: chip.title, label: label.textContent, labelDir: m.direction, chipDir: n.direction,
              count: badge.textContent, aria: chip.getAttribute('aria-label'),
              // The count is not drawn any more, so the question is no longer
              // where the badge sits but whether anything is drawn between the
              // label and the tab's trailing edge: the tab must size to its label.
              // Two measurements that hold whichever side the icon sits on:
              // nothing after the label but the chip's own padding and border,
              // and a chip whose width is exactly its own box plus its content.
              trailGap: n.direction === 'rtl'
                ? Math.round(t.left - inline.left)
                : Math.round(inline.right - t.right),
              // Logical, like the gap: in Arabic the trailing edge is the left one.
              // The count column is part of the room now, and it is fixed: a row
              // with a count and a row without one end their labels on the same
              // axis, which is what the sidebar's row grid promises.
              trailRoom: Math.round(parseFloat(n.paddingInlineEnd || n.paddingRight) +
                parseFloat(n.borderInlineEndWidth || n.borderRightWidth) +
                parseFloat(n.columnGap || n.gap || 0) + 28),
              chipBox: (() => {
                const kids = Array.from(chip.children).filter((el) => {
                  const cs = getComputedStyle(el);
                  return cs.position !== 'absolute' && cs.display !== 'none' && el.getBoundingClientRect().width > 0;
                });
                const content = kids.reduce((total, el) => {
                  const cs = getComputedStyle(el);
                  const r = el.getBoundingClientRect();
                  return total + r.width + parseFloat(cs.marginLeft || 0) + parseFloat(cs.marginRight || 0);
                }, 0);
                const gap = parseFloat(n.columnGap || n.gap) || 0;
                const expected = parseFloat(n.paddingLeft) + parseFloat(n.paddingRight) +
                  parseFloat(n.borderLeftWidth) + parseFloat(n.borderRightWidth) +
                  content + gap * Math.max(0, kids.length - 1);
                return { expected: Math.round(expected), actual: Math.round(inline.width) };
              })(),
              // The badge keeps its column at all times now, so its box always
              // has size: what makes it drawn is being visible, not being laid out.
              badgeDrawn: (b.width > 1 || b.height > 1) && getComputedStyle(badge).visibility !== 'hidden',
              unread: chip.dataset.unread,
              visibleIcon: !!icon && getComputedStyle(icon).display !== 'none',
              target: [inline.width, inline.height],
              // Line boxes, not height/line-height: the sidebar's label has no
              // numeric line-height, and a NaN here read as "not one line".
              labelLines: label.getClientRects().length,
              labelClipped: label.scrollWidth > label.clientWidth,
              labelEllipsis: m.textOverflow,
              marker: on.content !== 'none', markerContrast: ratio(marker, bg),
              labelContrast: ratio(rgb(m.color), bg),
              badgeContrast: ratio(rgb(getComputedStyle(badge).color), comp(rgb(getComputedStyle(badge).backgroundColor), bg)),
              scrollWidth: document.documentElement.scrollWidth,
            };
          });
          const ar = await measure(arabic);
          const en = await measure(english);
          const name = lang + ' ' + theme + ' ' + width + ' ' + placement;
          assert.equal(ar.parent, 'sidebar', name + ' the folder lives in the sidebar and nowhere else');
          assert.equal(ar.label, titles[0], 'folder icons never enter its text name');
          assert.equal(en.label, titles[1]);
          const dir = lang === 'ar' ? 'rtl' : 'ltr';
          assert.equal(ar.chipDir, dir);
          assert.equal(en.chipDir, dir);
          assert.equal(ar.labelDir, 'rtl');
          assert.equal(en.labelDir, 'ltr');
          assert.ok(Math.abs(ar.trailGap - ar.trailRoom) <= 2 && Math.abs(en.trailGap - en.trailRoom) <= 2,
            name + ' nothing is drawn after the label but the fixed count column, its gap and the row padding: ' +
            JSON.stringify({ ar: [ar.trailGap, ar.trailRoom], en: [en.trailGap, en.trailRoom] }));
          assert.ok(Math.abs(ar.chipBox.expected - ar.chipBox.actual) <= 2 &&
            Math.abs(en.chipBox.expected - en.chipBox.actual) <= 2,
            name + ' the tab is exactly its box plus its content: ' +
            JSON.stringify({ ar: ar.chipBox, en: en.chipBox }));
          // The strip deliberately said nothing about counts; the sidebar paints
          // them. So the badge is drawn exactly when the row has unread chats,
          // and it keeps its column either way.
          assert.equal(ar.badgeDrawn, ar.unread === '1', name + ' the count is drawn exactly when the folder has unread chats');
          assert.equal(en.badgeDrawn, en.unread === '1', name + ' the same for the second folder');
          const digits = new Intl.NumberFormat(lang);
          assert.equal(ar.count, digits.format(99) + '+');
          assert.equal(en.count, digits.format(1));
          assert.match(ar.aria, new RegExp(digits.format(102) + '$'), 'the exact unread chat count is announced');
          // The badge holds its column with visibility now, not `hidden`: the
          // count column is fixed, so an element taken out of the layout would
          // move the label it is supposed to line up with.
          assert.equal(await page.$eval('#folders [data-folder="telegram:14"] .folder-badge',
            el => getComputedStyle(el).visibility === 'hidden'), true,
            'a folder with no unread chats shows no count');
          for (const m of [ar, en]) {
            assert.ok(m.target.every(n => n >= 24), name + ' keeps an adequate target');
            assert.ok(m.labelContrast >= 4.5 && m.badgeContrast >= 4.5,
              name + ' keeps text contrast ' + JSON.stringify({ label: m.labelContrast, badge: m.badgeContrast }));
            assert.equal(m.scrollWidth, width, name + ' does not introduce page overflow');
          }
          assert.ok(ar.marker && ar.markerContrast >= 3 && !en.marker, name + ' distinguishes the applied filter beyond a color tint');
          if (placement === 'sidebar') {
            assert.equal(en.labelLines, 1, name + ' keeps a long rail title on one line');
            // One, two and three digit counts must all hold the same width, so
            // the name never moves when the number grows.
            {
              const widths = await page.$$eval('#folders .chip .folder-badge', els => els
                .filter(el => !el.hidden && el.textContent.trim())
                .map(el => Math.round(el.getBoundingClientRect().width)));
              assert.ok(widths.length >= 2 && widths.every(w => Math.abs(w - widths[0]) <= 1),
                name + ' gives every count the same badge width, so the name does not shift: ' + widths.join('/'));
            }
            assert.ok(en.labelClipped && en.labelEllipsis === 'ellipsis',
              name + ' shows a long rail title clipped with a visible ellipsis rather than broken mid-word');
            // Every custom folder is drawn with an icon now, emoji or not
            // (#415), so the name shares the chip with one in both languages.
            // The glyph is drawn at every width: beside the label when the rail
            // is open, and as the whole row once it is compact.
            assert.equal(ar.visibleIcon, true, name + ' a custom folder is drawn with an icon');
            assert.equal(en.visibleIcon, true, name + ' a custom folder is drawn with an icon');
            assert.equal((await measure('#folders [data-folder="all"]')).visibleIcon, true,
              name + ' a built-in row is drawn with an icon at every width');
          } else {
            assert.equal(en.labelLines, 1, name + ' keeps the top strip one line');
            // The strip drew built-in tabs as text only and left the glyph to
            // the rail. There is no strip and no second host now: the sidebar
            // draws every row's icon, built-in tabs included.
            assert.equal(ar.visibleIcon, true, name + ' a custom folder draws its glyph');
            assert.equal(en.visibleIcon, true, name + ' a built-in tab draws its glyph in the sidebar too');
          }
          // The rows are one Tab stop with a roving tabindex, so Tab leaves the
          // list; the arrows are what move between rows now.
          await page.focus(arabic);
          await page.keyboard.press(lang === 'ar' ? 'ArrowLeft' : 'ArrowDown');
          assert.equal(await page.$eval(english, el => document.activeElement === el && el.matches(':focus-visible') &&
            parseFloat(getComputedStyle(el).outlineWidth) >= 2), true, name + ' exposes a distinct keyboard focus ring');
          assert.equal(await page.$eval(arabic, el => el.getAttribute('aria-pressed')), 'true', 'focusing a folder never applies it');
          if (process.env.FOLDER_TEST_SHOTS) {
            await (await page.$('#folders')).screenshot({
              path: path.join(process.env.FOLDER_TEST_SHOTS, [lang, theme, width, placement].join('-') + '.png'),
            });
          }
        }
        assert.deepEqual(writes, []);
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    }
    // --text-meta is derived, so the derivation itself is checked per theme
    // rather than once: every theme the app ships must clear 4.6:1 against its
    // own --bg-2. A palette edit that breaks one fails here instead of quietly
    // shipping a low-contrast count.
    {
      const themes = ['telegram-dark', 'telegram-light', 'daylight', 'uno', 'midnight',
        'graphite', 'parchment', 'tideline', 'fern', 'uno-mint', 'cinema', 'oled', 'warm-light'];
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      try {
        await page.setViewport({ width: 1120, height: 780 });
        await page.evaluateOnNewDocument(theme => {
          localStorage.setItem('uno-lang', 'en');
          localStorage.setItem('uno-theme', theme);
          localStorage.setItem('uno-theme-followed-default', '1');
        }, themes[0]);
        await page.setRequestInterception(true);
        page.on('request', req => {
          const dest = new URL(req.url());
          if (dest.origin !== new URL(url).origin) return req.abort();
          if (dest.pathname !== '/api/dialogs') return req.continue();
          return req.respond({ contentType: 'application/json', body: JSON.stringify({
            dialogs, chat_folders: { filters },
          }) });
        });
        await page.goto(url, { waitUntil: 'networkidle2' });
        await page.waitForSelector(arabic, { visible: true });
        const measured = [];
        for (const theme of themes) {
          const row = await page.evaluate(name => {
            document.documentElement.dataset.theme = name;
            const cs = getComputedStyle(document.documentElement);
            const meta = cs.getPropertyValue('--text-meta').trim();
            const bg = cs.getPropertyValue('--bg-2').trim();
            const toRgb = value => {
              const hex = value.replace('#', '');
              const full = hex.length === 3 ? hex.split('').map(c => c + c).join('') : hex;
              return [0, 2, 4].map(i => parseInt(full.slice(i, i + 2), 16) / 255);
            };
            const channel = c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
            const luminance = value => {
              const [r, g, b] = toRgb(value).map(channel);
              return 0.2126 * r + 0.7152 * g + 0.0722 * b;
            };
            const a = luminance(meta), b = luminance(bg);
            const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
            // The count must actually use the token, not merely have it defined.
            const probe = document.createElement('span');
            probe.style.color = 'var(--text-meta)';
            document.body.append(probe);
            const tokenColor = getComputedStyle(probe).color;
            probe.remove();
            const badge = document.querySelector('#folders [data-folder="telegram:12"] .folder-badge');
            const badgeColor = badge ? getComputedStyle(badge).color : null;
            const activeBadge = document.querySelector('#folders .chip.active .folder-badge');
            const activeColor = activeBadge ? getComputedStyle(activeBadge).color : null;
            const textProbe = document.createElement('span');
            textProbe.style.color = 'var(--text)';
            document.body.append(textProbe);
            const textColor = getComputedStyle(textProbe).color;
            textProbe.remove();
            return { theme: name, meta, bg, ratio, tokenColor, badgeColor, activeColor, textColor };
          }, theme);
          measured.push(row);
        }
        const table = measured.map(m => m.theme + ' ' + m.meta + ' on ' + m.bg + ' ' + m.ratio.toFixed(2));
        for (const m of measured) {
          assert.ok(m.ratio >= 4.6, '--text-meta clears 4.6:1 against --bg-2 in ' + m.theme +
            ' (measured ' + m.ratio.toFixed(2) + '); table: ' + table.join('; '));
          assert.equal(m.badgeColor, m.tokenColor, m.theme + ' paints the folder count with --text-meta');
          if (m.activeColor) {
            assert.equal(m.activeColor, m.textColor,
              m.theme + " paints the selected row's count with the row's own text colour");
          }
        }
        console.log('--text-meta per theme: ' + table.join('; '));
      } finally {
        await context.close();
      }
    }
    console.log('Folder contrast, layout, mixed directions, unread counts and keyboard focus passed.');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
