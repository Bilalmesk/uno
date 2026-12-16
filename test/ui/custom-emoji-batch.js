const puppeteer = require('puppeteer-core');

// A row can hold more custom emoji than one request carries, a document can
// fail to come down the first time, and an animated one is video rather than a
// picture. All three used to end the same way: a character where the emoji
// should be, and no second attempt. The batch is 24 ids per request, so thirty
// in one message is the case that stops at 24 and leaves the rest plain.
const TARGET = process.argv[2] || 'http://127.0.0.1:8923/#peer=user:1';
const FLAKY = '5361600000000000201';
const ANIMATED = '5361600000000000202';
const results = [];
function check(name, ok, detail) { results.push({ name, ok, detail: detail || '' }); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--force-prefers-reduced-motion',
      '--autoplay-policy=no-user-gesture-required'],
    defaultViewport: { width: 1200, height: 800 },
  });
  const page = await browser.newPage();
  // Blob URLs are counted from inside the page: a video document that is
  // evicted or dropped on an account switch has to give its bytes back, or the
  // cap bounds nothing and asking again makes a second blob for the same file.
  await page.evaluateOnNewDocument(() => {
    window.__blobs = { created: 0, revoked: 0 };
    const create = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (b) => { window.__blobs.created++; return create(b); };
    URL.revokeObjectURL = (u) => { window.__blobs.revoked++; return revoke(u); };
  });
  const console_errors = [];
  const bad = [];
  page.on('console', (m) => { if (m.type() === 'error') console_errors.push(m.text()); });
  page.on('response', (r) => { if (r.status() >= 400) bad.push(`${r.status()} ${new URL(r.url()).pathname}`); });
  const requests = [];
  page.on('request', (r) => {
    const url = new URL(r.url());
    if (url.pathname === '/api/emoji') requests.push((url.searchParams.get('doc') || '').split(',').filter(Boolean));
  });
  await page.goto(TARGET, { waitUntil: 'networkidle2' });
  await page.waitForSelector('.msg');
  // Long enough for a second and third pass: the batch that stops at 24 needs
  // another render to ask for the rest.
  await sleep(2500);

  const spans = () => page.evaluate(() => {
    const row = document.querySelector('#messages .msg[data-id="440"]');
    if (!row) return null;
    return [...row.querySelectorAll('.cemoji[data-doc]')].map((el) => ({
      doc: el.dataset.doc,
      painted: el.dataset.painted === '1',
      text: el.textContent.trim(),
      img: Boolean(el.querySelector('img')),
      video: Boolean(el.querySelector('video')),
      src: (el.querySelector('img') || el.querySelector('video'))?.getAttribute('src') || '',
      ready: el.querySelector('video')?.readyState ?? null,
    }));
  });

  const drawn = await spans();
  const batch = (drawn || []).filter((s) => /^53616000000000001/.test(s.doc));
  check('the row draws thirty separate spans', Boolean(drawn) && batch.length === 30, JSON.stringify((drawn || []).length));
  check('every one of the thirty is drawn as a picture',
    batch.length === 30 && batch.every((s) => s.img), JSON.stringify(batch.filter((s) => !s.img).map((s) => s.doc)));
  check('none of them is left unpainted', batch.length === 30 && batch.every((s) => s.painted),
    JSON.stringify(batch.filter((s) => !s.painted).map((s) => s.doc)));

  // 24 is the batch size, so thirty cannot arrive in one request: the page has
  // to come back for the rest rather than stopping.
  const asked = requests.flat();
  const askedAll = batch.every((s) => asked.includes(s.doc));
  check('the ids past the batch size are asked for at all', askedAll,
    JSON.stringify(batch.filter((s) => !asked.includes(s.doc)).map((s) => s.doc)));
  check('the page made more than one request to get them all', requests.length > 1, JSON.stringify(requests.map((r) => r.length)));
  check('no request carries more than one batch of ids', requests.every((r) => r.length <= 24),
    JSON.stringify(requests.map((r) => r.length)));

  // A stale file reference: the stub refuses the first ask and answers the
  // second. The page used to remember the refusal, so the character stayed.
  const flaky = (drawn || []).find((s) => s.doc === FLAKY);
  check('a document that failed once is drawn after a retry', Boolean(flaky) && flaky.img === true, JSON.stringify(flaky));
  check('it was asked for more than once', requests.flat().filter((d) => d === FLAKY).length > 1,
    JSON.stringify(requests.flat().filter((d) => d === FLAKY).length));

  // An animated custom emoji is webm. The page's CSP allows media-src 'self'
  // blob: and loopback http, and no data:, so this has to be a blob URL.
  const animated = (drawn || []).find((s) => s.doc === ANIMATED);
  check('an animated emoji becomes a video', Boolean(animated) && animated.video === true, JSON.stringify(animated));
  check('its bytes are a blob, not a data: URL', Boolean(animated) && animated.src.startsWith('blob:'), animated && animated.src.slice(0, 24));
  check('it loads and plays', Boolean(animated) && animated.ready >= 2, animated && String(animated.ready));
  // The CSP allows media-src 'self' blob: and loopback http, so a refused media
  // load shows up here as a policy violation rather than a silent blank box.
  const csp = console_errors.filter((t) => /Content Security Policy|Media load rejected/i.test(t));
  check('the page refused nothing under its media policy', csp.length === 0, JSON.stringify(csp.slice(0, 3)));
  check('the emoji route answered every ask', bad.filter((b) => b.includes('/api/emoji')).length === 0, JSON.stringify(bad.slice(0, 4)));

  const playing = await page.evaluate(async () => {
    const el = document.querySelector('#messages .msg[data-id="440"] video');
    if (!el) return null;
    await new Promise((r) => setTimeout(r, 400));
    return { t: el.currentTime, paused: el.paused, err: el.error ? el.error.code : 0 };
  });
  check('the video is actually running', Boolean(playing) && playing.t > 0 && playing.err === 0, JSON.stringify(playing));

  const blobs = await page.evaluate(() => window.__blobs);
  check('the video document made a blob', blobs.created >= 1, JSON.stringify(blobs));
  check('and it is still held while the document is on screen', blobs.revoked === 0, JSON.stringify(blobs));

  // Switching account throws the resolved set away, which has to release the
  // blob URLs it was holding.
  await page.evaluate(async () => {
    await fetch('/test/state', { method: 'POST', body: JSON.stringify({ state: 'need_phone' }) });
    await fetch('/test/state', { method: 'POST', body: JSON.stringify({ state: 'ready', self_id: 5012345679 }) });
  });
  await sleep(2500);
  const after = await page.evaluate(() => window.__blobs);
  check('a dropped document gives its blob back', after.revoked >= blobs.created, JSON.stringify(after));

  await browser.close();
  let failed = 0;
  for (const r of results) { console.log((r.ok ? 'PASS  ' : 'FAIL  ') + r.name + (r.ok ? '' : '  -> ' + r.detail)); if (!r.ok) failed++; }
  console.log(`${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
