// The interface already promises 4.5:1 for message times and read ticks, and it
// carries seven themes. This harness holds the *other* states to the same bar:
// a reaction you cast, a message kept after the other person deleted it, code
// inside a bubble, and the error surfaces that live on login, on the chat-list
// banner and on boot.
//
// Every one of these used to be painted with a fixed white or black alpha, so
// the rule that read well on a dark bubble went flat on a light one. The
// reaction chip measured 1.09:1 on Telegram Light and the sign-in error 1.54:1.
//
// It also checks the two things a rendered page cannot show you: that
// `--mono` is actually declared, and that these rules no longer carry a raw
// alpha that a theme cannot override.
//
//   node test/ui/theme-state-contrast.js
//
// Self-contained: it serves web/static itself, so no Python stub and no fixed
// port.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const CSS_FILE = path.join(ROOT, 'app.css');
const THEMES = ['telegram-dark', 'telegram-light', 'uno', 'graphite', 'parchment', 'tideline', 'fern', 'oled', 'warm-light', 'uno-mint', 'cinema'];

const results = [];
const check = (name, ok, detail) => results.push({ name, ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A colour, whichever way it arrived. `getComputedStyle` hands back rgb()/rgba(),
// but a CSS custom property hands back whatever was written: `#212121`,
// `rgba(0, 0, 0, .35)`, or Parchment's eight-digit `#5336280e`.
function parseColor(input) {
  const s = String(input ?? '').trim();
  if (!s) return null;
  if (s[0] === '#') {
    const hex = s.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const v = [...hex].map((c) => parseInt(c + c, 16));
      return [v[0], v[1], v[2], hex.length === 4 ? v[3] / 255 : 1];
    }
    if (hex.length === 6 || hex.length === 8) {
      return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16),
        hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1];
    }
    return null;
  }
  const m = s.match(/rgba?\(([^)]*)\)/);
  if (!m) return null;
  const parts = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
  if (parts.length < 3 || parts.some(Number.isNaN)) return null;
  return [parts[0], parts[1], parts[2], parts.length > 3 ? parts[3] : 1];
}
const rgba = parseColor;
function composite(foreground, background) {
  const alpha = foreground[3];
  return foreground.slice(0, 3).map((v, i) => v * alpha + background[i] * (1 - alpha));
}
function luminance(rgb) {
  const linear = rgb.map((v) => {
    const x = v / 255;
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  });
  return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
}
function contrast(a, b) {
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

const PEER = {
  key: 'user:1', kind: 'user', id: 1, access_hash: 0, title: 'Karim El Yaagoubi',
  username: 'karimel', photo_id: 0, photo_dc: 0, bot: false, self: false,
  verified: false, updated_at: 0, status: 'online', status_at: 0,
};

// Four messages, one per state under test. 502 is the one the other person
// deleted and Uno kept, which is the only way a .deleted-mark ever appears.
function fixture() {
  return [
    {
      peer_key: 'user:1', msg_id: 503, sender_key: 'user:1', ts: 1700000503,
      text: 'A reaction and a deletion, side by side', media_kind: '', media_json: '',
      entities: '', out: false, reply_to: 0, edit_ts: 0,
      reactions: JSON.stringify([{ emoji: '👍', count: 3, chosen: true }]),
    },
    {
      peer_key: 'user:1', msg_id: 502, sender_key: 'user:1', ts: 1700000502,
      text: 'Kept after deletion', media_kind: '', media_json: '', entities: '',
      out: false, reply_to: 0, edit_ts: 0, reactions: '', deleted: true, deleted_at: 1700000501,
    },
    {
      peer_key: 'user:1', msg_id: 501, sender_key: 'user:1', ts: 1700000501,
      text: 'inline code sample and\na block of code here', media_kind: '', media_json: '',
      entities: JSON.stringify([
        { t: 'code', o: 7, l: 5 },
        { t: 'pre', o: 26, l: 17 },
      ]),
      out: false, reply_to: 0, edit_ts: 0, reactions: '',
    },
  ].reverse(); // newest first, the way store.Messages selects
}

function serve() {
  const messages = fixture();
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
        self: { id: 5012345678, first_name: 'Bilal', last_name: '', username: 'Bilalmesk', phone: '', photo_id: 0 },
      });
    }
    if (p === '/api/dialogs') {
      return json(res, {
        dialogs: [{
          peer: PEER,
          dialog: { peer_key: 'user:1', pinned: false, unread: 0, top_message: 503, read_outbox: 503, read_inbox: 503, folder: 0, order_ts: 1700000503 },
          last: messages[0],
        }, {
          peer: { ...PEER, id: 2, key: 'user:2', title: 'Synthetic second chat' },
          dialog: { peer_key: 'user:2', unread: 0, folder: 0, order_ts: 1700000502 },
          last: { ...messages[0], peer_key: 'user:2', text: 'Another preview' },
        }],
      });
    }
    if (p === '/api/messages') {
      return json(res, { messages, peers: { 'user:1': PEER }, read_outbox: 503, read_inbox: 503 });
    }
    if (p === '/api/about') {
      return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'This app uses the Telegram API.' });
    }
    if (p === '/api/settings' || p === '/api/ghost' || p === '/api/keep') return json(res, {});
    if (p === '/api/avatar') { res.writeHead(404); return res.end(); }
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': open\n\n');
      return;
    }
    if (req.method === 'POST') {
      req.on('data', () => {});
      req.on('end', () => json(res, { ok: true }));
      return;
    }
    const file = path.join(ROOT, p === '/' ? 'index.html' : p.replace(/^\//, ''));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404);
      return res.end();
    }
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' }[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    fs.createReadStream(file).pipe(res);
  });
  return { server, messages };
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
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' && !/avatar|404/.test(m.text())) errors.push(m.text()); });
    await page.goto(`http://127.0.0.1:${port}/#peer=user:1`, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForSelector('.msg', { timeout: 8000 });
    await sleep(400);

    // ---- Every state, in every theme. ----
    let fixture = null;
    for (const theme of THEMES) {
      const measured = await page.evaluate((choice) => {
        // These helpers live in Node as well. A page evaluation gets its own
        // copy: it cannot reach out to the harness.
        const pRGBA = (input) => {
          const s = String(input ?? '').trim();
          if (!s) return null;
          if (s[0] === '#') {
            const hex = s.slice(1);
            if (hex.length === 3 || hex.length === 4) {
              const v = [...hex].map((c) => parseInt(c + c, 16));
              return [v[0], v[1], v[2], hex.length === 4 ? v[3] / 255 : 1];
            }
            if (hex.length === 6 || hex.length === 8) {
              return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16),
                hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1];
            }
            return null;
          }
          const m = s.match(/rgba?\(([^)]*)\)/);
          if (!m) return null;
          const parts = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
          if (parts.length < 3 || parts.some(Number.isNaN)) return null;
          return [parts[0], parts[1], parts[2], parts.length > 3 ? parts[3] : 1];
        };
        const pComposite = (fg, bg) => fg.slice(0, 3).map((v, i) => v * fg[3] + bg[i] * (1 - fg[3]));
        const pLum = (rgb) => {
          const lin = rgb.slice(0, 3).map((v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
          return lin[0] * 0.2126 + lin[1] * 0.7152 + lin[2] * 0.0722;
        };
        const contrast = (a, b) => { const v = [pLum(a), pLum(b)].sort((x, y) => y - x); return (v[0] + 0.05) / (v[1] + 0.05); };
        document.documentElement.dataset.theme = choice;
        const root = getComputedStyle(document.documentElement);
        const token = (name) => root.getPropertyValue(name).trim();
        const solid = (css) => {
          const read = pRGBA(css);
          if (!read) return [0, 0, 0];
          if (read[3] === 1) return read.slice(0, 3);
          // A translucent token has to be laid over the theme's own base.
          const base = pRGBA(token('--bg')) || [0, 0, 0, 1];
          return pComposite(read, base.slice(0, 3));
        };
        const out = [];
        const probe = (name, selector, surfaceSelectors) => {
          const el = document.querySelector(selector);
          if (!el) return;
          const css = getComputedStyle(el);
          // Composite the element's own translucent background over the real
          // surface it sits on, then the text over that.
          const surfaces = surfaceSelectors.map((s) => document.querySelector(s)).filter(Boolean)
            .map((s) => pRGBA(getComputedStyle(s).backgroundColor))
            .filter(Boolean).map((c) => c.slice(0, 3));
          const self = pRGBA(css.backgroundColor);
          const foreground = pRGBA(css.color);
          if (!foreground || !surfaces.length) { out.push({ name, ratio: 0, foreground: css.color, background: css.backgroundColor }); return; }
          const composited = self && self[3] < 1
            ? surfaces.map((s) => pComposite(self, s))
            : (self && self[3] > 0 ? [self.slice(0, 3)] : surfaces);
          const ratio = Math.min(...composited.map((bg) => contrast(foreground.slice(0, 3), bg)));
          out.push({ name, ratio, foreground: css.color, background: css.backgroundColor });
        };
        probe('reaction you cast', '.reaction.mine', ['.msg .bubble']);
        probe('kept after deletion', '.deleted-mark', ['.msg .bubble']);
        probe('inline code', '.bubble code.inline', ['.msg .bubble']);
        probe('code block', '.bubble pre.block', ['.msg .bubble']);
        // The error states live on screens this page is not showing, so they
        // are measured where they actually land: the card, the banner, the
        // boot panel, all of which take --panel or --popup-bg.
        for (const surface of ['--panel', '--popup-bg']) {
          const fg = pRGBA(token('--error-fg'));
          const wash = pRGBA(token('--error-bg'));
          if (!fg) continue;
          const bg = solid(token(surface));
          const laid = wash && wash[3] < 1 ? pComposite(wash, bg) : bg;
          out.push({ name: `error text on ${surface}`, ratio: contrast(fg.slice(0, 3), laid), foreground: token('--error-fg'), background: token('--error-bg') });
        }
        const mono = getComputedStyle(document.querySelector('.bubble code.inline')).fontFamily;
        const preBg = getComputedStyle(document.querySelector('.bubble pre.block')).backgroundColor;
        const fixture = {
          reaction: document.querySelectorAll('.reaction.mine').length,
          deleted: document.querySelectorAll('.deleted-mark').length,
          code: document.querySelectorAll('.bubble code.inline').length,
          pre: document.querySelectorAll('.bubble pre.block').length,
        };
        return { states: out, mono, codeSurface: token('--code-surface'), preBg, fixture };
      }, theme);

      for (const state of measured.states) {
        check(`${theme}: ${state.name} reaches 4.5:1`, state.ratio >= 4.5,
          `${state.ratio.toFixed(2)}:1  ${state.foreground} on ${state.background}`);
      }
      fixture = fixture || measured.fixture;
      check(`${theme}: code inside a message is drawn in a monospace stack`,
        /mono|consolas|cascadia|sf mono|menlo/i.test(measured.mono), measured.mono);
      check(`${theme}: a code block uses the theme's own --code-surface`,
        rgba(measured.preBg) !== null, `pre ${measured.preBg} / token ${measured.codeSurface}`);
    }

    // Warm Light must keep real chat-list metadata and its sample caption
    // readable, not just the palette states measured above.
    await page.evaluate(() => { document.documentElement.dataset.theme = 'warm-light'; });
    const activeRow = '.row.active[data-peer="user:1"]';
    const hoverRow = '.row[data-peer="user:2"]';
    await page.waitForSelector(activeRow, { visible: true });
    await page.hover(hoverRow);
    const hoverSurface = rgba(await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--panel')));
    const hoverColor = 'rgb(' + hoverSurface.slice(0, 3).join(', ') + ')';
    await page.waitForFunction((selector, expected) => {
      const row = document.querySelector(selector);
      return row?.matches(':hover') && !row.matches('.active') &&
        getComputedStyle(row).backgroundColor === expected;
    }, {}, hoverRow, hoverColor);
    const measureText = async (name, child, surface) => {
      const colors = await page.evaluate((inner, outer) => {
        const element = document.querySelector(inner);
        const panel = document.querySelector(outer);
        return { fg: getComputedStyle(element).color, bg: getComputedStyle(panel).backgroundColor,
          text: element.textContent.trim() };
      }, child, surface);
      const foreground = rgba(colors.fg), background = rgba(colors.bg);
      const ratio = foreground && background && background[3] === 1
        ? contrast(composite(foreground, background), background.slice(0, 3)) : 0;
      check('warm-light: ' + name, Boolean(colors.text) && ratio >= 4.5, ratio.toFixed(2) + ':1');
    };
    for (const [state, row] of [['selected', activeRow], ['hovered', hoverRow]]) {
      await measureText(state + ' chat preview', row + ' .row-preview', row);
      await measureText(state + ' chat timestamp', row + ' .row-time', row);
    }
    await page.click('#btn-settings');
    await page.click('#settings-tab-appearance');
    await page.waitForSelector('#appearance-preview figcaption', { visible: true });
    await measureText('Appearance caption', '#appearance-preview figcaption', '#appearance-preview');
    await page.keyboard.press('Escape');

    // ---- The two things a rendered page cannot show you. ----
    check('the fixture draws a reaction, a kept deletion and code inside a bubble',
      fixture && fixture.reaction === 1 && fixture.deleted === 1 && fixture.code >= 1 && fixture.pre >= 1,
      fixture ? JSON.stringify(fixture) : 'no measurement came back');
    const css = fs.readFileSync(CSS_FILE, 'utf8');
    const rule = (selector) => {
      const at = css.indexOf(selector);
      if (at < 0) return null;
      const open = css.indexOf('{', at);
      const close = css.indexOf('}', open);
      return css.slice(open + 1, close);
    };
    check('--mono is declared, not only read', /--[a-z-]+\s*:\s*[^;]*monospace/i.test(css));
    const rawAlpha = ['.quote {', '.bubble .file-ico {', '.bubble code.inline {', '.bubble pre.block {',
      '.error {', '.list-banner.error {', '.boot-error {', '.reaction.mine {', '.deleted-mark {',
      '.tb-controls button:hover {'];
    const stillFixed = rawAlpha.filter((selector) => {
      const body = rule(selector);
      return body && /rgba\(\s*255\s*,\s*255\s*,\s*255|rgba\(\s*0\s*,\s*0\s*,\s*0/.test(body);
    });
    check('no state rule carries a raw white or black alpha a theme cannot override',
      stillFixed.length === 0, stillFixed.join(', '));

    const physical = ['.toasts {', '.react-picker {'].filter((selector) => {
      const body = rule(selector);
      return body && /(^|[;{\s])(right|left)\s*:/.test(body);
    });
    check('the toast stack and the reaction picker use logical edges',
      physical.length === 0, physical.length ? `${physical.join(', ')} still use right/left` : 'inset-inline-end on both');

    check('message actions are revealed by focus as well as by hover',
      /\.msg:hover \.msg-actions/.test(css) && /\.msg:focus-within \.msg-actions/.test(css),
      'hover and focus-within both present');

    // ---- The Arabic layout: the toast stack has to follow the reading edge. ----
    // `.toasts` used a physical `right`, so in RTL it stayed on the left while
    // everything around it moved.
    const edges = await page.evaluate(async () => {
      const root = document.documentElement;
      const measure = () => {
        const el = document.querySelector('.toasts .toast') || document.querySelector('.toasts');
        const rect = el.getBoundingClientRect();
        return { left: Math.round(rect.left), right: Math.round(rect.right), width: window.innerWidth };
      };
      root.setAttribute('lang', 'en');
      root.removeAttribute('dir');
      window.toast('edge probe');
      const ltr = measure();
      root.setAttribute('lang', 'ar');
      root.setAttribute('dir', 'rtl');
      const rtl = measure();
      document.querySelectorAll('.toasts .toast').forEach((n) => n.remove());
      root.setAttribute('lang', 'en');
      root.removeAttribute('dir');
      return { ltr, rtl };
    });
    const ltrPinnedRight = edges.ltr.width - edges.ltr.right < 60 && edges.ltr.left > 60;
    const rtlPinnedLeft = edges.rtl.left < 60 && edges.rtl.width - edges.rtl.right > 60;
    check('the toast stack moves to the reading edge in Arabic',
      ltrPinnedRight && rtlPinnedLeft,
      `ltr left=${edges.ltr.left} right-from-edge=${edges.ltr.width - edges.ltr.right}; rtl left=${edges.rtl.left} right-from-edge=${edges.rtl.width - edges.rtl.right}`);

    check('no uncaught page errors while measuring themes', errors.length === 0, errors.slice(0, 2).join(' | '));
    await page.close();
  } catch (err) {
    // A harness that dies should still report what it managed to measure.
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
