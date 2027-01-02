// What building a copy payload costs, and whether it costs a frame.
//
// Two numbers, both about the app's own work: the time it spends building the
// payload for one message (plain and html), and the page's frames while twenty
// of those payloads are built back to back. The message that matters is the
// expensive one - a 3,299-character text carrying 40 entities - because the html
// half walks the entities, and that walk is the part that can go quadratic.
//
// **This measures the payload build, not the clipboard write.** Nothing here
// says what `navigator.clipboard.write` costs, whether a real Chrome or WebView2
// accepts the write, or how long the paste takes to appear. The number below is
// the app's half of the copy, and it is not "copy takes 44 microseconds".
//
// **It sizes by message length, not by selection count.** A multi-row copy is
// the browser's own DOM copy with no app handler, so nothing here covers a
// fifty-row selection and the number must not be read as if it did.
//
// The ceilings are wide on purpose. This runs on whatever machine the suite runs
// on, and a tight budget on a shared runner fails for reasons that have nothing
// to do with the app - the same trap as a step named for a multiple that fails
// at a different one. What they are for: an entity walk that goes quadratic, a
// payload rebuilt per span, or a build that blocks a frame. 5 ms against a
// measured 0.044 ms is a hundredfold of room and still catches those by orders
// of magnitude; 50 ms of frame gap against a 16.7 ms frame is a stall check, not
// a frame-rate check.
const puppeteer = require('puppeteer-core');

const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const LARGE_BUILD_CEILING_MS = 5;
const FRAME_GAP_CEILING_MS = 50;

(async () => {
  const url = process.argv[2] || 'http://127.0.0.1:8961/#peer=user:1';
  const reps = Number(process.argv[3] || 5);
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--force-prefers-reduced-motion'],
    defaultViewport: { width: 1200, height: 800 },
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));

  const runs = [];
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForSelector('#chatlist .row[data-peer="user:1"]', { visible: true, timeout: 8000 });
    await page.click('#chatlist .row[data-peer="user:1"]');
    await page.waitForSelector('#messages .msg', { visible: true, timeout: 8000 });
    await sleep(600);

    // The message under test: the words the fixture already sends, repeated to
    // the length a long message actually reaches, with the four entity kinds the
    // html half has to walk.
    const fixture = await page.evaluate(() => {
      const words = 'the release is tagged and the installer is on the page ';
      const longText = words.repeat(60).trim();
      const ents = [];
      for (let i = 0; i < 40; i++) {
        const o = i * 20;
        ents.push(i % 4 === 0 ? { t: 'bold', o, l: 8 } : i % 4 === 1 ? { t: 'italic', o, l: 6 }
          : i % 4 === 2 ? { t: 'texturl', o, l: 10, u: 'https://example.com/' + i }
          : { t: 'strike', o, l: 5 });
      }
      const base = state.messages[state.messages.length - 1];
      appendMessage({ ...base, msg_id: 9701, ts: Math.floor(Date.now() / 1000), text: 'a short line of text',
        entities: '', media_kind: '', media_json: '', edit_ts: 0, out: false, noforwards: 'allowed', reply_to: 0, reactions: '' }, false);
      appendMessage({ ...base, msg_id: 9702, ts: Math.floor(Date.now() / 1000), text: longText,
        entities: JSON.stringify(ents), media_kind: '', media_json: '', edit_ts: 0, out: false, noforwards: 'allowed', reply_to: 9701, reactions: '' }, false);
      return { messages: state.messages.length, large: longText.length, entities: ents.length,
        hasBuilder: typeof copyPayload === 'function' };
    });
    check('the page builds a copy payload at all', fixture.hasBuilder,
      `copyPayload is ${fixture.hasBuilder ? 'a function' : 'missing'} on ${fixture.messages} messages`);

    for (let r = 0; r < reps; r++) {
      const m = await page.evaluate(() => {
        const res = {};
        const large = state.messages.find((x) => x.msg_id === 9702);
        const time = (fn, n) => { const t0 = performance.now(); for (let i = 0; i < n; i++) fn(); return (performance.now() - t0) / n; };
        res.largePlainMs = time(() => copyPlainText(large), 50);
        res.largeHtmlMs = time(() => copyHTMLText(large), 50);
        res.largeBuildMs = time(() => copyPayload(large), 50);
        const payload = copyPayload(large);
        res.plainLen = payload.plain.length;
        res.htmlLen = payload.html.length;
        res.html = payload.html.slice(0, 200);
        res.plain = payload.plain.slice(0, 4000);
        return res;
      });
      // Frames while twenty payloads are built back to back: the cost a reader
      // would feel, which a per-call number on its own does not show.
      const gaps = await page.evaluate(() => new Promise((resolve) => {
        const large = state.messages.find((x) => x.msg_id === 9702);
        const out = [];
        let last = performance.now();
        let n = 0;
        const work = () => { for (let i = 0; i < 20; i++) copyPayload(large); };
        const tick = () => {
          const now = performance.now();
          out.push(now - last);
          last = now;
          if (++n < 30) requestAnimationFrame(tick);
          else resolve(out);
        };
        requestAnimationFrame(() => { work(); tick(); });
      }));
      const sorted = gaps.slice().sort((a, b) => a - b);
      m.frameP95 = sorted[Math.floor(0.95 * sorted.length)];
      m.frameMax = sorted[sorted.length - 1];
      runs.push(m);
      await sleep(120);
    }

    const median = (key) => {
      const v = runs.map((x) => x[key]).sort((a, b) => a - b);
      return v[Math.floor(v.length / 2)];
    };
    const buildMs = median('largeBuildMs');
    const plainMs = median('largePlainMs');
    const htmlMs = median('largeHtmlMs');
    const p95 = median('frameP95');
    const worst = Math.max(...runs.map((x) => x.frameMax));
    const perCharNs = (buildMs * 1e6) / fixture.large;

    console.log(`cost: ${fixture.messages} messages in the fixture, ${fixture.large} characters with ${fixture.entities} entities`);
    console.log(`cost: build median ${(buildMs * 1000).toFixed(1)} us (${perCharNs.toFixed(1)} ns/char), plain ${(plainMs * 1000).toFixed(1)} us, html ${(htmlMs * 1000).toFixed(1)} us, ${reps} reps of 50 builds`);
    console.log(`cost: frames while 20 builds run back to back: p95 ${p95.toFixed(1)} ms, worst ${worst.toFixed(1)} ms`);

    const last = runs[runs.length - 1];
    check("the plain payload is the message text, with each link's address after its label",
      last.plainLen > fixture.large && /https:\/\/example\.com\/2/.test(last.plain),
      `plain ${last.plainLen} characters against a ${fixture.large}-character message`);
    check('the html payload carries the entities the plain one cannot',
      last.htmlLen > last.plainLen && /<b>/.test(last.html) && /<a href="https:\/\/example\.com\/2"/.test(last.html),
      `html ${last.htmlLen} characters against plain ${last.plainLen}, ${fixture.entities} entities: ${JSON.stringify(last.html.slice(0, 90))}`);
    check('building the large payload stays under the ceiling',
      buildMs < LARGE_BUILD_CEILING_MS,
      `${(buildMs * 1000).toFixed(1)} us against a ceiling of ${LARGE_BUILD_CEILING_MS} ms`);
    check('twenty builds back to back do not stall a frame',
      p95 < FRAME_GAP_CEILING_MS,
      `p95 ${p95.toFixed(1)} ms, worst ${worst.toFixed(1)} ms, ceiling ${FRAME_GAP_CEILING_MS} ms`);
    check('no uncaught page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  } catch (err) {
    check('the harness itself completed', false, String((err && err.message) || err).slice(0, 300));
  } finally {
    await browser.close();
  }

  for (const r of results) console.log((r.ok ? 'PASS  ' : 'FAIL  ') + r.name + (r.detail ? '  [' + r.detail + ']' : ''));
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  if (failed) process.exitCode = 1;
})();
