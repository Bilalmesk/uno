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
    out: false, reply_to: 904, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'chat:1', msg_id: 906, sender_key: 'user:2', ts: NOW - 40,
    text: 'UNKNOWN-DUMMY-PRIVATE', media_kind: '', media_json: '', entities: '',
    out: false, reply_to: 0, edit_ts: 0, reactions: '', noforwards: 'unknown',
  },
  {
    peer_key: 'chat:1', msg_id: 907, sender_key: 'user:2', ts: NOW - 30,
    text: 'MALFORMED-DUMMY-PRIVATE', media_kind: '', media_json: '',
    entities: '[{"t":"spoiler","o":0,"l":999}]',
    out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'chat:1', msg_id: 908, sender_key: 'user:2', ts: NOW - 20,
    text: 'visible styled caption', media_kind: 'file', media_json: '{"kind":"file","name":"dummy.pdf","doc_id":123}',
    entities: '[{"t":"bold","o":0,"l":7}]', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'chat:1', msg_id: 909, sender_key: 'user:2', ts: NOW - 10,
    text: 'ordinary photo', media_kind: 'photo',
    media_json: '{"kind":"photo","photo_id":123,"w":2,"h":2,"size":77}',
    photo_revision: 'f'.repeat(32), entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
];

function serve() {
  const streams = [];
  const policy = { blocked: new Set([904, 906]), requests: 0, photoReads: 0, held: null, holdNext: false };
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
          dialog: { peer_key: 'chat:1', pinned: false, unread: 0, top_message: 909, read_outbox: 909, read_inbox: 909, folder: 0, order_ts: NOW },
          last: MESSAGES[0],
        }],
        chat_folders: { filters: [] },
      });
    }
    if (p === '/api/messages') {
      return json(res, { messages: MESSAGES, peers: { 'chat:1': PEER, 'user:2': SENDER }, read_outbox: 909, read_inbox: 909 });
    }
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'x' });
    if (p === '/api/avatar') { res.writeHead(404); return res.end(); }
    if (p === '/api/media-b64' && Number(url.searchParams.get('id')) === 909) {
      policy.photoReads++;
      return json(res, { mime: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFElEQVR4nGP4z8DAAMIM////ZwAAHu8E/KPItPcAAAAASUVORK5CYII=' });
    }
    // Exact-source proof fixture, never a live Telegram account.
    if (p === '/api/message-shot/verify') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        policy.requests++;
        const asked = JSON.parse(body || '{}');
        const answer = () => {
          const valid = asked.peer === 'chat:1' && Array.isArray(asked.ids) && asked.ids.length &&
            asked.ids.every(id => {
              const m = MESSAGES.find(m => m.msg_id === id), source = asked.sources?.[id];
              return m && source && !policy.blocked.has(id) && source.text === m.text &&
                source.entities === m.entities && source.edit_ts === m.edit_ts &&
                source.media_kind === m.media_kind && source.sender_key === m.sender_key &&
                source.ts === m.ts && source.out === m.out && source.reply_to === m.reply_to &&
                source.photo_revision === (m.photo_revision || '') && source.reactions === m.reactions;
            });
          return json(res, valid ? { proof: 'a'.repeat(64) } : {});
        };
        if (policy.holdNext) { policy.holdNext = false; policy.held = answer; }
        else answer();
      });
      return;
    }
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
          for (const one of asked.ids) states[String(one)] = policy.blocked.has(Number(one)) ? 'protected' : 'allowed';
          return json(res, { states });
        }
        return json(res, { state: policy.blocked.has(id) ? 'protected' : 'allowed' });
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
  return { server, policy };
}

// openMenu right-clicks a message the way a person does. The handlers check
// event.isTrusted, so a dispatched event would prove nothing.
async function openMenu(page, id, keyboard = false) {
  if (keyboard) {
    // Quote buttons and actual photo pixels own their own pointer context
    // menus. Exercise the real, trusted row keyboard menu for these rows.
    const message = await page.$(`.msg[data-id="${id}"]`);
    if (!message) return false;
    await message.evaluate(node => {
      node.scrollIntoView({ block: 'center' });
      node.tabIndex = -1; node.focus({ preventScroll: true });
    });
    await sleep(150);
    await page.keyboard.down('Shift');
    await page.keyboard.press('F10');
    await page.keyboard.up('Shift');
    await sleep(250);
    return page.evaluate(() => !document.querySelector('#message-menu').hidden);
  }
  const row = await page.$(`.msg[data-id="${id}"] .bubble`);
  if (!row) return false;
  await row.evaluate(node => node.scrollIntoView({ block: 'center' }));
  await sleep(100);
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

async function openShot(page, id, keyboard = false) {
  if (!await openMenu(page, id, keyboard)) {
    console.log('Missing fixture message menu for row', id, keyboard ? 'keyboard' : 'pointer');
    return false;
  }
  const actions = await menuActions(page);
  if (!actions.includes('shot')) {
    console.log('Missing fixture shot action for row', id, actions.join(','));
    return false;
  }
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
      value: { write: async (items) => {
        const png = await items[0].getType('image/png');
        window.__clip = items.map(item => item.types);
        window.__clipBytes = Array.from(new Uint8Array(await png.arrayBuffer()));
        window.__writes = (window.__writes || 0) + 1;
      } },
    });
    window.__downloads = [];
    const objects = new Map();
    const createURL = URL.createObjectURL.bind(URL), revokeURL = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = function patched(blob) {
      const url = createURL(blob); objects.set(url, blob); return url;
    };
    URL.revokeObjectURL = function patched(url) { objects.delete(url); revokeURL(url); };
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function patched() {
      if (this.download) {
        if (window.__failShotSave) throw new Error('synthetic synchronous download refusal');
        const record = { name: this.download, href: this.href };
        window.__downloads.push(record);
        // Read precisely the Blob passed to the real object-URL constructor.
        // Do not fetch blob: through connect-src or weaken the shipped CSP.
        const png = objects.get(this.href);
        if (png) png.arrayBuffer().then(bytes => { record.bytes = Array.from(new Uint8Array(bytes)); });
        return;
      }
      return click.call(this);
    };
    // Capture only actual canvas fillText inputs from the dummy fixture.
    window.__shotInk = [];
    window.__shotPhotos = 0;
    const drawImage = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function patched(...args) {
      if (this.canvas.id === 'message-shot-canvas') window.__shotPhotos++;
      return drawImage.call(this, ...args);
    };
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function patched(text, ...args) {
      if (this.canvas.id === 'message-shot-canvas') window.__shotInk.push(String(text));
      return fillText.call(this, text, ...args);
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

    // 7. Concealment is permanent in an exported shot. No original
    // concealed glyph ever reaches even the actual canvas drawing call.
    await page.keyboard.press('Escape');
    await sleep(200);
    await page.evaluate(() => { window.__shotInk = []; });
    check('the verified shot opens on a message with a spoiler', await openShot(page, 903));
    const hiddenState = await shotState(page);
    const hiddenInk = await page.evaluate(() => [...window.__shotInk]);
    check('concealed source is replaced before canvas drawing',
      hiddenInk.some(x => x.includes('██████')) && hiddenInk.every(x => !x.includes('hidden')), hiddenInk.join('|'));
    const revealOff = await page.$eval('[data-shot-option="spoilers"]', el => el.disabled && !el.checked);
    check('spoiler reveal stays disabled in an exported shot', revealOff);
    await setOption(page, 'spoilers', true);
    const stillHidden = await shotState(page);
    check('the disabled control cannot redraw concealed text',
      stillHidden.height === hiddenState.height && await page.evaluate(() => window.__shotInk.every(x => !x.includes('hidden'))));
 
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
    const downloads = await page.evaluate(() => (window.__downloads || []).map(({ name, href }) => ({ name, href })));
    check('save downloads a picture with a name',
      downloads.length === 1 && /^uno-shot-\d+\.png$/.test(downloads[0].name) && downloads[0].href.startsWith('blob:'),
      JSON.stringify(downloads));
    const samePNG = await page.evaluate(() => {
      const a = window.__clipBytes, b = window.__downloads[0]?.bytes;
      return !!a && !!b && a.length > 8 && a[0] === 137 && a[1] === 80 && a[2] === 78 && a[3] === 71 &&
        a.length === b.length && a.every((v, i) => v === b[i]);
    });
    check('copy/save use the exact same verified PNG bytes', samePNG);
    check('save reports only requested download, not completed disk write',
      await page.evaluate(() => Array.from(document.querySelectorAll('#toasts .toast')).some(el =>
        el.textContent === 'Shot download requested.')) &&
      await page.evaluate(() => Array.from(document.querySelectorAll('#toasts .toast')).every(el =>
        el.textContent !== 'Shot saved.')));
    await page.evaluate(() => { window.__failShotSave = true; });
    await page.click('#message-shot-save');
    await sleep(350);
    check('synchronous download error is save-specific and creates no new download',
      await page.evaluate(() => window.__downloads.length === 1 &&
        Array.from(document.querySelectorAll('#toasts .toast.bad')).some(el => el.textContent === 'Could not request the shot download.')));
    await page.evaluate(() => { window.__failShotSave = false; });

    // 11. Escape closes it.
    await page.keyboard.press('Escape');
    await sleep(250);
    const closed = await shotState(page);
    check('escape closes and clears the shot canvas', closed.open === false && closed.width === 1 && closed.height === 1,
      `${closed.open} ${closed.width}x${closed.height} focus=${closed.focused}`);

    // Unknown and malformed material must never reach preview or output.
    for (const id of [906, 907]) {
      await page.evaluate(() => { window.__shotInk = []; });
      await openMenu(page, id);
      if ((await menuActions(page)).includes('shot')) await page.click('#message-menu [data-message-menu-action="shot"]');
      await sleep(350);
      check('refused row ' + id + ' never reaches canvas',
        await page.evaluate(() => document.querySelector('#message-shot').hidden && window.__shotInk.length === 0));
    }

    // A protected quote cannot become plaintext in an otherwise allowed shot.
    await page.evaluate(() => { window.__shotInk = []; });
    check('ordinary reply still opens a shot', await openShot(page, 905, true));
    const quoted = await page.evaluate(() => window.__shotInk.join('|'));
    check('unverified quote is a generic reply marker only', quoted.includes('Reply') && !quoted.includes('this one may not be copied'), quoted);
    await page.keyboard.press('Escape');
    await sleep(150);

    check('verified formatted document caption is retained', await openShot(page, 908));
    await page.keyboard.press('Escape');
    await sleep(150);
    check('verified photo caption is retained', await openShot(page, 909, true));
    check('the exact verified dummy photo is painted', await page.evaluate(() => window.__shotPhotos > 0));
    await page.keyboard.press('Escape');
    await sleep(150);

    // A held first proof must not even request real photo bytes. Refusal
    // leaves the previous preview closed and no new bitmap decoded.
    const photoReadsBefore = app.policy.photoReads;
    await page.evaluate(() => { window.__shotPhotos = 0; });
    await openMenu(page, 909, true);
    app.policy.holdNext = true;
    await page.click('#message-menu [data-message-menu-action="shot"]');
    for (let i = 0; i < 40 && !app.policy.held; i++) await sleep(20);
    check('held first photo proof has requested no image bytes', !!app.policy.held && app.policy.photoReads === photoReadsBefore);
    app.policy.blocked.add(909);
    app.policy.held?.(); app.policy.held = null;
    await sleep(350);
    check('refused photo proof never decodes or paints the image', app.policy.photoReads === photoReadsBefore &&
      await page.evaluate(() => document.querySelector('#message-shot').hidden && window.__shotPhotos === 0));
    app.policy.blocked.delete(909);

    // An independently verified in-place protection update can change the
    // cached row even without an edit/repaint. Clear an idle shot immediately.
    check('idle ordinary preview opens before an in-place policy response', await openShot(page, 901));
    app.policy.blocked.add(901);
    await page.evaluate(async () => { await messageProtection(state.messages.find(m => m.msg_id === 901)); });
    check('in-place policy update immediately scrubs idle preview',
      await page.evaluate(() => document.querySelector('#message-shot').hidden &&
        document.querySelector('#message-shot-canvas').width === 1));
    app.policy.blocked.delete(901);
    await page.evaluate(() => { void openPeer('chat:1', 0, null, { latest: true }); });
    await page.waitForSelector('.msg[data-id="901"]');
    await sleep(350);

    // The existing visual streamer mask must not be removed by a canvas.
    await page.evaluate(() => { window.__shotInk = []; window.__unoToggleStreamer(); });
    check('masked mode still allows a verified ordinary shot', await openShot(page, 901));
    const maskedInk = await page.evaluate(() => window.__shotInk.join('|'));
    check('streamer shot keeps content without title, speaker, or date',
      maskedInk.includes('the shot draws this line') && !maskedInk.includes('Team Room') &&
      !maskedInk.includes('Karim') && !/\d{1,2}:\d{2}/.test(maskedInk), maskedInk);
    check('masked identifying options are disabled without changing the stored choice',
      await page.evaluate(() => ['date', 'header', 'colourful'].every(name => {
        const input = document.querySelector(`[data-shot-option="${name}"]`);
        return input.disabled && !input.checked;
      })));
    await page.evaluate(() => window.__unoToggleStreamer());
    await sleep(150);
    check('turning masking off retires the open preview', await page.evaluate(() => document.querySelector('#message-shot').hidden));
    await openMenu(page, 901);
    app.policy.holdNext = true;
    await page.click('#message-menu [data-message-menu-action="shot"]');
    for (let i = 0; i < 40 && !app.policy.held; i++) await sleep(20);
    await page.evaluate(() => window.__unoToggleStreamer());
    app.policy.held?.(); app.policy.held = null;
    await sleep(350);
    check('mask toggle also retires a held permission request', await page.evaluate(() => document.querySelector('#message-shot').hidden));
    await page.evaluate(() => window.__unoToggleStreamer());

    // Revoke permission while Copy's proof is in flight. ClipboardItem must
    // receive no PNG bytes and the stale preview must be scrubbed.
    check('ordinary shot opens before permission is revoked', await openShot(page, 901));
    const writesBefore = await page.evaluate(() => window.__writes || 0);
    app.policy.holdNext = true;
    await page.click('#message-shot-copy');
    for (let i = 0; i < 40 && !app.policy.held; i++) await sleep(20);
    check('copy asks for a fresh proof', Boolean(app.policy.held));
    app.policy.blocked.add(901);
    app.policy.held?.(); app.policy.held = null;
    await sleep(350);
    check('revoked copy passes no PNG to clipboard and clears preview',
      await page.evaluate(before => (window.__writes || 0) === before &&
        document.querySelector('#message-shot').hidden && document.querySelector('#message-shot-canvas').width === 1, writesBefore));
    app.policy.blocked.delete(901);

    // Save starts with private preview permission; a chat retirement while
    // the proof is held must not create an object URL or a download.
    check('shot opens again after policy is restored', await openShot(page, 901));
    const savedBefore = await page.evaluate(() => window.__downloads.length);
    app.policy.holdNext = true;
    await page.click('#message-shot-save');
    for (let i = 0; i < 40 && !app.policy.held; i++) await sleep(20);
    check('save asks for a fresh proof', Boolean(app.policy.held));
    check('pending output retains keyboard focus inside preview', await page.evaluate(() =>
      document.querySelector('#message-shot').contains(document.activeElement)));
    await page.evaluate(() => { void openPeer('chat:1', 0, null, { latest: true }); });
    app.policy.held?.(); app.policy.held = null;
    await page.waitForSelector('.msg[data-id="901"]');
    await sleep(350);
    check('retired chat save cannot download an earlier shot',
      await page.evaluate(before => window.__downloads.length === before &&
        document.querySelector('#message-shot').hidden, savedBefore));

    // Two actual asynchronous encodes finish out of order. Only the current
    // drawing's PNG may be used, and Copy/Save remain disabled while drawing.
    check('shot opens for delayed PNG generation', await openShot(page, 901));
    await page.evaluate(() => {
      window.__heldEncodes = [];
      const native = HTMLCanvasElement.prototype.toBlob;
      window.__restoreEncode = () => { HTMLCanvasElement.prototype.toBlob = native; };
      HTMLCanvasElement.prototype.toBlob = function(callback, ...args) {
        const record = { made: null, callback };
        window.__heldEncodes.push(record);
        return native.call(this, made => { record.made = made; }, ...args);
      };
    });
    await setOption(page, 'header', false);
    await setOption(page, 'date', false);
    await page.waitForFunction(() => window.__heldEncodes.length === 2 && window.__heldEncodes.every(e => e.made));
    check('both output buttons are disabled while PNG is being generated',
      await page.evaluate(() => document.querySelector('#message-shot-copy').disabled &&
        document.querySelector('#message-shot-save').disabled));
    await page.evaluate(async () => {
      const last = window.__heldEncodes[1], first = window.__heldEncodes[0];
      window.__latestPNG = Array.from(new Uint8Array(await last.made.arrayBuffer()));
      last.callback(last.made); first.callback(first.made);
    });
    await page.click('#message-shot-copy');
    await sleep(400);
    check('late first encode cannot replace the newest PNG',
      await page.evaluate(() => window.__latestPNG.length === window.__clipBytes.length &&
        window.__latestPNG.every((v, i) => v === window.__clipBytes[i])));

    // An actual message update invalidates the displayed source while another
    // PNG callback is held. It cannot resurrect the retired preview.
    await setOption(page, 'header', true);
    await page.waitForFunction(() => window.__heldEncodes.length === 3 && window.__heldEncodes.every(e => e.made));
    await page.evaluate(() => {
      const current = state.messages.find(m => m.msg_id === 901);
      appendMessage({ ...current, noforwards: 'protected' }, true);
      const late = window.__heldEncodes[2];
      late.callback(late.made);
      window.__restoreEncode();
    });
    check('policy change during encode clears the preview and late PNG',
      await page.evaluate(() => document.querySelector('#message-shot').hidden &&
        document.querySelector('#message-shot-canvas').width === 1 &&
        document.querySelector('#message-shot-copy').disabled));
    // Reload the dummy current history to reset that synthetic policy update.
    await page.evaluate(() => { void openPeer('chat:1', 0, null, { latest: true }); });
    await page.waitForSelector('.msg[data-id="901"]');
    await sleep(350);
    // Restore the fixture's default display options.
    await openShot(page, 901);
    await setOption(page, 'date', true);
    await page.keyboard.press('Escape');
    await sleep(150);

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
    await ar.page.click('#message-shot-save');
    await sleep(350);
    check('Arabic Save reports a requested download',
      await ar.page.evaluate(() => Array.from(document.querySelectorAll('#toasts .toast')).some(el =>
        el.textContent === 'طُلب تنزيل اللقطة')));
    await ar.page.keyboard.press('Escape');
    // The core-exit event is fatal even when a valid proof reply was already
    // in flight on the page's HTTP/IPC boundary. No old output may complete.
    const exitErrors = [];
    for (const action of ['copy', 'save']) {
      const disposable = await open(browser, port);
      const p = disposable.page;
      exitErrors.push(disposable.errors);
      check('core-exit ' + action + ' fixture opens a verified preview', await openShot(p, 901));
      app.policy.holdNext = true;
      await p.click('#message-shot-' + action);
      for (let i = 0; i < 40 && !app.policy.held; i++) await sleep(20);
      check('core-exit ' + action + ' has a held fresh proof', Boolean(app.policy.held));
      await p.evaluate(() => window.__unoEvent('core_exit', { exit_code: 1, lines: ['synthetic core exit'] }));
      const scrubbed = await p.evaluate(() => document.querySelector('#app').hidden &&
        document.querySelector('#message-shot').hidden && document.querySelector('#message-shot-canvas').width === 1);
      check('core-exit ' + action + ' immediately clears the independent overlay', scrubbed);
      app.policy.held?.(); app.policy.held = null;
      await sleep(350);
      check('core-exit ' + action + ' late allowed proof passes no output',
        await p.evaluate(() => (window.__writes || 0) === 0 && window.__downloads.length === 0 &&
          document.querySelector('#message-shot').hidden && document.querySelector('#message-shot-canvas').width === 1));
      await p.close();
    }
    const bootFailure = await open(browser, port);
    check('boot-failure idle fixture opens verified preview', await openShot(bootFailure.page, 901));
    await bootFailure.page.evaluate(() => bootFailed(new Error('synthetic startup failure')));
    check('boot failure also scrubs an idle preview',
      await bootFailure.page.evaluate(() => document.querySelector('#app').hidden &&
        document.querySelector('#message-shot').hidden && document.querySelector('#message-shot-canvas').width === 1));
    exitErrors.push(bootFailure.errors);
    await bootFailure.page.close();
    const pageErrors = [...errors, ...ar.errors, ...exitErrors.flat()];
    check('no uncaught page errors', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '));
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
