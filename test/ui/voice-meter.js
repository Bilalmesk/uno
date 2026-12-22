const puppeteer = require('puppeteer-core');

// The recording meter has to follow the microphone, not a timer. The harness
// cannot open a microphone, so it tests the two things that decide whether the
// meter is honest: the number the page computes from samples, and that the
// drawing follows that number. A meter that moves when nothing is captured is
// worse than no meter at all, so silence is a case of its own.
const URL = process.argv[2] || 'http://127.0.0.1:8909/#peer=user:1';
const results = [];
function check(name, ok, detail) { results.push({ name, ok, detail: detail || '' }); }

const sine = (amplitude) => `Array.from({length: 1024}, (_, i) => ${amplitude} * Math.sin(i / 8))`;

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'],
    defaultViewport: { width: 1280, height: 900 },
  });
  const page = await browser.newPage();
  await page.goto(URL, { waitUntil: 'networkidle2' });
  await page.waitForSelector('.msg');

  // 1. The number. A louder signal must read higher, and silence must read flat.
  const levels = await page.evaluate((mk) => {
    const f = window.__unoVoice && window.__unoVoice.levelFromSamples;
    if (!f) return null;
    const samples = (a) => Array.from({ length: 1024 }, (_, i) => a * Math.sin(i / 8));
    return {
      silence: f(samples(0)),
      floor: f(samples(0.002)),
      quiet: f(samples(0.05)),
      normal: f(samples(0.15)),
      loud: f(samples(0.5)),
      empty: f([]),
    };
  }, sine);
  check('the page exposes the level mapping', !!levels);
  if (levels) {
    check('silence reads flat', levels.silence === 0, `silence=${levels.silence}`);
    check('an empty buffer reads flat', levels.empty === 0, `empty=${levels.empty}`);
    check('a signal under the floor reads flat', levels.floor === 0, `floor=${levels.floor}`);
    check('a louder signal reads higher', levels.loud > levels.normal && levels.normal > levels.quiet,
      `quiet=${levels.quiet.toFixed(3)} normal=${levels.normal.toFixed(3)} loud=${levels.loud.toFixed(3)}`);
    check('the level stays inside 0..1', levels.loud <= 1 && levels.quiet >= 0,
      `loud=${levels.loud.toFixed(3)} quiet=${levels.quiet.toFixed(3)}`);
  }

  // 2. The drawing follows that number rather than being decorative.
  const drawn = await page.evaluate(() => {
    const loud = Array.from({ length: 28 }, () => 0.9);
    const quiet = Array.from({ length: 28 }, () => 0.1);
    const flat = Array.from({ length: 28 }, () => 0);
    const heights = () => Array.from(document.querySelectorAll('#voice-meter i')).map((e) => parseFloat(e.style.height));
    const meter = document.querySelector('#voice-meter');
    if (!meter) return null;
    window.__unoVoice.paint(loud);
    const loudMax = Math.max(...heights());
    window.__unoVoice.paint(quiet);
    const quietMax = Math.max(...heights());
    window.__unoVoice.paint(flat);
    const flatHeights = heights();
    window.__unoVoice.paint([]);
    const emptyHeights = heights();
    return {
      bars: flatHeights.length,
      loudMax, quietMax,
      flatMax: Math.max(...flatHeights),
      // An empty history must not leave the last loud shape on screen: every bar
      // goes back to the floor, which is what the row shows before a level arrives.
      emptyMax: emptyHeights.length ? Math.max(...emptyHeights) : 0,
      hiddenWithBar: document.querySelector('#voice-bar').hidden,
    };
  });
  check('the meter exists inside the recording bar', !!drawn && drawn.bars > 0, drawn && `${drawn.bars} bars`);
  if (drawn) {
    check('a loud history draws taller bars than a quiet one', drawn.loudMax > drawn.quietMax,
      `loud=${drawn.loudMax}% quiet=${drawn.quietMax}%`);
    check('a flat history draws the floor and no more', drawn.flatMax <= 6, `flat=${drawn.flatMax}%`);
    check('an empty history leaves no level behind', drawn.emptyMax <= 6, `empty=${drawn.emptyMax}%`);
    check('the meter is not drawn while nothing is recording', drawn.hiddenWithBar === true);
  }

  // 2b. A flat meter must be diagnosable: "muted microphone" and "the meter is
  // broken" look identical as a drawn floor, and only one is the person's to fix.
  const unreadable = await page.evaluate(() => {
    window.__unoVoice.unavailable();
    const meter = document.querySelector('#voice-meter');
    const said = { text: meter.textContent.trim(), bars: meter.querySelectorAll('i').length, cls: meter.classList.contains('unavailable') };
    window.__unoVoice.paint(Array.from({ length: 28 }, () => 0.2));
    return { said, after: { bars: meter.querySelectorAll('i').length, text: meter.textContent.trim(), cls: meter.classList.contains('unavailable') } };
  });
  check('a level that cannot be read says so in words',
    unreadable.said.bars === 0 && unreadable.said.text.length > 0 && unreadable.said.cls,
    `${unreadable.said.bars} bars, "${unreadable.said.text}"`);
  check('a level that arrives clears the message',
    unreadable.after.bars > 0 && unreadable.after.text === '' && !unreadable.after.cls,
    `${unreadable.after.bars} bars, "${unreadable.after.text}"`);

  // 2c. The peaks kept for a sent note are what its bubble draws, so what he saw
  // while talking is what the bubble shows afterwards. A message with no stored
  // peaks keeps the derived shape rather than an empty one.
  const stored = await page.evaluate(() => {
    const now = Math.floor(Date.now() / 1000);
    const base = { peer_key: 'user:1', media_kind: 'voice', reply_to: 0, edit_ts: 0, sender_key: 'user:1', out: false, text: '', entities: '', reactions: '', ttl: 0 };
    window.__unoVoice.save('user:1', 9100, Array.from({ length: 28 }, () => 1));
    window.__unoVoice.save('user:1', 9101, Array.from({ length: 28 }, (_, i) => (i % 2 ? 0.2 : 0.9)));
    for (const [id, duration] of [[9100, 3], [9101, 3], [9102, 3]]) {
      window.__unoEvent('message', { peer_key: 'user:1', message: { ...base, msg_id: id, ts: now + id, media_json: JSON.stringify({ duration }) } });
    }
    const heights = (id) => Array.from(document.querySelectorAll(`.msg[data-id="${id}"] .wave i`)).map((e) => parseFloat(e.style.height));
    return { loud: heights(9100), mixed: heights(9101), derived: heights(9102) };
  });
  check('a sent note draws the peaks that were recorded',
    stored.loud.length === 28 && stored.loud.every((h) => h === 100), `${stored.loud.length} bars, max ${Math.max(...stored.loud)}%`);
  check('the shape follows the peaks rather than being flat',
    Math.max(...stored.mixed) > 80 && Math.min(...stored.mixed) < 30, `min ${Math.min(...stored.mixed)}% max ${Math.max(...stored.mixed)}%`);
  check('a note with no stored peaks keeps its derived shape',
    stored.derived.length > 0 && !stored.derived.every((h) => h === 100), `${stored.derived.length} bars`);

  // 3. Theme and direction: the bars take the theme's accent, and in Arabic they
  // run from the right, which is the inline start in that direction.
  const themed = await page.evaluate(() => {
    const root = document.documentElement;
    const meter = document.querySelector('#voice-meter');
    window.__unoVoice.paint(Array.from({ length: 28 }, () => 0.5));
    const before = getComputedStyle(document.querySelector('#voice-meter i')).backgroundColor;
    root.style.setProperty('--accent', 'rgb(1, 2, 3)');
    const after = getComputedStyle(document.querySelector('#voice-meter i')).backgroundColor;
    root.style.removeProperty('--accent');
    // The bar is hidden outside a recording, and a hidden element has no
    // geometry - so it is shown for the measurement and hidden again after.
    const bar = document.querySelector('#voice-bar');
    const wasHidden = bar.hidden;
    bar.hidden = false;
    const edges = () => {
      const bars = Array.from(document.querySelectorAll('#voice-meter i'));
      const first = bars[0].getBoundingClientRect();
      const last = bars[bars.length - 1].getBoundingClientRect();
      return { firstLeft: first.left, lastLeft: last.left };
    };
    root.setAttribute('dir', 'ltr');
    const ltr = edges();
    root.setAttribute('dir', 'rtl');
    const rtl = edges();
    root.removeAttribute('dir');
    bar.hidden = wasHidden;
    return { before, after, ltr, rtl };
  });
  check('the bars follow the theme accent', themed.before !== themed.after && themed.after === 'rgb(1, 2, 3)',
    `${themed.before} -> ${themed.after}`);
  check('in English the bars run left to right', themed.ltr.firstLeft < themed.ltr.lastLeft,
    `first=${Math.round(themed.ltr.firstLeft)} last=${Math.round(themed.ltr.lastLeft)}`);
  check('in Arabic the bars run right to left', themed.rtl.firstLeft > themed.rtl.lastLeft,
    `first=${Math.round(themed.rtl.firstLeft)} last=${Math.round(themed.rtl.lastLeft)}`);

  await browser.close();
  let failed = 0;
  for (const r of results) {
    if (!r.ok) failed++;
    console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ` [${r.detail}]` : ''}`);
  }
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
