// Two appearance gaps in the message bubble, one of them a bug.
//
// Spoilers: the stylesheet had a `.spoiler.revealed` rule and nothing in the
// interface ever applied it. A spoiler was unreadable forever — the text is in
// the cache and on screen, hidden behind a transparent colour, and there was no
// way to read it. It is now a real control: role=button, focusable, pressed
// state, answers Enter and Space, and the offsets a person opened are remembered
// on the message so a new arrival does not snap a spoiler shut under them.
//
// Edited: the core stores `edit_ts` and keeps the superseded wording, but the
// bubble never said the message had been changed. An edited message looked
// identical to an untouched one.
//
//   node test/ui/message-appearance.js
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

const TEXT_ONE = 'the final score was 3 to 1 in extra time';
const TEXT_TWO = 'united won the cup united won the cup';
const TEXT_PLAIN = 'nothing changed here';

let extra = [];
const messages = () => [
  {
    peer_key: 'user:1', msg_id: 703, sender_key: 'user:1', ts: NOW - 300, text: TEXT_PLAIN,
    media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 702, sender_key: 'user:1', ts: NOW - 200, text: 'the roster changed twice',
    media_kind: '', media_json: '', entities: '', out: true, reply_to: 0, edit_ts: NOW - 60, edit_hide: false, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 701, sender_key: 'user:1', ts: NOW - 100, text: TEXT_ONE,
    media_kind: '', media_json: '',
    entities: JSON.stringify([{ t: 'spoiler', o: 27, l: 13 }]),
    out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 704, sender_key: 'user:1', ts: NOW - 50, text: TEXT_TWO,
    media_kind: '', media_json: '',
    entities: JSON.stringify([{ t: 'spoiler', o: 11, l: 3 }, { t: 'spoiler', o: 22, l: 3 }]),
    out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 705, sender_key: 'user:1', ts: NOW - 30, text: 'firstsecond',
    media_kind: '', media_json: '', out: false,
    entities: JSON.stringify([{ t: 'spoiler', o: 0, l: 5 }, { t: 'spoiler', o: 5, l: 6 },
      { t: 'texturl', o: 5, l: 6, u: 'https://example.invalid/' }]),
  },
  {
    peer_key: 'user:1', msg_id: 706, sender_key: 'user:1', ts: NOW - 20, text: 'a silent update',
    media_kind: '', media_json: '', entities: '', edit_ts: NOW - 15, edit_hide: true,
    prev_text: 'the previous value', out: false,
    // A history as well as the single previous line: a server-hidden edit must
    // withhold the list too, not only the line it replaced.
    edit_history: JSON.stringify([{ text: 'an earlier value', ts: NOW - 90 }, { text: 'the previous value', ts: NOW - 15 }]),
  },
  {
    peer_key: 'user:1', msg_id: 707, sender_key: 'user:1', ts: NOW - 10, text: 'legacy cached edit',
    media_kind: '', media_json: '', entities: '', edit_ts: NOW - 5,
  },
  {
    // One previous version: the line it has always had, with no time on it.
    peer_key: 'user:1', msg_id: 709, sender_key: 'user:1', ts: NOW - 45, text: 'the current wording',
    media_kind: '', media_json: '', entities: '', edit_ts: NOW - 8, out: false,
    prev_text: 'the wording before', prev_ts: NOW - 200,
  },
  {
    // A to B and back to A: the wording on screen is the original one, and the
    // original is still a version the store kept. Filtering the list by the
    // current text dropped it, so the bubble showed the middle wording only.
    peer_key: 'user:1', msg_id: 710, sender_key: 'user:1', ts: NOW - 35, text: 'return to amber',
    media_kind: '', media_json: '', entities: '', edit_ts: NOW - 3, out: false,
    edit_history: JSON.stringify([{ text: 'return to amber', ts: NOW - 130 }, { text: 'middle cobalt', ts: NOW - 70 }]),
  },
  {
    // Three versions: the one on screen and the two the store kept.
    peer_key: 'user:1', msg_id: 708, sender_key: 'user:1', ts: NOW - 40, text: 'third wording',
    media_kind: '', media_json: '', entities: '', edit_ts: NOW - 5, out: false,
    edit_history: JSON.stringify([{ text: 'first wording', ts: NOW - 120 }, { text: 'second wording', ts: NOW - 60 }]),
  },
].concat(extra);

const PEER = { key: 'user:1', kind: 'user', id: 1, access_hash: 0, title: 'Karim El Yaagoubi', username: 'karim', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: NOW, status: 'online', status_at: NOW };

function serve() {
  const streams = [];
  const json = (res, obj) => {
    const body = Buffer.from(JSON.stringify(obj));
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
    res.end(body);
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;
    if (p === '/api/state') {
      return json(res, { state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop', self: { id: 5012345678, first_name: 'Bilal', last_name: '', username: 'bilalmesk', phone: '', photo_id: 0 } });
    }
    if (p === '/api/dialogs') {
      return json(res, { dialogs: [{ peer: PEER, dialog: { peer_key: 'user:1', pinned: false, unread: 0, top_message: 704, read_outbox: 704, read_inbox: 704, folder: 0, order_ts: NOW }, last: messages()[0] }], chat_folders: { filters: [] } });
    }
    if (p === '/api/messages') return json(res, { messages: messages(), peers: { 'user:1': PEER }, read_outbox: 704, read_inbox: 704 });
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'x' });
    if (p === '/api/avatar') { res.writeHead(404); return res.end(); }
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': open\n\n');
      streams.push(res);
      return;
    }
    // Push a live arrival, so the spoiler state can be checked across a real
    // re-render of the conversation rather than across a hand-built one.
    if (p === '/test/push-arrival') {
      const arrival = {
        peer_key: 'user:1', msg_id: 800, sender_key: 'user:1', ts: NOW + 10,
        text: 'a new message arrived', media_kind: '', media_json: '', entities: '',
        out: false, reply_to: 0, edit_ts: 0, reactions: '',
      };
      extra.push(arrival);
      // The event envelope the core actually sends: peer_key and a message, not
      // the message on its own.
      const envelope = { peer_key: 'user:1', message: arrival, edited: false };
      streams.forEach((s) => s.write(`event: message\ndata: ${JSON.stringify(envelope)}\n\n`));
      return json(res, { pushed: streams.length });
    }
    if (req.method === 'POST') { req.on('data', () => {}); req.on('end', () => json(res, { ok: true })); return; }
    const file = path.join(ROOT, p === '/' ? 'index.html' : p.replace(/^\//, ''));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' }[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    fs.createReadStream(file).pipe(res);
  });
  server.on('close', () => streams.forEach((s) => s.end()));
  return { server };
}

// One spoiler span, read as a control and as paint.
const spoiler = (page, msgId, index = 0) => page.evaluate((id, i) => {
  const el = document.querySelectorAll(`.msg[data-id="${id}"] .spoiler`)[i];
  if (!el) return null;
  const css = getComputedStyle(el);
  const alpha = (value) => {
    const m = String(value).match(/rgba?\(([^)]*)\)/);
    if (!m) return null;
    const parts = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    return parts.length > 3 ? parts[3] : 1;
  };
  return {
    text: el.textContent,
    role: el.getAttribute('role'),
    tabindex: el.getAttribute('tabindex'),
    pressed: el.getAttribute('aria-pressed'),
    revealed: el.classList.contains('revealed'),
    textAlpha: alpha(css.color),
    backgroundAlpha: alpha(css.backgroundColor),
  };
}, msgId, index);

async function open(browser, port, lang) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/avatar|404/.test(m.text())) errors.push(m.text()); });
  if (lang) await page.evaluateOnNewDocument((value) => localStorage.setItem('uno-lang', value), lang);
  await page.goto(`http://127.0.0.1:${port}/#peer=user:1`, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.waitForSelector('.msg[data-id="701"] .spoiler', { timeout: 8000 });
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

    // 1. A spoiler starts hidden, and it is a control rather than dead paint.
    const hidden = await spoiler(page, 701);
    check('a spoiler hides its text at first',
      hidden && hidden.textAlpha === 0 && hidden.backgroundAlpha > 0 && !hidden.revealed,
      hidden ? `text alpha=${hidden.textAlpha} background alpha=${hidden.backgroundAlpha}` : 'no spoiler');
    check('a spoiler is a real control',
      hidden.role === 'button' && hidden.tabindex === '0' && hidden.pressed === 'false',
      `${hidden.role} tabindex=${hidden.tabindex} pressed=${hidden.pressed}`);

    // 2. A trusted click reveals it.
    await page.click('.msg[data-id="701"] .spoiler');
    await sleep(300);
    const shown = await spoiler(page, 701);
    check('pressing a spoiler reveals the text',
      shown.revealed && shown.textAlpha > 0 && shown.pressed === 'true',
      `revealed=${shown.revealed} text alpha=${shown.textAlpha} pressed=${shown.pressed}`);
    check('the revealed text is the whole hidden span',
      shown.text === 'in extra time', shown.text);
    // 3. The keyboard reaches it, because it is focusable.
    const reached = await page.evaluate(() => {
      const el = document.querySelector('.msg[data-id="704"] .spoiler');
      el.focus();
      return document.activeElement === el;
    });
    check('a spoiler can be reached from the keyboard', reached);
    await page.keyboard.press('Enter');
    await sleep(300);
    const byKeyboard = await spoiler(page, 704, 0);
    check('Enter on a focused spoiler reveals it',
      byKeyboard.revealed && byKeyboard.textAlpha > 0, `revealed=${byKeyboard.revealed}`);
    const stillHidden = await spoiler(page, 704, 1);
    check('revealing one spoiler does not reveal the others in the same message',
      !stillHidden.revealed && stillHidden.textAlpha === 0, `revealed=${stillHidden.revealed}`);

    const pair = '.msg[data-id="705"] .spoiler';
    check('adjacent spoilers have separate content', (await spoiler(page, 705, 1))?.text === 'second');
    await page.focus(pair);
    await page.keyboard.press('Space');
    check('Space reveals just the first spoiler', (await spoiler(page, 705)).revealed &&
      !(await spoiler(page, 705, 1)).revealed);
    const hiddenLink = pair + ' a';
    check('the link inside a spoiler is concealed', await page.$eval(hiddenLink, a => getComputedStyle(a).visibility === 'hidden'));
    await page.click(pair + ':not(.revealed)');
    check('revealing makes the link readable without activating it', await page.$eval(hiddenLink, a =>
      getComputedStyle(a).visibility === 'visible' && !a.closest('.spoiler').hasAttribute('aria-label')));

    // 4. The decision survives a real re-render caused by a live arrival.
    const pushed = await page.evaluate(async () => {
      const response = await fetch('/test/push-arrival');
      return (await response.json()).pushed;
    });
    await sleep(900);
    const afterRender = await page.evaluate(() => ({
      arrived: !!document.querySelector('.msg[data-id="800"]'),
      first: document.querySelector('.msg[data-id="704"] .spoiler')?.classList.contains('revealed'),
      second: document.querySelectorAll('.msg[data-id="704"] .spoiler')[1]?.classList.contains('revealed'),
      earlier: document.querySelector('.msg[data-id="701"] .spoiler')?.classList.contains('revealed'),
    }));
    check('a new message re-renders the conversation', pushed > 0 && afterRender.arrived,
      `pushed to ${pushed}; arrived=${afterRender.arrived}`);
    check('a spoiler you already opened stays open after that re-render',
      afterRender.first === true && afterRender.earlier === true, JSON.stringify(afterRender));
    check('a spoiler you did not open stays closed after that re-render',
      afterRender.second === false, JSON.stringify(afterRender));

    // 5. An edited message says it was edited.
    const edited = await page.evaluate(() => ({
      editedRow: document.querySelector('.msg[data-id="702"] .meta .edited')?.textContent?.trim() || null,
      plainRow: document.querySelector('.msg[data-id="703"] .meta .edited')?.textContent?.trim() || null,
      hidden: document.querySelector('.msg[data-id="706"] .bubble').textContent,
      hiddenEdit: !!document.querySelector('.msg[data-id="706"] .edited, .msg[data-id="706"] .superseded'),
      oldEdit: !!document.querySelector('.msg[data-id="707"] .edited'),
      editedMeta: document.querySelector('.msg[data-id="702"] .meta')?.textContent?.trim(),
    }));
    check('an edited message is marked as edited', edited.editedRow === 'edited', JSON.stringify(edited));
    check('an untouched message is not marked as edited', edited.plainRow === null, JSON.stringify(edited));
    check('a server-hidden edit keeps its text and hides edit indicators',
      edited.hidden.includes('a silent update') && !edited.hiddenEdit, JSON.stringify(edited));
    check('cached edit date alone does not assert the visibility of an older edit',
      !edited.oldEdit, JSON.stringify(edited));
    check('the edit marker does not replace the time or the read tick',
      /✓/.test(edited.editedMeta) && /\d/.test(edited.editedMeta), edited.editedMeta);

    // 5a. One previous version keeps the line it always had, with no time on it.
    const oneLine = await page.evaluate(() => {
      const row = document.querySelector('.msg[data-id="709"]');
      const line = row?.querySelector('.superseded');
      return {
        line: line ? line.textContent.trim() : null,
        inList: !!row?.querySelector('details.superseded-history'),
        body: (row?.querySelector('.body')?.textContent || '').trim(),
        dated: line ? /\d/.test(line.textContent) : null,
      };
    });
    check('one previous version keeps the single was: line and does not open a list',
      /^was: the wording before$/.test(oneLine.line || '') && oneLine.inList === false &&
        oneLine.body === 'the current wording', JSON.stringify(oneLine));
    check('the single line carries no time, because it is the message before the last edit',
      oneLine.dated === false, JSON.stringify(oneLine));

    // 5b. Every version, not just the last one.
    const history = await page.evaluate(() => {
      const row = document.querySelector('.msg[data-id="708"]');
      const details = row && row.querySelector('details.superseded-history');
      return {
        open: !!details,
        expanded: details ? details.hasAttribute('open') : null,
        summary: details ? (details.querySelector('summary')?.textContent || '').trim() : null,
        expected: t('What this message said before it was edited'),
        body: (row?.querySelector('.body')?.textContent || '').trim(),
        versions: details ? [...details.querySelectorAll('.superseded')].map(el => el.textContent.trim()) : [],
        dates: details ? [...details.querySelectorAll('.superseded bdi')].map(el => el.textContent.trim()) : [],
      };
    });
    check('an edit history lists every version the store kept', history.open && history.versions.length === 2,
      JSON.stringify(history));
    check('the wording on screen is the message, not one of the versions',
      history.body === 'third wording' && !history.versions.join(' ').includes('third wording'),
      JSON.stringify(history));
    check('the versions are oldest first',
      /first wording/.test(history.versions[0] || '') && /second wording/.test(history.versions[1] || ''),
      JSON.stringify(history.versions));
    check('each version carries the time it was current',
      history.dates.length === 2 && history.dates.every(d => /\d/.test(d)), JSON.stringify(history.dates));
    check('the history is closed until it is asked for', history.expanded === false, JSON.stringify(history));
    check('the history is labelled with the string the page already had',
      history.summary === history.expected && !!history.summary, JSON.stringify(history));

    // 5c. A wording the message came back to is still a version of it.
    const back = await page.evaluate(() => {
      const row = document.querySelector('.msg[data-id="710"]');
      const details = row && row.querySelector('details.superseded-history');
      return {
        body: (row?.querySelector('.body')?.textContent || '').trim(),
        open: !!details,
        versions: details ? [...details.querySelectorAll('.superseded')].map(el => el.textContent.trim()) : [],
        single: row ? !!row.querySelector('.superseded:not(details .superseded)') : null,
      };
    });
    check('a message that was edited back to its first wording still lists that wording',
      back.open && back.versions.length === 2 &&
        back.versions.some(v => v.includes('return to amber')) &&
        back.versions.some(v => v.includes('middle cobalt')),
      JSON.stringify(back));
    check('and the wording on screen is the message, not a version',
      back.body === 'return to amber' && back.single === false, JSON.stringify(back));

    // 6. Arabic.
    await page.close();
    const ar = await open(browser, port, 'ar');
    const arHistory = await ar.page.evaluate(() => {
      const details = document.querySelector('.msg[data-id="708"] details.superseded-history');
      return {
        summary: details ? (details.querySelector('summary')?.textContent || '').trim() : null,
        expected: t('What this message said before it was edited'),
        was: t('was:'),
        versions: details ? [...details.querySelectorAll('.superseded')].map(el => el.textContent.trim()) : [],
      };
    });
    check('the history label and the was: prefix are translated in Arabic',
      arHistory.summary === arHistory.expected && arHistory.versions.length === 2 &&
        arHistory.versions.every(v => v.includes(arHistory.was)), JSON.stringify(arHistory));
    const arText = await ar.page.evaluate(() => ({
      tick: document.querySelector('.msg[data-id="702"] .meta .tick')?.title,
      edited: document.querySelector('.msg[data-id="702"] .meta .edited')?.textContent?.trim() || null,
      revealTitle: document.querySelector('.msg[data-id="701"] .spoiler')?.getAttribute('title'),
    }));
    check('the read tick is Arabic', arText.tick === 'مقروءة', arText.tick);
    check('the edit marker is Arabic', arText.edited === 'معدَّلة', String(arText.edited));
    check('the spoiler invites pressing in Arabic', arText.revealTitle === 'اضغط للكشف', String(arText.revealTitle));
    await ar.page.click('.msg[data-id="701"] .spoiler');
    await sleep(300);
    const arRevealed = await spoiler(ar.page, 701);
    check('a spoiler can be opened in the Arabic window too', arRevealed.revealed && arRevealed.textAlpha > 0);
    check('no uncaught page errors', errors.length === 0 && ar.errors.length === 0,
      [...errors, ...ar.errors].slice(0, 2).join(' | '));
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
