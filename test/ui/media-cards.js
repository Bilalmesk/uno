// Media Telegram named and Uno could previously only name back.
//
// A poll arrived as `{"kind":"poll"}` — the question, the options and the vote
// counts were all in the message and none of them were carried — so the only
// card the interface could honestly draw said "Uno cannot show this kind of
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

const POLL = JSON.stringify({
  kind: 'poll',
  poll: {
    id: 41, question: 'Which season is best?', voters: 10, quiz: true, members_only: true,
    options: [
      { text: 'Winter', count: 3, correct: true },
      { text: 'Summer', count: 7, chosen: true },
    ],
  },
});

const MESSAGES = [
  msg(901, 'poll', POLL),
  // A poll Telegram named but whose body never arrived: the honest sentence must
  // survive, not a card built out of nothing.
  msg(902, 'poll', '{"kind":"poll"}'),
  msg(903, 'contact', JSON.stringify({ kind: 'contact', contact: { name: 'Hamza Amrani', phone: '+212600000000', user: 55 } })),
  msg(904, 'geo', JSON.stringify({ kind: 'geo', location: { lat: 33.5731, long: -7.5898 } })),
  msg(905, 'geo', JSON.stringify({ kind: 'geo', location: { lat: 0, long: -4 } })),
  msg(906, 'geo', JSON.stringify({ kind: 'geo', location: { lat: 22, long: 0 } })),
  msg(907, 'geo', JSON.stringify({ kind: 'geo', location: { lat: 0, long: 0, live: true } })),
  msg(908, 'geo', JSON.stringify({ kind: 'geo', location: { lat: 22 } })),
  msg(909, 'poll', JSON.stringify({ kind: 'poll', poll: { ...JSON.parse(POLL).poll, results_hidden: true } })),
  msg(910, 'poll', JSON.stringify({ kind: 'poll', poll: { ...JSON.parse(POLL).poll, results_hidden: true, closed: true } })),
];

const PEER = { key: 'user:1', kind: 'user', id: 1, access_hash: 0, title: 'Karim El Yaagoubi', username: 'karim', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: NOW, status: 'online', status_at: NOW };

function serve() {
  const json = (res, obj) => {
    const body = Buffer.from(JSON.stringify(obj));
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
    res.end(body);
  };
  const server = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://127.0.0.1').pathname;
    if (p === '/api/state') return json(res, { state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop', self: { id: 7, first_name: 'Bilal', last_name: '', username: 'bilalmesk', phone: '', photo_id: 0 } });
    if (p === '/api/dialogs') return json(res, { dialogs: [{ peer: PEER, dialog: { peer_key: 'user:1', pinned: false, unread: 0, top_message: 910, read_outbox: 910, read_inbox: 910, folder: 0, order_ts: NOW }, last: MESSAGES[0] }], chat_folders: { filters: [] } });
    if (p === '/api/messages') return json(res, { messages: MESSAGES, peers: { 'user:1': PEER }, read_outbox: 910, read_inbox: 910 });
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'x' });
    if (p === '/api/avatar') { res.writeHead(404); return res.end(); }
    if (p === '/api/events') { res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' }); res.write(': open\n\n'); return; }
    if (req.method === 'POST') { req.on('data', () => {}); req.on('end', () => json(res, { ok: true })); return; }
    const file = path.join(ROOT, p === '/' ? 'index.html' : p.replace(/^\//, ''));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' }[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    fs.createReadStream(file).pipe(res);
  });
  return { server };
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
  await page.waitForSelector('.msg[data-id="901"]', { timeout: 8000 });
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

    // 1. A poll shows its question, its options and its counts.
    const question = await read(page, 901, '.poll-question');
    const options = await page.$$eval('.msg[data-id="901"] .poll-option', (els) => els.map((el) => ({
      text: el.querySelector('.poll-option-text')?.textContent?.trim(),
      count: el.querySelector('.poll-count')?.textContent?.trim() || null,
      chosen: el.classList.contains('chosen'),
      correct: el.classList.contains('correct'),
      note: el.querySelector('.poll-note')?.textContent?.trim() || null,
      bar: el.querySelector('.poll-bar') ? Math.round(el.querySelector('.poll-bar').getBoundingClientRect().width) : 0,
      optionWidth: Math.round(el.getBoundingClientRect().width),
    })));
    check('a poll shows its question', question && question.text === 'Which season is best?', question && question.text);
    check('a poll lists every option', options.length === 2, JSON.stringify(options.map((o) => o.text)));
    check('every option shows its count', options.every((o) => o.count === '3' || o.count === '7'), JSON.stringify(options.map((o) => o.count)));
    check('your own answer is marked as yours',
      options.some((o) => o.chosen && o.note === 'your answer'), JSON.stringify(options));
    check('the right answer of a quiz is marked as right',
      options.some((o) => o.correct && o.note === 'correct'), JSON.stringify(options));
    const winter = options.find((o) => o.text === 'Winter');
    const summer = options.find((o) => o.text === 'Summer');
    check('the bar makes the count visible as a proportion',
      winter.bar > 0 && summer.bar > winter.bar &&
      Math.abs(summer.bar / winter.bar - 7 / 3) < 0.25,
      `winter=${winter.bar}px summer=${summer.bar}px`);
    const meta = await read(page, 901, '.poll-meta');
    check('the poll says how many votes there are', meta && /10/.test(meta.text), meta && meta.text);
    check('the poll says it is a quiz and who may vote',
      meta && /quiz/.test(meta.text) && /members only/.test(meta.text), meta && meta.text);

    // 2. A named media with no payload keeps the honest sentence.
    const empty = await read(page, 902, '.missing-media');
    check('a poll whose body never arrived is not drawn out of nothing',
      empty && empty.text.includes('Uno cannot show this kind of message yet'), empty && empty.text);
    check('an empty poll does not also grow a poll card',
      await page.$('.msg[data-id="902"] .poll-card') === null);

    // 3. A shared contact shows who it is.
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

    // 5. Zero is a coordinate, not an absent value. Hidden results stay
    // hidden even in a stale row that already carries the final numbers.
    for (const [id, text] of [[905, '0.00000, -4.00000'], [906, '22.00000, 0.00000'], [907, '0.00000, 0.00000']]) {
      check('zero coordinate preserved: ' + text, (await read(page, id, '.location-coords'))?.text === text);
    }
    check('a live pin is identified as a snapshot', (await read(page, 907, '.location-label'))?.text === 'Live location snapshot');
    check('an incomplete pin has no map link', !(await read(page, 908, '.location-coords')) && !!(await read(page, 908, '.missing-media')));
    const hidden = await read(page, 909, '.poll-meta');
    check('hidden results do not show counts, proportions or correct answers',
      hidden && hidden.text.includes('Results hidden until closed') && !hidden.text.includes('10 votes') &&
      !(await page.$('.msg[data-id="909"] :is(.poll-count, .poll-bar, .correct)')));
    check('your answer stays visible', (await read(page, 909, '.poll-note'))?.text === 'your answer');
    check('a closed poll can show final results', (await read(page, 910, '.poll-meta'))?.text.includes('10 votes') &&
      !!(await page.$('.msg[data-id="910"] .correct .poll-count')));

    // 6. Contrast on the card text, measured against the bubble it sits in.
    const contrast = await page.evaluate(() => {
      const lum = (c) => { const l = c.map((v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return l[0] * 0.2126 + l[1] * 0.7152 + l[2] * 0.0722; };
      const parse = (value) => { const m = String(value).match(/rgba?\(([^)]*)\)/); if (!m) return null; return m[1].split(/[\s,/]+/).filter(Boolean).map(Number).slice(0, 3); };
      const targets = [
        ['question', '.msg[data-id="901"] .poll-question'],
        ['option', '.msg[data-id="901"] .poll-option-text'],
        ['count', '.msg[data-id="901"] .poll-count'],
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
    const arMeta = await read(ar.page, 901, '.poll-meta');
    const arNote = await ar.page.$eval('.msg[data-id="901"] .poll-option.chosen .poll-note', (el) => el.textContent.trim());
    const arLocation = await read(ar.page, 904, '.location-label');
    check('the poll flags are Arabic', arMeta && /اختبار/.test(arMeta.text) && /لأعضاء القناة فقط/.test(arMeta.text), arMeta && arMeta.text);
    check('the answer marker is Arabic', arNote === 'جوابك', arNote);
    check('the location label is Arabic', arLocation && /موقع/.test(arLocation.text), arLocation && arLocation.text);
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
