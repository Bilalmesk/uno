const puppeteer = require('puppeteer-core');

// A custom emoji is a document, not a character. The entity carries only an id,
// so the page has to fetch the document, draw what it can draw, and keep the
// plain emoji the entity wraps when it cannot. One batch per render pass, and
// nothing asked for twice.
const TARGET = process.argv[2] || 'http://127.0.0.1:8921/#peer=user:1';
const results = [];
function check(name, ok, detail) { results.push({ name, ok, detail: detail || '' }); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--force-prefers-reduced-motion'],
    defaultViewport: { width: 1200, height: 800 },
  });
  const page = await browser.newPage();
  const requests = [];
  page.on('request', (r) => {
    const url = new URL(r.url());
    if (url.pathname === '/api/emoji') requests.push(url.search);
  });
  await page.goto(TARGET, { waitUntil: 'networkidle2' });
  await page.waitForSelector('.msg');
  await sleep(900);

  const spans = () => page.evaluate(() => {
    const row = document.querySelector('#messages .msg[data-id="430"]');
    if (!row) return null;
    return [...row.querySelectorAll('.cemoji[data-doc]')].map((el) => ({
      doc: el.dataset.doc,
      text: el.textContent,
      img: Boolean(el.querySelector('img')),
      video: Boolean(el.querySelector('video')),
      src: el.querySelector('img')?.getAttribute('src')?.slice(0, 15) || '',
      width: Math.round(el.getBoundingClientRect().width),
    }));
  });

  const drawn = await spans();
  check('both custom emoji become spans with their document id', Boolean(drawn) && drawn.length === 2, JSON.stringify(drawn));
  check('the drawable one is a picture', Boolean(drawn) && drawn[0].img === true, JSON.stringify(drawn && drawn[0]));
  check('it is drawn from bytes the page holds, not a URL', Boolean(drawn) && drawn[0].src.startsWith('data:image/'), JSON.stringify(drawn && drawn[0]));
  check('it has a size on the line', Boolean(drawn) && drawn[0].width > 0, JSON.stringify(drawn && drawn[0]));
  check('the .tgs keeps the plain emoji the entity wrapped',
    Boolean(drawn) && drawn[1].img === false && drawn[1].video === false && drawn[1].text.trim().length > 0,
    JSON.stringify(drawn && drawn[1]));

  const batched = requests.length === 1 && /5361600000000000001/.test(requests[0]) && /5361600000000000002/.test(requests[0]);
  check('both ids are asked for in one request', batched, JSON.stringify(requests));

  // --- rows rendered later for an id already resolved ask for nothing. This is
  // the case the resolved set exists for: a fresh row has no painted marker, so
  // only the set can stop the fetch.
  requests.length = 0;
  await page.click('.row[data-peer="user:2"]');
  await sleep(700);
  await page.click('.row[data-peer="user:1"]');
  await sleep(1000);
  check('the same emoji in rows rendered later asks for nothing', requests.length === 0, JSON.stringify(requests));
  const again = await spans();
  check('and those rows are drawn from what was already known',
    Boolean(again) && again[0].img === true, JSON.stringify(again));

  // --- the cache belongs to one account: switching account clears it, so one
  // account's bytes cannot be drawn for another
  requests.length = 0;
  await page.evaluate(async () => {
    await fetch('/test/state', { method: 'POST', body: JSON.stringify({ state: 'need_phone' }) });
    await fetch('/test/state', { method: 'POST', body: JSON.stringify({ state: 'ready', self_id: 5012345679 }) });
  });
  await sleep(2500);
  requests.length = 0;
  const reopened = await page.$('.row[data-peer="user:1"]');
  if (reopened) await reopened.click();
  await sleep(1200);
  check('switching account forgets the emoji it had resolved', requests.length > 0, JSON.stringify(requests));
  const afterSwitch = await spans();
  check('and the new session draws them again from the core',
    Boolean(afterSwitch) && afterSwitch[0].img === true, JSON.stringify(afterSwitch));

  // --- a document that fails keeps the character instead of a hole
  const fallback = await page.evaluate(() => {
    const row = document.querySelector('#messages .msg[data-id="430"]');
    const span = [...row.querySelectorAll('.cemoji[data-doc]')].find((el) => el.dataset.doc === '5361600000000000002');
    return span ? span.textContent.trim() : '';
  });
  check('a failed document leaves a real character, not an empty box', fallback.length > 0, JSON.stringify(fallback));

  await browser.close();
  let failed = 0;
  for (const r of results) { console.log((r.ok ? 'PASS  ' : 'FAIL  ') + r.name + (r.ok ? '' : '  -> ' + r.detail)); if (!r.ok) failed++; }
  console.log(`${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
