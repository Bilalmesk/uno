// Media Telegram named and Uno could previously only name back.
//
// A shared contact and location arrived without their content.
// The only card the interface could honestly draw said "Uno cannot show this kind of
// message yet". Same for a shared contact with no name, or a pin with no
// coordinates.
//
// The fallback is kept on purpose: when the payload really is absent, an older
// cached row or a shape Telegram sent differently, the card must stay honest
// rather than invent content.
//
//   node test/ui/media-cards.js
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

function isMapDestination(href) {
  try {
    const url = new URL(href);
    return url.protocol === 'https:' && url.hostname === 'www.openstreetmap.org';
  } catch {
    return false;
  }
}
const NOW = Math.floor(Date.now() / 1000);

const msg = (id, kind, json, text = '') => ({
  peer_key: 'user:1', msg_id: id, sender_key: 'user:1', ts: NOW - 600 + id, text,
  media_kind: kind, media_json: json, entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
});

const MESSAGES = [
  msg(903, 'contact', JSON.stringify({ kind: 'contact', contact: { name: 'Hamza Amrani', phone: '+212600000000', user: 55 } })),
  msg(904, 'geo', JSON.stringify({ kind: 'geo', location: { lat: 33.5731, long: -7.5898 } })),
  msg(905, 'geo', JSON.stringify({ kind: 'geo', location: { lat: 0, long: -4 } })),
  msg(906, 'geo', JSON.stringify({ kind: 'geo', location: { lat: 22, long: 0 } })),
  msg(907, 'geo', JSON.stringify({ kind: 'geo', location: { lat: 0, long: 0, live: true } })),
  msg(908, 'geo', JSON.stringify({ kind: 'geo', location: { lat: 22 } })),
  msg(909, 'geo', JSON.stringify({ kind: 'geo', venue: { title: 'Atlas <em>Library</em>', address: '8 Cedar Walk' }, location: { lat: 0, long: 0 } })),
  msg(910, 'geo', JSON.stringify({ kind: 'geo', venue: { address: '9 Cedar Walk' }, location: { lat: 12 } })),
];

const PEER = { key: 'user:1', kind: 'user', id: 1, access_hash: 0, title: 'Karim El Yaagoubi', username: 'karim', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: NOW, status: 'online', status_at: NOW };

const voteMessage = (id, fields) => msg(id, 'poll', JSON.stringify({ kind: 'poll', poll: fields }));
const previews = [
  MESSAGES[0], MESSAGES[6], MESSAGES[7], MESSAGES[4], MESSAGES[5],
  voteMessage(911, { question: 'Where next?', hide_results_until_close: true,
    results: { total: 987654, answers: [{ voters: 123456 }] }, answers: [{ option: 'AQ==' }] }),
  voteMessage(912, { question: 'private choice text', question_entities: JSON.stringify([{ t: 'spoiler', o: 0, l: 7 }]), answers: [{ option: 'AQ==' }] }),
  voteMessage(913, { question: 'What time?', answers: [{ option: 'AQ==' }] }),
  msg(914, 'contact', JSON.stringify({ kind: 'contact', missing: true, contact: { name: 'Withheld name', phone: '+212611111111' } })),
];
const dialogs = previews.map((m, i) => {
  const key = `user:${i + 1}`;
  const peer = i === 0 ? PEER : { ...PEER, id: i + 1, key, title: `Fixture ${i + 1}`, username: '' };
  return { peer, dialog: { peer_key: key, pinned: false, unread: 0, top_message: m.msg_id,
    read_outbox: 0, read_inbox: 0, folder: 0, order_ts: NOW - i },
  last: { ...m, peer_key: key, sender_key: key } };
});
const readPreview = (page, id) => page.evaluate((i) => {
  const el = document.querySelector(`#chatlist .row[data-peer="user:${i}"] .row-preview`);
  return el ? { text: el.textContent.trim(), childTags: el.children.length } : null;
}, id);

function serve() {
  const streams = new Set();
  const json = (res, obj) => {
    const body = Buffer.from(JSON.stringify(obj));
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
    res.end(body);
  };
  const server = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://127.0.0.1').pathname;
    if (p === '/api/state') return json(res, { state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop', self: { id: 7, first_name: 'Bilal', last_name: '', username: 'bilalmesk', phone: '', photo_id: 0 } });
    if (p === '/api/dialogs') return json(res, { dialogs, chat_folders: { filters: [] } });
    if (p === '/api/messages') return json(res, { messages: MESSAGES, peers: { 'user:1': PEER }, read_outbox: 908, read_inbox: 908 });
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'x' });
    if (p === '/api/avatar') { res.writeHead(404); return res.end(); }
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': open\n\n');
      streams.add(res);
      res.on('close', () => streams.delete(res));
      return;
    }
    if (req.method === 'POST') { req.on('data', () => {}); req.on('end', () => json(res, { ok: true })); return; }
    const file = path.join(ROOT, p === '/' ? 'index.html' : p.replace(/^\//, ''));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' }[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    fs.createReadStream(file).pipe(res);
  });
  return { server, arrive(message) {
    const event = `event: message\ndata: ${JSON.stringify({ peer_key: message.peer_key, message })}\n\n`;
    for (const stream of streams) stream.write(event);
  } };
}

const read = (page, id, selector) => page.evaluate((msgId, sel) => {
  const row = document.querySelector(`.msg[data-id="${msgId}"]`);
  const el = row && row.querySelector(sel);
  if (!el) return null;
  const css = getComputedStyle(el);
  const parse = (value) => {
    const m = String(value).match(/rgba?\(([^)]*)\)/);
    if (!m) return null;
    const parts = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    return parts.length > 3 ? parts[3] : 1;
  };
  return {
    text: el.textContent.trim(),
    html: el.innerHTML,
    alpha: parse(css.color),
    width: Math.round(el.getBoundingClientRect().width),
    href: el.getAttribute('href'),
    target: el.getAttribute('target'),
    rel: el.getAttribute('rel'),
  };
}, id, selector);

async function open(browser, port, lang) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/avatar|404/.test(m.text())) errors.push(m.text()); });
  if (lang) await page.evaluateOnNewDocument((value) => localStorage.setItem('uno-lang', value), lang);
  await page.goto(`http://127.0.0.1:${port}/#peer=user:1`, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.waitForSelector('.msg[data-id="903"]', { timeout: 8000 });
  await sleep(500);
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

    // 1. A shared contact shows who it is.
    const contact = await read(page, 903, '.contact-card');
    const phone = await read(page, 903, '.contact-phone');
    check('a shared contact shows the name', contact && contact.text.includes('Hamza Amrani'), contact && contact.text);
    check('a shared contact shows the number', phone && phone.text === '+212600000000', phone && phone.text);

    // 4. A pin shows where it is.
    const location = await read(page, 904, '.location-card');
    const coords = await read(page, 904, '.location-coords');
    check('a pin shows its coordinates', coords && coords.text.includes('33.57310') && coords.text.includes('-7.58980'), coords && coords.text);
    check('a pin links to the exact OpenStreetMap host over HTTPS',
      isMapDestination(coords?.href), coords?.href);
    check('the map link opens separately without a referrer',
      coords?.target === '_blank' && (coords.rel || '').split(/\s+/).includes('noreferrer'),
      coords && JSON.stringify({ target: coords.target, rel: coords.rel }));
    // Synthetic URLs are checked as strings, never opened.
    check('the map destination rejects an HTTPS lookalike host',
      !isMapDestination('https://www.openstreetmap.org.example.invalid/'));
    check('the map destination rejects HTTP on the intended host',
      !isMapDestination('http://www.openstreetmap.org/'));
    check('the location card is drawn, not a placeholder', location && location.text.includes('Location'), location && location.text);

    // 5. Zero is a coordinate, not an absent value.
    for (const [id, text] of [[905, '0.00000, -4.00000'], [906, '22.00000, 0.00000'], [907, '0.00000, 0.00000']]) {
      check('zero coordinate preserved: ' + text, (await read(page, id, '.location-coords'))?.text === text);
    }
    check('a live pin is identified as a snapshot', (await read(page, 907, '.location-label'))?.text === 'Live location snapshot');
    check('an incomplete pin has no map link', !(await read(page, 908, '.location-coords')) && !!(await read(page, 908, '.missing-media')));
    const venueName = await read(page, 909, '.location-venue-name');
    const venueAddress = await read(page, 909, '.location-venue-address');
    const venueMap = await read(page, 909, '.location-coords');
    check('a named venue keeps title and address as plain text',
      venueName?.text === 'Atlas <em>Library</em>' && venueName.html.includes('&lt;em&gt;') && venueAddress?.text === '8 Cedar Walk');
    check('a venue at both zero coordinates keeps the existing exact HTTPS map link',
      venueMap?.text === '0.00000, 0.00000' && isMapDestination(venueMap.href));
    check('a venue with no valid point keeps its address and has no map',
      (await read(page, 910, '.location-venue-address'))?.text === '9 Cedar Walk' && !(await read(page, 910, '.location-coords')));
    check('the contact number is never turned into an OS dialer link',
      await page.locator('.msg[data-id="903"] .contact-card').map(el => !el.querySelector('a[href^="tel:"]')).wait());

    const want = ['Contact · Hamza Amrani', 'Location · Atlas <em>Library</em>', 'Location · 9 Cedar Walk',
      'Live location snapshot', 'Location', 'Poll · Where next?', 'Poll', 'Poll · What time?', 'Contact'];
    const enRows = await Promise.all(want.map((_, i) => readPreview(page, i + 1)));
    check('English previews show only appropriate names/questions, no counts, phone, coordinates or hidden spoiler',
      enRows.every((row, i) => row?.text === want[i] && row.childTags === 0), JSON.stringify(enRows));

    // Live arrivals have two consumers: the chat row and the in-app bell.
    // Keep the bell's existing label and caption, never the new row metadata.
    const arrivals = [
      { ...dialogs[1].last, msg_id: 991, ts: NOW + 1, text: 'Meet here' },
      { ...dialogs[0].last, msg_id: 992, ts: NOW + 2, peer_key: 'user:3', sender_key: 'user:3' },
      { ...dialogs[5].last, msg_id: 993, ts: NOW + 3 },
    ];
    for (const message of arrivals) app.arrive(message);
    await page.waitForFunction(() => document.querySelector('#notif-count')?.textContent === '3', { timeout: 8000 });
    await page.click('#btn-notifications');
    const notices = await page.$$eval('#notifications .notification-preview', nodes => nodes.map(el => el.textContent));
    check('live bell keeps the original attachment text and caption',
      JSON.stringify(notices) === JSON.stringify(['Attachment', 'Attachment', 'Attachment · Meet here']), JSON.stringify(notices));
    await page.click('#notifications-close');
    const liveRow = await readPreview(page, 3);
    check('the same live contact updates only its chat row to the richer preview',
      liveRow?.text === 'Contact · Hamza Amrani', JSON.stringify(liveRow));

    // 6. Contrast on the card text, measured against the bubble it sits in.
    const contrast = await page.evaluate(() => {
      const lum = (c) => { const l = c.map((v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return l[0] * 0.2126 + l[1] * 0.7152 + l[2] * 0.0722; };
      const parse = (value) => { const m = String(value).match(/rgba?\(([^)]*)\)/); if (!m) return null; return m[1].split(/[\s,/]+/).filter(Boolean).map(Number).slice(0, 3); };
      const targets = [
        ['contact name', '.msg[data-id="903"] .contact-name'],
        ['contact number', '.msg[data-id="903"] .contact-phone'],
        ['coordinates', '.msg[data-id="904"] .location-coords'],
      ];
      const out = {};
      for (const [name, sel] of targets) {
        const el = document.querySelector(sel);
        if (!el) { out[name] = 0; continue; }
        const bubble = parse(getComputedStyle(el.closest('.bubble')).backgroundColor);
        const fg = parse(getComputedStyle(el).color);
        if (!bubble || !fg) { out[name] = 0; continue; }
        const v = [lum(fg), lum(bubble)].sort((x, y) => y - x);
        out[name] = (v[0] + 0.05) / (v[1] + 0.05);
      }
      return out;
    });
    for (const [name, ratio] of Object.entries(contrast)) {
      check(`${name} text is readable in the bubble`, ratio >= 4.5, `${ratio.toFixed(2)}:1`);
    }

    // 7. Arabic.
    await page.close();
    const ar = await open(browser, port, 'ar');
    const arLocation = await read(ar.page, 904, '.location-label');
    check('the location label is Arabic', arLocation && /موقع/.test(arLocation.text), arLocation && arLocation.text);
    const wantAr = ['جهة اتصال · Hamza Amrani', 'موقع · Atlas <em>Library</em>', 'موقع · 9 Cedar Walk', 'لقطة من الموقع المباشر',
      'موقع', 'استطلاع · Where next?', 'استطلاع', 'استطلاع · What time?', 'جهة اتصال'];
    const arRows = await Promise.all(wantAr.map((_, i) => readPreview(ar.page, i + 1)));
    check('Arabic labels preserve the same private preview rules',
      arRows.every((row, i) => row?.text === wantAr[i] && row.childTags === 0), JSON.stringify(arRows));
    check('no uncaught page errors', errors.length === 0 && ar.errors.length === 0, [...errors, ...ar.errors].slice(0, 2).join(' | '));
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
