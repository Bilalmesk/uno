// The message shot: the action, the window, its options and its themes.
//
// A shot is a picture of what a person already sees, so the parts worth pinning
// are the ones that can lie: an option that does not change the picture, a
// spoiler drawn in the open when the chat hid it, a protected message offered
// the action at all, or a Copy that says "Copied" without putting anything on
// the clipboard.
//
// Every check here reads the canvas the window is showing rather than a flag,
// because the canvas is the thing that gets sent.
//
//   node test/ui/message-shot.js
//
// Self-contained, the way message-appearance.js is: it serves web/static itself.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NOW = Math.floor(Date.now() / 1000);

const PEER = {
  key: 'chat:1', kind: 'chat', id: 1, access_hash: 0, title: 'Team Room', username: '',
  photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: NOW,
};
const SENDER = {
  key: 'user:2', kind: 'user', id: 2, access_hash: 0, title: 'Karim El Yaagoubi', username: 'karim',
  photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: NOW,
};

// A spoiler over "hidden" in message 903: the chat draws it as blocks until it
// is pressed, and a shot must not quietly undo that.
const SPOILED = 'the hidden part';
const SPOILER_AT = SPOILED.indexOf('hidden');

const MESSAGES = [
  {
    peer_key: 'chat:1', msg_id: 901, sender_key: 'user:2', ts: NOW - 400,
    text: 'the shot draws this line', media_kind: '', media_json: '', entities: '',
    out: false, reply_to: 0, edit_ts: 0,
    reactions: JSON.stringify([{ emoji: '🔥', count: 3, chosen: false }]),
  },
  {
    peer_key: 'chat:1', msg_id: 902, sender_key: 'user:5012345678', ts: NOW - 300,
    text: 'my reply with a reaction', media_kind: '', media_json: '', entities: '',
    out: true, reply_to: 0, edit_ts: 0,
    reactions: JSON.stringify([{ emoji: '👍', count: 2, chosen: false }]),
  },
  {
    peer_key: 'chat:1', msg_id: 903, sender_key: 'user:2', ts: NOW - 200,
    text: SPOILED, media_kind: '', media_json: '',
    entities: JSON.stringify([{ t: 'spoiler', o: SPOILER_AT, l: 'hidden'.length }]),
    out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    // The core's own answer that this may not leave the app.
    peer_key: 'chat:1', msg_id: 904, sender_key: 'user:2', ts: NOW - 100,
    text: 'this one may not be copied', media_kind: '', media_json: '', entities: '',
    out: false, reply_to: 0, edit_ts: 0, reactions: '', noforwards: 'protected',
  },
  {
    peer_key: 'chat:1', msg_id: 905, sender_key: 'user:2', ts: NOW - 50,
    text: 'answering the first line', media_kind: '', media_json: '', entities: '',
    out: false, reply_to: 901, edit_ts: 0, reactions: '',
  },
];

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
      return json(res, {
        state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop',
        self: { id: 5012345678, first_name: 'Bilal', last_name: '', username: 'bilalmesk', phone: '', photo_id: 0 },
      });
    }
    if (p === '/api/dialogs') {
      return json(res, {
        dialogs: [{
          peer: PEER,
          dialog: { peer_key: 'chat:1', pinned: false, unread: 0, top_message: 905, read_outbox: 905, read_inbox: 905, folder: 0, order_ts: NOW },
          last: MESSAGES[0],
        }],
        chat_folders: { filters: [] },
      });
    }
    if (p === '/api/messages') {
      return json(res, { messages: MESSAGES, peers: { 'chat:1': PEER, 'user:2': SENDER }, read_outbox: 905, read_inbox: 905 });
    }
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'x' });
    if (p === '/api/avatar') { res.writeHead(404); return res.end(); }
    // The core's answer about one message: 904 is the protected one.
    if (p === '/api/message-protection') {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        let asked = {};
        try { asked = JSON.parse(body || '{}'); } catch (err) { asked = {}; }
        const id = Number(asked.msg_id);
        if (Array.isArray(asked.ids)) {
          const states = {};
          for (const one of asked.ids) states[String(one)] = Number(one) === 904 ? 'protected' : 'allowed';
          return json(res, { states });
        }
        return json(res, { state: id === 904 ? 'protected' : 'allowed' });
      });
      return;
    }
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': open\n\n');
      streams.push(res);
      return;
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

// openMenu right-clicks a message the way a person does. The handlers check
// event.isTrusted, so a dispatched event would prove nothing.
async function openMenu(page, id) {
  const row = await page.$(`.msg[data-id="${id}"] .bubble`);
  if (!row) return false;
  const box = await row.boundingBox();
  if (!box) return false;
  await page.mouse.click(box.x + Math.min(24, box.width / 2), box.y + Math.min(18, box.height / 2), { button: 'right' });
  await sleep(250);
  return page.evaluate(() => !document.querySelector('#message-menu').hidden);
}

const menuActions = (page) => page.$$eval('#message-menu [data-message-menu-action]',
  (items) => items.map((item) => item.dataset.messageMenuAction));

// shotState reads the window the way the person sees it: is it open, how big is
// the picture, and what colour is a given point on it.
async function shotState(page) {
  return page.evaluate(() => {
    const root = document.querySelector('#message-shot');
    const canvas = document.querySelector('#message-shot-canvas');
    if (!root || !canvas) return null;
    const ctx = canvas.getContext('2d');
    const at = (x, y) => {
      const data = ctx.getImageData(Math.round(x), Math.round(y), 1, 1).data;
      return [data[0], data[1], data[2], data[3]];
    };
    const image = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const colours = new Set();
    for (let i = 0; i < image.length; i += 4 * 37) colours.add(`${image[i]},${image[i + 1]},${image[i + 2]}`);
    return {
      open: !root.hidden,
      width: canvas.width,
      height: canvas.height,
      colours: colours.size,
      corner: at(2, 2),
      sample: at(canvas.width / 2, canvas.height / 2),
      title: document.querySelector('#message-shot-title').textContent.trim(),
      focused: document.activeElement ? document.activeElement.id : '',
    };
  });
}

// whiteRun is the widest horizontal run of near-white pixels anywhere in the
// picture. A spoiler that is still hidden is drawn as a filled block, so it
// leaves a run the width of the hidden words; the same words revealed leave the
// thin strokes of glyphs. Reading the widest run tells the block from the
// letters without the harness knowing where either one landed.
async function whiteRun(page) {
  return page.evaluate(() => {
    const canvas = document.querySelector('#message-shot-canvas');
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    const white = (x, y) => {
      const at = (y * canvas.width + x) * 4;
      return data[at] > 200 && data[at + 1] > 200 && data[at + 2] > 200;
    };
    let best = 0;
    for (let y = 0; y < canvas.height; y += 1) {
      let run = 0;
      for (let x = 0; x < canvas.width; x += 1) {
        run = white(x, y) ? run + 1 : 0;
        if (run > best) best = run;
      }
    }
    return best;
  });
}

async function setOption(page, name, on) {
  await page.evaluate((option, want) => {
    const input = document.querySelector(`[data-shot-option="${option}"]`);
    if (!input) return;
    if (input.checked !== want) input.click();
  }, name, on);
  await sleep(250);
}

async function openShot(page, id) {
  if (!await openMenu(page, id)) return false;
  const actions = await menuActions(page);
  if (!actions.includes('shot')) return false;
  await page.click('#message-menu [data-message-menu-action="shot"]');
  await page.waitForSelector('#message-shot:not([hidden])', { timeout: 8000 });
  await sleep(400);
  return true;
}

async function open(browser, port, lang) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/avatar|404/.test(m.text())) errors.push(m.text()); });
  await page.evaluateOnNewDocument((value) => {
    if (value) localStorage.setItem('uno-lang', value);
    // The clipboard and the download are the two ways a shot leaves the window.
    // Both are recorded rather than performed: a headless browser has no
    // clipboard to write to and no place to save a file.
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { write: (items) => { window.__clip = items.map((item) => item.types); return Promise.resolve(); } },
    });
    window.__downloads = [];
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function patched() {
      if (this.download) { window.__downloads.push({ name: this.download, href: this.href }); return; }
      return click.call(this);
    };
  }, lang || '');
  await page.goto(`http://127.0.0.1:${port}/#peer=chat:1`, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.waitForSelector('.msg[data-id="901"]', { timeout: 15000 });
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

    // 1. The action is in the menu for a message that may leave the app.
    await openMenu(page, 901);
    check('the menu offers a message shot', (await menuActions(page)).includes('shot'),
      (await menuActions(page)).join(','));
    await page.keyboard.press('Escape');
    await sleep(150);

    // 2. A protected message is not offered it: the core said these bytes stay.
    await openMenu(page, 904);
    const protectedActions = await menuActions(page);
    check('a protected message is not offered a shot', !protectedActions.includes('shot'), protectedActions.join(','));
    await page.keyboard.press('Escape');
    await sleep(150);

    // 3. A person who has never touched an option gets the documented defaults,
    // not a blank window and not an unchecked box.
    check('the shot window opens', await openShot(page, 901));
    const untouched = await page.evaluate(() => ({
      stored: localStorage.getItem('uno-message-shot'),
      boxes: Object.fromEntries([...document.querySelectorAll('[data-shot-option]')]
        .map((input) => [input.dataset.shotOption, input.checked])),
      theme: document.querySelector('[data-shot-theme]').value,
      accentOff: document.querySelector('[data-shot-accent]').disabled,
    }));
    check('an untouched shot starts at the documented defaults',
      untouched.stored === null && untouched.theme === 'app' && untouched.accentOff === true &&
        untouched.boxes.background === true && untouched.boxes.date === true &&
        untouched.boxes.reactions === true && untouched.boxes.header === true &&
        untouched.boxes.colourful === true && untouched.boxes.spoilers === false,
      JSON.stringify(untouched));
    const opened = await shotState(page);
    check('the preview is the picture, at a real size',
      opened.open && opened.width > 200 && opened.height > 40, `${opened.width}x${opened.height}`);
    check('the picture is drawn, not blank', opened.colours >= 3, `${opened.colours} colours`);

    // 4. Background off paints white behind the bubbles; on paints the theme.
    const withBackground = opened.corner;
    await setOption(page, 'background', false);
    const noBackground = await shotState(page);
    check('the background option changes what is behind the bubbles',
      withBackground.join(',') !== noBackground.corner.join(',') &&
        noBackground.corner.slice(0, 3).every((v) => v > 250),
      `${withBackground.join(',')} -> ${noBackground.corner.join(',')}`);
    await setOption(page, 'background', true);

    // 5. The chat header and the date each add their own row.
    const full = await shotState(page);
    await setOption(page, 'header', false);
    const noHeader = await shotState(page);
    check('the chat header can be turned off', noHeader.height < full.height, `${full.height} -> ${noHeader.height}`);
    await setOption(page, 'header', true);
    await setOption(page, 'date', false);
    const noDate = await shotState(page);
    check('the date row can be turned off', noDate.height < full.height, `${full.height} -> ${noDate.height}`);
    await setOption(page, 'date', true);

    // 6. Reactions are drawn, and their option removes them.
    const withReactions = await shotState(page);
    await setOption(page, 'reactions', false);
    const withoutReactions = await shotState(page);
    check('the reactions option changes the picture', withoutReactions.height < withReactions.height,
      `${withReactions.height} -> ${withoutReactions.height}`);
    await setOption(page, 'reactions', true);

    // 7. A spoiler stays hidden unless it is asked for. The spoiled message is
    // its own shot, so the ink counted here is that message's line and not a
    // neighbour's.
    await page.keyboard.press('Escape');
    await sleep(200);
    check('the shot opens on the message with the spoiler', await openShot(page, 903));
    const hiddenState = await shotState(page);
    const hiddenRun = await whiteRun(page);
    await setOption(page, 'spoilers', true);
    const revealed = await shotState(page);
    const revealedRun = await whiteRun(page);
    check('a spoiler that is still hidden is drawn as a block', hiddenRun >= 20, `${hiddenRun}px of white`);
    check('revealing a spoiler replaces the block with the words',
      revealed.height === hiddenState.height && revealedRun < hiddenRun,
      `block ${hiddenRun}px -> letters ${revealedRun}px, height ${hiddenState.height} -> ${revealed.height}`);
    await setOption(page, 'spoilers', false);

    // 8. The theme changes the colours of the picture.
    const appTheme = await shotState(page);
    await page.select('[data-shot-theme]', 'dark');
    await sleep(300);
    const darkTheme = await shotState(page);
    check('the dark theme repaints the picture', appTheme.corner.join(',') !== darkTheme.corner.join(','),
      `${appTheme.corner.join(',')} -> ${darkTheme.corner.join(',')}`);
    await page.select('[data-shot-theme]', 'custom');
    await sleep(200);
    const accentEnabled = await page.$eval('[data-shot-accent]', (el) => !el.disabled);
    check('the accent colour belongs to the custom theme only', accentEnabled === true, String(accentEnabled));
    await page.evaluate(() => {
      const input = document.querySelector('[data-shot-accent]');
      input.value = '#ff0000';
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await sleep(300);
    const custom = await shotState(page);
    check('the custom accent repaints the picture', custom.corner.join(',') !== darkTheme.corner.join(','),
      `${darkTheme.corner.join(',')} -> ${custom.corner.join(',')}`);
    await page.select('[data-shot-theme]', 'app');
    await sleep(250);

    // 9. Copy puts a PNG on the clipboard, and says so only after it did.
    await page.click('#message-shot-copy');
    await sleep(400);
    const clip = await page.evaluate(() => window.__clip || []);
    check('copy hands the clipboard a PNG', clip.length === 1 && clip[0].includes('image/png'), JSON.stringify(clip));

    // 10. Save downloads the picture with a name.
    await page.click('#message-shot-save');
    await sleep(400);
    const downloads = await page.evaluate(() => window.__downloads || []);
    check('save downloads a picture with a name',
      downloads.length === 1 && /^uno-shot-\d+\.png$/.test(downloads[0].name) && downloads[0].href.startsWith('blob:'),
      JSON.stringify(downloads));

    // 11. Escape closes it.
    await page.keyboard.press('Escape');
    await sleep(250);
    const closed = await shotState(page);
    check('escape closes the shot window', closed.open === false);

    // 12. A selection is drawn as one picture.
    await openMenu(page, 901);
    await page.click('#message-menu [data-message-menu-action="select"]');
    await sleep(250);
    const box = await page.$('.msg[data-id="902"] .select-check');
    const area = box ? await box.boundingBox() : null;
    if (area) await page.mouse.click(area.x + area.width / 2, area.y + area.height / 2);
    await sleep(300);
    const selected = await page.evaluate(() =>
      document.querySelector('.msg[data-id="902"] .select-check')?.getAttribute('aria-checked') === 'true');
    const barShot = await page.$('#sel-bar [data-sel="shot"]');
    check('the selection bar offers a shot of the selection', Boolean(barShot));
    if (barShot && selected) {
      await page.click('#sel-bar [data-sel="shot"]');
      await page.waitForSelector('#message-shot:not([hidden])', { timeout: 8000 });
      await sleep(400);
      const many = await shotState(page);
      check('a shot of two messages is taller than one', many.height > opened.height,
        `${opened.height} -> ${many.height}`);
      await page.keyboard.press('Escape');
      await sleep(200);
    }

    // 13. The Arabic window says the same things in Arabic.
    const ar = await open(browser, port, 'ar');
    check('the shot opens in the Arabic window', await openShot(ar.page, 901));
    const arState = await shotState(ar.page);
    check('the window title is Arabic', arState.title === 'لقطة للرسالة', arState.title);
    // A canvas in an Arabic window inherits rtl, and canvas text drawn with an
    // inherited direction lays out from the anchor backwards, off the picture:
    // the first Arabic shot came out with its chat title cut in half. The title
    // starts at the left edge, so ink there is the proof it is inside the frame.
    const arLeftInk = await ar.page.evaluate(() => {
      const canvas = document.querySelector('#message-shot-canvas');
      const data = canvas.getContext('2d').getImageData(0, 0, Math.min(120, canvas.width), 40).data;
      let ink = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i] > 200 && data[i + 1] > 200 && data[i + 2] > 200) ink += 1;
      return ink;
    });
    check('the Arabic window draws the picture inside its frame', arLeftInk > 40, `${arLeftInk} lit pixels at the left edge`);
    await ar.page.keyboard.press('Escape');
    check('no uncaught page errors', errors.length === 0 && ar.errors.length === 0,
      [...errors, ...ar.errors].slice(0, 2).join(' | '));
    await ar.page.close();
    await page.close();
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
