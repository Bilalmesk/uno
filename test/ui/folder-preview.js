// A Telegram folder is a set of rules applied on Telegram's side. Until this
// change, the only way to learn what those rules matched was to apply the filter
// and count the rows that arrived — and applying the filter moves you off the
// tab you were on. The preview reads the rules back in words and lists the chats
// they currently match, in place.
//
// The strongest assertion here is that the preview and the applied tab agree:
// both are produced by the same membership test, and a preview that disagrees
// with the filter it describes is worse than no preview.
//
//   node test/ui/folder-preview.js
//
// Self-contained, the way contract.js is.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NOW = Math.floor(Date.now() / 1000);

const peer = (key, title, kind, extra = {}) => ({
  key, kind, id: Number(key.split(':')[1]), access_hash: 0, title, username: '',
  photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false,
  updated_at: NOW, status: '', status_at: 0, ...extra,
});

const PEERS = [
  peer('user:1', 'Karim El Yaagoubi', 'user'),
  peer('chat:3', 'Build crew', 'chat', { group: true }),
  // Muted, and the folder excludes muted chats.
  peer('chat:4', 'Quiet crew', 'chat', { group: true }),
  // A broadcast channel, and the folder keeps groups only.
  peer('channel:5', 'Series Channel', 'channel'),
  // Not a group at all, but Telegram names it in the folder, so it belongs.
  peer('user:9', 'Hamza Amrani', 'user'),
];

const DIALOGS = [
  { key: 'user:1', unread: 0, folder: 0 },
  { key: 'chat:3', unread: 2, folder: 0 },
  { key: 'chat:4', unread: 1, folder: 0, mute_until: NOW + 3600 },
  { key: 'channel:5', unread: 4, folder: 0 },
  { key: 'user:9', unread: 1, folder: 0 },
];

const FOLDER = {
  id: 12, title: 'Projects', emoticon: '',
  contacts: false, non_contacts: false, groups: true, broadcasts: false, bots: false,
  exclude_muted: true, exclude_read: true, exclude_archived: false,
  include: ['user:9'], pinned: ['user:9'], exclude: [],
};

const EXPECTED = ['chat:3', 'user:9'];

function serve() {
  let filters = [FOLDER];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;
    const json = (obj) => {
      const body = Buffer.from(JSON.stringify(obj));
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
      res.end(body);
    };
    if (p === '/api/state') {
      return json({ state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop', self: { id: 5012345678, first_name: 'Bilal', last_name: '', username: 'bilalmesk', phone: '', photo_id: 0 } });
    }
    if (p === '/api/dialogs') {
      return json({
        dialogs: DIALOGS.map((d) => ({
          peer: PEERS.find((x) => x.key === d.key),
          dialog: { peer_key: d.key, pinned: false, unread: d.unread, top_message: 900, read_outbox: 900, read_inbox: 900, folder: d.folder, order_ts: NOW, mute_until: d.mute_until ?? null },
          last: { peer_key: d.key, msg_id: 900, sender_key: d.key, ts: NOW, text: `last in ${d.key}`, media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0 },
        })),
        chat_folders: { filters },
      });
    }
    if (p === '/api/messages') {
      const peerKey = url.searchParams.get('peer') || 'user:1';
      return json({ messages: [{ peer_key: peerKey, msg_id: 900, sender_key: peerKey, ts: NOW, text: 'the last message', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '' }], peers: {}, read_outbox: 900, read_inbox: 900 });
    }
    if (p === '/api/about') return json({ name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'x' });
    if (p === '/api/avatar') { res.writeHead(404); return res.end(); }
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': open\n\n');
      return;
    }
    // Force a folder refresh, so a preview opened against one snapshot can be
    // closed after the chips behind it have been rebuilt.
    if (p === '/test/refresh') {
      filters = filters.map((f) => ({ ...f, title: f.title === 'Projects' ? 'Projects renamed' : f.title }));
      return json({ pushed: true });
    }
    if (req.method === 'POST') { req.on('data', () => {}); req.on('end', () => json({ ok: true })); return; }
    const file = path.join(ROOT, p === '/' ? 'index.html' : p.replace(/^\//, ''));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' }[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    fs.createReadStream(file).pipe(res);
  });
  return { server };
}

const CHIP = '#folders [data-folder="telegram:12"]';
// A viewport change makes the app close every open menu (resize) and can make
// the strip scroll to bring the focused chip back (scroll), both by design.
// Settle first, then try the pointer and the keyboard, and treat a menu that
// never becomes visible as a finding rather than a flake to route around.
async function openFolderMenu(page) {
  for (let attempt = 0; attempt < 4; attempt++) {
    await sleep(700);
    try {
      await page.click(CHIP, { button: 'right' });
      await page.waitForFunction(() => !document.querySelector('#folder-menu').hidden, { timeout: 2000 });
      return 'pointer';
    } catch (err) { /* narrow strip: the chip may be scrolled out of view */ }
    try {
      await page.$eval(CHIP, (el) => el.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
      await page.focus(CHIP);
      await page.keyboard.press('ContextMenu');
      await page.waitForFunction(() => !document.querySelector('#folder-menu').hidden, { timeout: 2000 });
      return 'keyboard';
    } catch (err) { /* a late resize closed it */ }
  }
  return null;
}
const menuItems = (page) => page.$$eval('#folder-menu [role="menuitem"]', (els) => els.map((el) => el.dataset.folderAction));
const activeChip = (page) => page.$eval('#folders .chip[aria-pressed="true"]', (el) => el.dataset.folder).catch(() => null);
const previewRows = (page) => page.$$eval('#folder-preview .folder-preview-row', (els) => els.map((el) => el.dataset.peer));
const chatlistRows = (page) => page.$$eval('#chatlist .row[data-peer]', (els) => els.map((el) => el.dataset.peer));

async function open(browser, port, lang) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/avatar|404/.test(m.text())) errors.push(m.text()); });
  if (lang) await page.evaluateOnNewDocument((value) => localStorage.setItem('uno-lang', value), lang);
  await page.goto(`http://127.0.0.1:${port}/#peer=user:1`, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.waitForSelector(CHIP, { timeout: 12000 });
  await sleep(600);
  return { page, errors };
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--window-size=1440,900'],
    defaultViewport: { width: 1440, height: 900 },
  });
  const app = serve();
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;
  try {
    const { page, errors } = await open(browser, port);

    // 1. The menu offers a preview for a Telegram folder, and "settings" stays
    //    last so the keyboard path through the menu does not move.
    await page.click(CHIP, { button: 'right' });
    await page.waitForFunction(() => !document.querySelector('#folder-menu').hidden, { timeout: 5000 });
    const items = await menuItems(page);
    // The icon picker sits before Settings, so Settings stays last and the
    // keyboard path through this menu does not move (#415).
    check('a Telegram folder offers a preview and its icon, with settings still last',
      items.join(',') === 'open,preview,icon,settings', items.join(','));

    // 2. A built-in tab is not previewable: it is already the tab you are on.
    //    "all" is the active tab here, which also means no redundant Open item.
    await page.keyboard.press('Escape');
    await page.click('#folders [data-folder="all"]', { button: 'right' });
    await page.waitForFunction(() => !document.querySelector('#folder-menu').hidden, { timeout: 5000 });
    const builtin = await menuItems(page);
    check('a built-in tab is not offered a preview of itself',
      !builtin.includes('preview'), builtin.join(','));
    await page.keyboard.press('Escape');

    // 3. Preview in place: the active tab must not move.
    const beforeTab = await activeChip(page);
    await page.click(CHIP, { button: 'right' });
    await page.waitForFunction(() => !document.querySelector('#folder-menu').hidden, { timeout: 5000 });
    await page.click('#folder-menu [data-folder-action="preview"]');
    await page.waitForFunction(() => !document.querySelector('#folder-preview').hidden, { timeout: 5000 });
    const afterTab = await activeChip(page);
    check('previewing a folder does not change which folder is applied',
      beforeTab === afterTab, `${beforeTab} → ${afterTab}`);

    // 4. The rules, in words.
    const shown = await page.evaluate(() => ({
      title: document.querySelector('#folder-preview-title').textContent.trim(),
      rules: document.querySelector('#folder-preview-rules').textContent.trim(),
      count: document.querySelector('#folder-preview-count').textContent.trim(),
    }));
    check('the preview names the folder', shown.title === 'Projects', shown.title);
    check('the preview says which kinds of chat the folder keeps',
      /Groups/.test(shown.rules) && !/Channels/.test(shown.rules), shown.rules);
    check('the preview says which chats the folder throws away',
      /excluding/.test(shown.rules) && /muted/.test(shown.rules) && /read/.test(shown.rules), shown.rules);
    check('the preview says a folder can also name chats directly',
      /1 chat Telegram adds by name/.test(shown.rules), shown.rules);
    check('the preview counts what matches', shown.count === '2 chats now', shown.count);

    // 5. The strong one: the preview and the applied filter must agree.
    const previewed = await previewRows(page);
    check('the preview lists exactly the chats the rules match',
      previewed.slice().sort().join(',') === EXPECTED.join(','), previewed.join(','));
    await page.keyboard.press('Escape');
    await sleep(300);
    await page.click(CHIP);
    await sleep(600);
    const applied = await chatlistRows(page);
    check('the applied folder and its preview agree',
      applied.slice().sort().join(',') === EXPECTED.join(',') &&
      applied.join(',') === previewed.join(',') && previewed[0] === 'user:9',
      `applied=${applied.join(',')} preview=${previewed.join(',')}`);

    // 6. A preview row opens the chat and closes the panel.
    await page.click(CHIP, { button: 'right' });
    await page.waitForFunction(() => !document.querySelector('#folder-menu').hidden, { timeout: 5000 });
    await page.click('#folder-menu [data-folder-action="preview"]');
    await page.waitForFunction(() => !document.querySelector('#folder-preview').hidden, { timeout: 5000 });
    const previewRow = '#folder-preview .folder-preview-row[data-peer="user:9"]';
    const beforeSynthetic = await page.evaluate(() => state.active);
    await page.$eval(previewRow, el => el.click());
    check('a synthetic click cannot open a conversation', await page.evaluate(() => state.active) === beforeSynthetic);
    await page.click(previewRow);
    await sleep(500);
    const opened = await page.evaluate(() => ({
      closed: document.querySelector('#folder-preview').hidden,
      chat: document.querySelector('#chat-title').textContent.trim(),
      pane: !document.querySelector('#chat-pane').hidden,
    }));
    check('a preview row opens that chat and closes the preview',
      opened.closed && opened.pane && opened.chat === 'Hamza Amrani', JSON.stringify(opened));

    // 7. Escape and the close button both return the keyboard to the chip,
    //    including after a folder refresh replaces every chip.
    await page.click(CHIP, { button: 'right' });
    await page.waitForFunction(() => !document.querySelector('#folder-menu').hidden, { timeout: 5000 });
    await page.click('#folder-menu [data-folder-action="preview"]');
    await page.waitForFunction(() => !document.querySelector('#folder-preview').hidden, { timeout: 5000 });
    await page.evaluate(async () => { await fetch('/test/refresh'); });
    await page.evaluate(() => handleEvent('folders', null));
    await page.waitForFunction(() => document.querySelector('#folder-preview-title').textContent === 'Projects renamed');
    check('renaming a folder refreshes the open panel', await page.$eval(CHIP, el => el.title) === 'Projects renamed');
    await page.keyboard.press('Escape');
    await sleep(300);
    const restored = await page.evaluate(() => ({
      id: document.activeElement?.dataset?.folder,
      tag: document.activeElement?.tagName,
      closed: document.querySelector('#folder-preview').hidden,
    }));
    check('Escape returns the keyboard to the chip that opened the preview, even after a refresh rebuilt the chips',
      restored.closed && restored.tag === 'BUTTON' && restored.id === 'telegram:12', JSON.stringify(restored));

    await page.click(CHIP, { button: 'right' });
    await page.waitForFunction(() => !document.querySelector('#folder-menu').hidden, { timeout: 5000 });
    await page.click('#folder-menu [data-folder-action="preview"]');
    await page.waitForFunction(() => !document.querySelector('#folder-preview').hidden, { timeout: 5000 });
    await page.click('#folder-preview-close');
    await sleep(300);
    const closedByButton = await page.evaluate(() => ({
      closed: document.querySelector('#folder-preview').hidden,
      id: document.activeElement?.dataset?.folder,
    }));
    check('the close button returns focus to the chip too',
      closedByButton.closed && closedByButton.id === 'telegram:12', JSON.stringify(closedByButton));

    // 8. Contrast and layout, where the pinned harnesses measure. The panel has
    //    to be open with its rows painted, because closing it clears the list.
    await page.click(CHIP, { button: 'right' });
    await page.waitForFunction(() => !document.querySelector('#folder-menu').hidden, { timeout: 5000 });
    await page.click('#folder-menu [data-folder-action="preview"]');
    await page.waitForFunction(() => !document.querySelector('#folder-preview').hidden, { timeout: 5000 });
    const measured = await page.evaluate(async () => {
      const parse = (value) => {
        const s = String(value || '').trim();
        const m = s.match(/rgba?\(([^)]*)\)/);
        if (!m) return null;
        const parts = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
        return [parts[0], parts[1], parts[2], parts.length > 3 ? parts[3] : 1];
      };
      const lum = (c) => { const l = c.slice(0, 3).map((v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return l[0] * 0.2126 + l[1] * 0.7152 + l[2] * 0.0722; };
      const ratio = (a, b) => { const v = [lum(a), lum(b)].sort((x, y) => y - x); return (v[0] + 0.05) / (v[1] + 0.05); };
      const panel = document.querySelector('#folder-preview');
      const panelBg = parse(getComputedStyle(panel).backgroundColor);
      const out = {};
      for (const key of ['rules', 'name']) {
        const el = key === 'rules' ? document.querySelector('#folder-preview-rules') : document.querySelector('.folder-preview-name');
        const fg = parse(getComputedStyle(el).color);
        out[key] = ratio(fg, panelBg);
      }
      document.querySelector('#folder-preview').hidden = false;
      await new Promise((r) => requestAnimationFrame(r));
      return { contrast: out };
    });
    check('the rule summary is readable on the panel', measured.contrast.rules >= 4.5, `${measured.contrast.rules.toFixed(2)}:1`);
    check('preview chat names are readable on the panel', measured.contrast.name >= 4.5, `${measured.contrast.name.toFixed(2)}:1`);

    for (const width of [1440, 900, 380]) {
      await page.setViewport({ width, height: 760 });
      // Below 900px the chat list — and with it the folder strip — is hidden
      // while a conversation is open, which is the app working as designed.
      // Leave the reading view before reaching for a chip.
      await page.evaluate(() => document.querySelector('.chip[data-folder="all"]').click());
      await sleep(400);
      const openedMenu = await openFolderMenu(page);
      if (openedMenu === null) {
        const probe = await page.evaluate((sel) => {
          const el = document.querySelector(sel);
          const bar = document.querySelector('#folders');
          const rect = el ? el.getBoundingClientRect() : null;
          return {
            chip: rect ? { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) } : null,
            host: bar ? bar.parentElement.id : null,
            barRect: bar ? { w: Math.round(bar.getBoundingClientRect().width), scrollW: bar.scrollWidth } : null,
            menuHidden: document.querySelector('#folder-menu')?.hidden,
            focus: document.activeElement?.dataset?.folder || document.activeElement?.tagName,
          };
        }, CHIP);
        check(`the folder menu opens at ${width}px`, false, JSON.stringify(probe));
        continue;
      }
      try {
        // Walk to the preview item by its position, not by a fixed number of
        // ArrowDowns: an already-active folder drops the redundant Open item,
        // so preview is first there and second everywhere else.
        const index = await page.$$eval('#folder-menu [role="menuitem"]', (els) =>
          els.findIndex((el) => el.dataset.folderAction === 'preview'));
        for (let step = 0; step < index; step++) await page.keyboard.press('ArrowDown');
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => !document.querySelector('#folder-preview').hidden, { timeout: 5000 });
        await sleep(300);
        const box = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          inner: window.innerWidth,
          panelRight: Math.round(document.querySelector('#folder-preview').getBoundingClientRect().right),
          panelLeft: Math.round(document.querySelector('#folder-preview').getBoundingClientRect().left),
        }));
        check(`the preview panel adds no horizontal overflow at ${width}px`,
          box.scrollWidth <= box.inner && box.panelRight <= box.inner && box.panelLeft >= 0,
          JSON.stringify(box));
      } catch (err) {
        check(`the preview opens at ${width}px`, false, String(err && err.message || err).slice(0, 120));
      }
      await page.keyboard.press('Escape');
    }

    // 9. Arabic.
    await page.setViewport({ width: 1440, height: 900 });
    await page.close();
    const ar = await open(browser, port, 'ar');
    await ar.page.click(CHIP, { button: 'right' });
    await ar.page.waitForFunction(() => !document.querySelector('#folder-menu').hidden, { timeout: 5000 });
    const arLabel = await ar.page.$eval('#folder-menu [data-folder-action="preview"] span', (el) => el.textContent.trim());
    await ar.page.click('#folder-menu [data-folder-action="preview"]');
    await ar.page.waitForFunction(() => !document.querySelector('#folder-preview').hidden, { timeout: 5000 });
    const arText = await ar.page.evaluate(() => ({
      rules: document.querySelector('#folder-preview-rules').textContent.trim(),
      count: document.querySelector('#folder-preview-count').textContent.trim(),
      close: document.querySelector('#folder-preview-close').getAttribute('aria-label'),
    }));
    check('the preview action is Arabic', arLabel === 'معاينة المجلد', arLabel);
    check('the rules are read back in Arabic',
      /المجموعات/.test(arText.rules) && /باستثناء/.test(arText.rules) && /المكتومة/.test(arText.rules), arText.rules);
    check('the count and the close control are Arabic',
      /محادثة الآن/.test(arText.count) && arText.close === 'إغلاق معاينة المجلد',
      `${arText.count} | ${arText.close}`);
    check('no uncaught page errors', errors.length === 0 && ar.errors.length === 0, [...errors, ...ar.errors].slice(0, 2).join(' | '));
    const retired = await ar.page.evaluate(() => {
      handleEvent('state', { ...state.status, self: { id: 99231 } });
      const panel = document.querySelector('#folder-preview');
      return panel.hidden && !panel.querySelector('[data-peer]') && !document.querySelector('#folder-preview-title').textContent;
    });
    check('an account change closes and clears the old preview', retired);
    await ar.page.close();
  } catch (err) {
    check('the harness itself completed', false, String(err && err.message || err).slice(0, 300));
  } finally {
    await browser.close();
    app.server.close();
  }

  let bad = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  [' + r.detail + ']' : ''}`);
    if (!r.ok) bad++;
  }
  process.exit(bad ? 1 : 0);
})().catch((err) => { console.error(err); process.exitCode = 1; });
