// A reply quote is a bar, a name and the text. It used to carry a filled
// background as well, which is what AyuGram's "simple quotes and replies"
// removes; Telegram draws no fill behind a reply at all.
//
// The fixture has a reply from someone else and a reply in one's own message,
// in both languages and two themes, because the fill was drawn from a theme
// variable and a theme could reintroduce it without this noticing.
//
//   node test/ui/plain-quote.js
//
// Self-contained: it serves web/static and its own two-reply fixture, so no
// stub and no fixed port.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PEER = { key: 'user:1', kind: 'user', id: 1, access_hash: 0, title: 'Hamza Amrani', username: 'hamza_a', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: 0 };
const NOW = Math.floor(Date.UTC(2026, 11, 18, 9, 14) / 1000);
const MESSAGES = [
  { peer_key: 'user:1', msg_id: 501, sender_key: 'user:1', ts: NOW, media_kind: '', media_json: '', text: 'the build is up, hashes on the release page', out: false, reply_to: 0, edit_ts: 0, reactions: '' },
  { peer_key: 'user:1', msg_id: 502, sender_key: 'user:1', ts: NOW + 60, media_kind: '', media_json: '', text: 'sending the build now', out: true, reply_to: 501, edit_ts: 0, reactions: '' },
  { peer_key: 'user:1', msg_id: 503, sender_key: 'user:1', ts: NOW + 120, media_kind: '', media_json: '', text: 'which one should I test first?', out: false, reply_to: 502, edit_ts: 0, reactions: '' },
];

function serve() {
  const json = (res, obj) => {
    const body = Buffer.from(JSON.stringify(obj));
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
    res.end(body);
  };
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;
    if (p === '/api/state') {
      return json(res, { state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop', self: { id: 5012345678, first_name: 'Bilal', last_name: '', username: 'Bilalmesk', phone: '', photo_id: 0 } });
    }
    if (p === '/api/dialogs') {
      return json(res, { dialogs: [{ peer: PEER, dialog: { peer_key: 'user:1', pinned: false, unread: 0, top_message: 503, read_outbox: 0, read_inbox: 0, folder: 0, order_ts: MESSAGES[2].ts }, last: MESSAGES[2] }] });
    }
    if (p === '/api/messages') {
      return json(res, { messages: MESSAGES, peers: { 'user:1': PEER }, read_outbox: 0, read_inbox: 0 });
    }
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'This app uses the Telegram API.' });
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
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' }[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    fs.createReadStream(file).pipe(res);
  });
}

(async () => {
  const results = [];
  const check = (name, ok, detail) => results.push({ name, ok, detail: detail || '' });
  const server = serve();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/#peer=user:1`;
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--window-size=1200,900'],
    defaultViewport: { width: 1200, height: 900 },
  });
  try {
    for (const [lang, theme] of [['en', 'telegram-dark'], ['en', 'telegram-light'], ['ar', 'telegram-dark']]) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      page.setDefaultTimeout(20000);
      const errors = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      await page.evaluateOnNewDocument((l, t) => {
        localStorage.setItem('uno-lang', l);
        // Chosen, not defaulted, so the one-time move of the old default stays out of it.
        localStorage.setItem('uno-theme', t);
        localStorage.setItem('uno-theme-followed-default', '1');
      }, lang, theme);
      await page.goto(base, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.quote', { timeout: 20000 });
      await sleep(300);
      const applied = await page.evaluate(() => document.documentElement.dataset.theme);
      check(`the theme really applied (${lang}/${theme})`, applied === theme, `applied=${applied}`);

      const measured = await page.evaluate(() => {
        const rows = Array.from(document.querySelectorAll('.quote'));
        const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
        const lum = (rgb) => 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
        const parse = (value) => (value.match(/[\d.]+/g) || []).map(Number);
        // The bubble behind the quote, composited over the page so a translucent
        // bubble still gives a real colour to measure against.
        const bubbleColour = (el) => {
          let node = el.parentElement;
          while (node && !node.classList.contains('bubble')) node = node.parentElement;
          if (!node) return [0, 0, 0];
          const parts = [];
          for (let n = node; n; n = n.parentElement) {
            const c = parse(getComputedStyle(n).backgroundColor);
            if (c.length >= 3 && (c[3] === undefined || c[3] > 0)) { parts.push([c[0], c[1], c[2], c[3] === undefined ? 1 : c[3]]); if (c[3] === undefined || c[3] === 1) break; }
          }
          let out = parts.length ? parts[parts.length - 1].slice(0, 3) : [0, 0, 0];
          for (let i = parts.length - 2; i >= 0; i--) {
            const [r, g, b, a] = parts[i];
            out = [r * a + out[0] * (1 - a), g * a + out[1] * (1 - a), b * a + out[2] * (1 - a)];
          }
          return out;
        };
        return rows.map((q) => {
          const cs = getComputedStyle(q);
          const name = q.querySelector('.quote-name');
          const ncs = name ? getComputedStyle(name) : null;
          const bubble = bubbleColour(q);
          // A translucent bar or name would read as its own colour without this,
          // and a colour that is not there at all would score well on paper.
          const over = (value) => {
            const c = parse(value);
            const a = c[3] === undefined ? 1 : c[3];
            return [c[0] * a + bubble[0] * (1 - a), c[1] * a + bubble[1] * (1 - a), c[2] * a + bubble[2] * (1 - a)];
          };
          const bar = over(cs.borderInlineStartColor);
          const nameColour = over(ncs ? ncs.color : 'rgb(0, 0, 0)');
          const one = lum(bar), two = lum(bubble);
          const nameContrast = (() => {
            const l1 = lum(nameColour), l2 = lum(bubble);
            return Math.round(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)) * 10) / 10;
          })();
          return {
            background: cs.backgroundColor,
            barWidth: cs.borderInlineStartWidth,
            barStyle: cs.borderInlineStartStyle,
            barColour: cs.borderInlineStartColor,
            nameColour: ncs ? ncs.color : '',
            out: !!q.closest('.msg.out'),
            bubble: `rgb(${bubble.map((n) => Math.round(n)).join(', ')})`,
            contrast: Math.round(((Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05)) * 10) / 10,
            nameContrast,
          };
        });
      });
      check(`the fixture draws a quote in someone else's message and one of mine (${lang})`,
        measured.length >= 2 && measured.some((q) => q.out) && measured.some((q) => !q.out),
        JSON.stringify(measured.map((q) => ({ out: q.out, bg: q.background }))));

      const painted = measured.filter((q) => q.background !== 'rgba(0, 0, 0, 0)' && q.background !== 'transparent');
      check(`no quote carries a background fill (${lang}/${theme})`, painted.length === 0,
        painted.map((q) => q.background).join(', '));

      check(`every quote keeps its bar and its coloured name (${lang}/${theme})`,
        measured.every((q) => parseFloat(q.barWidth) >= 2 && q.barStyle === 'solid' && !!q.barColour && !!q.nameColour),
        JSON.stringify(measured.map((q) => ({ bar: q.barWidth, colour: q.barColour, name: q.nameColour }))));

      // The bar is the only thing marking where the quote starts now, so it has
      // to be the name's colour and it has to read against its own bubble.
      check(`the bar is the same colour as the name (${lang}/${theme})`,
        measured.every((q) => q.barColour === q.nameColour),
        measured.map((q) => `${q.barColour} vs ${q.nameColour}`).join(' | '));
      check(`the bar reads against the bubble it sits in (${lang}/${theme})`,
        measured.every((q) => q.contrast >= 3),
        measured.map((q) => `${q.barColour} on ${q.bubble} = ${q.contrast}`).join(' | '));

      // A fill that appears on hover is the same background, one state later.
      const box = await page.evaluate(() => {
        const r = document.querySelector('.quote').getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height };
      });
      await page.mouse.move(box.x + box.w / 2, box.y + box.h / 2);
      await sleep(200);
      const hovered = await page.evaluate(() => {
        const q = document.querySelector('.quote');
        const cs = getComputedStyle(q);
        return { background: cs.backgroundColor, alpha: (cs.backgroundColor.match(/[\d.]+/g) || []).length };
      });
      const hoverAlpha = Number((hovered.background.match(/[\d.]+/g) || [])[3] || 1);
      // A floor as well as a ceiling: a tint nobody can see is not a hover state,
      // and a block of colour is not a quote.
      check(`hovering tints the quote, faintly but visibly (${lang}/${theme})`,
        hoverAlpha >= 0.03 && hoverAlpha <= 0.08, `${hovered.background}`);

      // The quote is still the way back to the message it quotes.
      const jumps = await page.evaluate(() => !!document.querySelector('.quote[data-quote]'));
      // The name in a quote is the page's own word for a person, so it is a
      // translated word like any other: "You" is what an Arabic reader was
      // shown here, in the middle of an Arabic sentence.
      const selfName = await page.evaluate(() => {
        const name = document.querySelector('.msg:not(.out) .quote-name');
        return name ? name.textContent.trim() : '';
      });
      const expectedSelf = lang === 'ar' ? 'أنت' : 'You';
      check(`a quote of my own message names me in the page's language (${lang}/${theme})`,
        selfName === expectedSelf, `"${selfName}" expected "${expectedSelf}"`);
      check(`the quote is still a way back to the original (${lang}/${theme})`, jumps, `data-quote=${jumps}`);
      check(`no page errors (${lang}/${theme})`, errors.length === 0, errors.join(' | '));
      await context.close();
    }

    // The quoted text itself, in every theme rather than the two the rest of
    // this file needs. It is drawn quieter than the message's own text, which
    // is the whole point of it, and quieter had drifted below the 3:1 a reader
    // needs: 3.47 and 2.67 in dark, 2.31 and 2.58 in light, measured while
    // reviewing the background fill. A quote you cannot read is not quieter,
    // it is gone.
    // daylight shares telegram-light's block today, so its numbers match by
    // construction. It is measured anyway: the day it grows a bubble colour of
    // its own, nothing else in this file would notice.
    for (const theme of ['telegram-light', 'daylight', 'telegram-dark', 'uno', 'graphite', 'parchment', 'tideline', 'fern', 'uno-mint', 'cinema']) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      page.setDefaultTimeout(20000);
      await page.evaluateOnNewDocument((t) => {
        localStorage.setItem('uno-lang', 'en');
        // Chosen, not defaulted, so the one-time move of the old default stays out of it.
        localStorage.setItem('uno-theme', t);
        localStorage.setItem('uno-theme-followed-default', '1');
      }, theme);
      await page.goto(base, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.quote-text', { timeout: 20000 });
      await sleep(300);
      const rows = await page.evaluate(() => {
        const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
        const lum = (rgb) => 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
        const parse = (value) => (value.match(/[\d.]+/g) || []).map(Number);
        const ratio = (a, b) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
        // Every colour behind the text, not one of them: a bubble painted with a
        // gradient is measured at each stop, and the worst stop is the one that
        // decides whether the text can be read.
        const bubbleColours = (el) => {
          let node = el.parentElement;
          while (node && !node.classList.contains('bubble')) node = node.parentElement;
          if (!node) return [[0, 0, 0]];
          const behind = (() => {
            const parts = [];
            for (let n = node.parentElement; n; n = n.parentElement) {
              const c = parse(getComputedStyle(n).backgroundColor);
              if (c.length >= 3 && (c[3] === undefined || c[3] > 0)) { parts.push([c[0], c[1], c[2], c[3] === undefined ? 1 : c[3]]); if (c[3] === undefined || c[3] === 1) break; }
            }
            let out = parts.length ? parts[parts.length - 1].slice(0, 3) : [0, 0, 0];
            for (let i = parts.length - 2; i >= 0; i--) {
              const [r, g, b, a] = parts[i];
              out = [r * a + out[0] * (1 - a), g * a + out[1] * (1 - a), b * a + out[2] * (1 - a)];
            }
            return out;
          })();
          const cs = getComputedStyle(node);
          const stops = (cs.backgroundImage.match(/rgba?\([^)]+\)/g) || []).map((value) => {
            const c = parse(value);
            const a = c[3] === undefined ? 1 : c[3];
            return [c[0] * a + behind[0] * (1 - a), c[1] * a + behind[1] * (1 - a), c[2] * a + behind[2] * (1 - a)];
          });
          if (stops.length) return stops;
          const own = parse(cs.backgroundColor);
          const a = own.length >= 4 ? own[3] : 1;
          return [[own[0] * a + behind[0] * (1 - a), own[1] * a + behind[1] * (1 - a), own[2] * a + behind[2] * (1 - a)]];
        };
        const worst = (colour, backgrounds) => {
          const c = parse(colour);
          const a = c[3] === undefined ? 1 : c[3];
          return Math.round(Math.min(...backgrounds.map((b) => ratio(
            [c[0] * a + b[0] * (1 - a), c[1] * a + b[1] * (1 - a), c[2] * a + b[2] * (1 - a)], b))) * 100) / 100;
        };
        return Array.from(document.querySelectorAll('.quote')).map((q) => {
          const text = q.querySelector('.quote-text');
          const backgrounds = bubbleColours(q);
          const body = q.closest('.bubble')?.querySelector('.body');
          return {
            out: !!q.closest('.msg.out'),
            quoteColour: text ? getComputedStyle(text).color : '',
            quoteContrast: text ? worst(getComputedStyle(text).color, backgrounds) : 0,
            bodyContrast: body ? worst(getComputedStyle(body).color, backgrounds) : 0,
            bubble: backgrounds.map((b) => `rgb(${b.map((n) => Math.round(n)).join(', ')})`).join(' / '),
          };
        });
      });
      check(`the fixture draws quoted text in a message of mine and one of someone else's (${theme})`,
        rows.length >= 2 && rows.some((r) => r.out) && rows.some((r) => !r.out),
        JSON.stringify(rows.map((r) => ({ out: r.out, quote: r.quoteColour }))));
      check(`quoted text reaches 3:1 against its bubble (${theme})`,
        rows.every((r) => r.quoteContrast >= 3),
        rows.map((r) => `${r.out ? 'out' : 'in'} ${r.quoteColour} on ${r.bubble} = ${r.quoteContrast}`).join(' | '));
      check(`quoted text stays quieter than the message's own text (${theme})`,
        rows.every((r) => r.quoteContrast < r.bodyContrast),
        rows.map((r) => `${r.out ? 'out' : 'in'} quote ${r.quoteContrast} vs body ${r.bodyContrast}`).join(' | '));
      await context.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ` [${r.detail}]` : ''}`);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exitCode = 1;
})();
