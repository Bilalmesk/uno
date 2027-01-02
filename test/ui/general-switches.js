const puppeteer = require('puppeteer-core');

// Two of the general switches: seconds on every message, and the stacked-mark
// filter. Both are local, both are off until asked for, and both have to reach
// the drawing - a checkbox that changes an attribute nothing reads is not a
// feature.
const URL = process.argv[2] || 'http://127.0.0.1:8931/#peer=user:1';
const results = [];
function check(name, ok, detail) { results.push({ name, ok, detail: detail || '' }); }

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

  // The time on a bubble is HH:MM until asked otherwise.
  const timeText = () => page.$eval('.msg .meta', (el) => el.textContent.trim());
  const first = await timeText();
  const withoutSeconds = /\d{1,2}:\d{2}(?!:)/.test(first) && !/\d{1,2}:\d{2}:\d{2}/.test(first);
  check('a message prints hours and minutes, not seconds', withoutSeconds, first);

  // The stacked marks are there in the stored text, so the page has something to
  // filter: 30 marks on one letter is the case the switch exists for.
  const zalgoBefore = await page.evaluate(() => {
    const row = [...document.querySelectorAll('.msg')].find((el) => (el.textContent || '').includes('zalgo'));
    return row ? [...row.querySelector('.body').textContent].filter((ch) => ch === '\u0301').length : -1;
  });
  check('the fixture carries a run of stacked marks', zalgoBefore === 30, String(zalgoBefore));

  await page.click('#btn-settings');
  await page.click('#settings-tab-appearance');
  await page.waitForSelector('#message-seconds', { visible: true });

  await page.click('#message-seconds');
  const withSeconds = await page.$eval('.msg .meta', (el) => el.textContent.trim());
  check('the seconds switch reaches the time on the message', /\d{1,2}:\d{2}:\d{2}/.test(withSeconds), withSeconds);

  await page.click('#filter-zalgo');
  const zalgoAfter = await page.evaluate(() => {
    const row = [...document.querySelectorAll('.msg')].find((el) => (el.textContent || '').includes('zalgo'));
    return row ? [...row.querySelector('.body').textContent].filter((ch) => ch === '\u0301').length : -1;
  });
  check('the filter collapses the run to three marks', zalgoAfter === 3, String(zalgoAfter));

  await page.$eval('#avatar-radius', el => {
    el.value = '18';
    el.dispatchEvent(new Event('change', { bubbles:true }));
  });
  for (const id of ['hide-user-reactions','rounded-stickers']) await page.click('#' + id);
  const appearance = () => page.evaluate(() => {
    const row = document.createElement('div');
    row.innerHTML = reactionsHTML({peer_key:'user:1', reactions:'[{"emoji":"👍","count":1}]'}) +
      '<div class="inline-sticker"><img></div>';
    document.body.append(row);
    const chips = row.querySelector('.reactions');
    const privateHidden = getComputedStyle(chips).display === 'none';
    chips.dataset.chatKind = 'group';
    const groupVisible = getComputedStyle(chips).display !== 'none';
    const sticker = getComputedStyle(row.querySelector('img')).borderRadius;
    row.remove();
    return privateHidden && groupVisible && sticker === '18%' &&
      getComputedStyle(document.querySelector('#chat-avatar')).borderRadius === '18%';
  });
  check('avatar, sticker corners and private-only reaction choice apply immediately', await appearance());

  // Both survive a reload, and so does the drawing.
  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForSelector('.msg');
  check('profile appearance survives reload', await appearance());
  const safe = await page.evaluate(() => {
    const marks = '\u0301'.repeat(8);
    const text = 'A' + marks + 'link';
    const url = 'https://example.org/' + marks;
    const m = { text, entities: JSON.stringify([{ t: 'texturl', o: 9, l: 4, u: url }]) };
    const html = renderText(m);
    const link = new DOMParser().parseFromString(html, 'text/html').querySelector('a');
    return m.text === text && link?.textContent === 'link' && decodeURI(link.href).endsWith(marks);
  });
  check('filter preserves entity offsets and the entire link destination', safe);
  const kept = await page.evaluate(() => ({
    seconds: document.documentElement.hasAttribute('data-message-seconds'),
    zalgo: document.documentElement.hasAttribute('data-filter-zalgo'),
    time: document.querySelector('.msg .meta').textContent.trim(),
    marks: (() => {
      const row = [...document.querySelectorAll('.msg')].find((el) => (el.textContent || '').includes('zalgo'));
      return row ? [...row.querySelector('.body').textContent].filter((ch) => ch === '\u0301').length : -1;
    })(),
  }));
  check('both switches survive a reload', kept.seconds === true && kept.zalgo === true, JSON.stringify(kept));
  check('and the drawing still follows them', /\d{1,2}:\d{2}:\d{2}/.test(kept.time) && kept.marks === 3, JSON.stringify(kept));

  await browser.close();
  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ` [${r.detail}]` : ''}`);
  console.log(`${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
