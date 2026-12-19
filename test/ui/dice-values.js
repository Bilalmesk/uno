const puppeteer = require('puppeteer-core');

// A dice message is a number wearing an animation. The core hands over the
// game and the value it landed on, so the bubble draws the game's face with
// the number beside it, an empty archive never reads "Attachment", and a roll
// still running says so instead of inventing a result. Everything here runs
// against the stub's app-dice mode, which serves real dice values.
const URL = process.argv[2] || 'http://127.0.0.1:8943/#peer=user:1';
const SHOT_DIR = process.env.SHOT_DIR || '/downloads';
const results = [];
function check(name, ok, detail) { results.push({ name, ok, detail: detail || '' }); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--force-prefers-reduced-motion'],
    defaultViewport: { width: 1200, height: 800 },
  });
  try {
    for (const lang of ['en', 'ar']) {
      const page = await browser.newPage();
      page.setDefaultTimeout(8000);
      const errors = [];
      page.on('pageerror', (err) => errors.push(err.message));
      await page.evaluateOnNewDocument((l) => localStorage.setItem('uno-lang', l), lang);
      await page.goto(URL, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.bubble .dice-surface');
      await sleep(500);
      const en = lang === 'en';

      // Every dice message renders as a dice card, never as the old
      // "Uno cannot show this kind of message yet" missing-media card.
      const cards = await page.$$eval('.bubble .dice-surface', (els) => els.map((el) => ({
        face: el.querySelector('.dice-face')?.textContent || '',
        value: el.querySelector('.dice-value')?.textContent || '',
        label: el.getAttribute('aria-label') || '',
      })));
      check('nine dice messages render as dice cards', cards.length === 9, JSON.stringify(cards.length));
      check('no dice message falls back to the cannot-show card',
        await page.$$eval('.bubble .missing-media', (els) => els.length) === 0,
        JSON.stringify(await page.$$eval('.bubble .missing-media', (els) => els.map((e) => e.textContent))));

      const byFace = (face) => cards.filter((c) => c.face === face);
      check('the die shows its four', cards.some((c) => c.face === '🎲' && c.value === '4'), JSON.stringify(byFace('🎲')));
      check('the dart shows its three', cards.some((c) => c.face === '🎯' && c.value === '3'), JSON.stringify(cards));
      check('the basketball shows its five', cards.some((c) => c.face === '🏀' && c.value === '5'), JSON.stringify(cards));
      check('the football shows its two', cards.some((c) => c.face === '⚽' && c.value === '2'), JSON.stringify(cards));
      check('the bowling shows its six', cards.some((c) => c.face === '🎳' && c.value === '6'), JSON.stringify(cards));

      // A slot machine's number is opaque to Uno: Telegram packs three 2-bit
      // slot numbers into it and each one indexes a frame of an animated
      // stickerset Uno does not have. So the card shows the slot icon and the
      // number exactly as it arrived, and never a guessed set of symbols.
      check('the slot machine shows its icon and the number it returned',
        cards.some((c) => c.face === '🎰' && c.value === '31'), JSON.stringify(byFace('🎰')));
      check('a winning slot machine shows 64 and still invents nothing',
        cards.some((c) => c.face === '🎰' && c.value === '64'), JSON.stringify(byFace('🎰')));
      const invented = cards.filter((c) => /[🍒🍋🍊🍇🔔💎⭐]/u.test(c.face));
      check('no card invents reel symbols the client cannot know',
        invented.length === 0, JSON.stringify(invented.map((c) => c.face)));

      const pendingLabel = en ? 'Rolling…' : 'جارٍ الرمي…';
      const unavailable = en ? 'Result unavailable' : 'النتيجة غير متاحة';
      check('only the known unfinished roll says it is rolling', cards.filter((c) => c.value === pendingLabel).length === 1);
      check('only the rolling face is drawn dimmed', await page.$$eval('.dice-face[data-rolling]', (els) => els.length) === 1);
      check('a cached roll without facts has an unavailable result',
        cards.filter((c) => c.value === unavailable && c.label.includes(unavailable)).length === 1);
      for (const [peer, label] of [['user:2', pendingLabel], ['user:6', unavailable]]) {
        const text = await page.$eval(`#chatlist .row[data-peer="${peer}"] .row-preview`, (el) => el.textContent);
        check(`preview for ${peer} matches the corresponding dice card`, text.includes(label), text);
      }

      // The card speaks: the accessible name carries the game and the number.
      check('the card names the game and the number for a screen reader',
        cards.every((c) => c.label && (c.label.includes('·'))), JSON.stringify(cards.map((c) => c.label)));

      // The chat-list preview says the game and the number, not "Attachment":
      // the stub serves a bowling six as the dice chat's last message. The dice
      // fixture does not put that peer in a typing state, so nothing overwrites
      // the preview while it is read; the wait below is for the text itself,
      // not for the absence of a class that is absent before the event lands.
      const expected = en ? /Bowling throw · 6/ : /رمي البولينج · 6/;
      const settled = await page.waitForFunction(
        (source) => {
          const el = document.querySelector('#chatlist .row[data-peer="user:1"] .row-preview');
          return !!el && new RegExp(source).test(el.textContent);
        },
        { timeout: 5000 },
        expected.source,
      ).then(() => true, () => false);
      const shown = await page.$eval('#chatlist .row[data-peer="user:1"] .row-preview', (el) => el.textContent);
      check('the chat-list preview says the game and the number', settled && expected.test(shown), shown);

      if (errors.length) check('no page errors', false, errors.join(' | '));
      await page.screenshot({ path: `${SHOT_DIR}/dice-${lang}.png` });
      await page.close();
    }
  } finally {
    await browser.close();
  }
  let failed = 0;
  for (const r of results) {
    if (!r.ok) failed++;
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : ' :: ' + r.detail}`);
  }
  console.log(`${results.length - failed}/${results.length} passed`);
  if (failed) process.exitCode = 1;
})().catch((err) => { console.error(err); process.exitCode = 1; });
