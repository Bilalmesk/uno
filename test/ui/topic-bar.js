const puppeteer = require('puppeteer-core');

// Peer-wide forum history may contain several topics; label it honestly.
// No topic-list request, General or Closed state is inferred. Preserve the
// compact layout, ordinary chats and English/Arabic rendering.
const TARGET = process.argv[2] || 'http://127.0.0.1:8971/#peer=channel:901';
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
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const asks = [];
  page.on('request', (r) => {
    const url = new URL(r.url());
    if (url.pathname === '/api/topics') asks.push(url.searchParams.get('peer') || '');
  });
  await page.goto(TARGET, { waitUntil: 'networkidle2' });
  await page.waitForSelector('.msg');
  await sleep(500);

  const readBar = () => page.evaluate(() => {
    const bar = document.querySelector('#topic-bar');
    const name = document.querySelector('#topic-bar-name');
    const note = document.querySelector('#topic-bar-state');
    const first = document.querySelector('#messages .msg');
    return {
      present: Boolean(bar),
      hidden: bar ? bar.hidden : true,
      name: name ? name.textContent.trim() : '',
      note: note && !note.hidden ? note.textContent.trim() : '',
      above: Boolean(bar && first && !bar.hidden) &&
        bar.getBoundingClientRect().bottom <= first.getBoundingClientRect().top + 1,
      oneLine: Boolean(bar && !bar.hidden) && bar.getBoundingClientRect().height < 44,
    };
  });

  // The history is flat; even a General/Closed topic-list reply would not
  // establish that the reader is in that topic. No topic-list RPC is needed.
  const forum = await readBar();
  check('forum draws the neutral bar above its peer-wide history', forum.present && !forum.hidden, JSON.stringify(forum));
  check('forum label does not claim General or Closed', forum.name === 'Forum messages' && forum.note === '', JSON.stringify(forum));
  check('bar sits above messages and stays one line', forum.above && forum.oneLine, JSON.stringify(forum));
  check('forum opens without requesting topic list', asks.length === 0, JSON.stringify(asks));

  await page.evaluate(() => openPeer('user:1'));
  await sleep(500);
  const ordinary = await readBar();
  check('ordinary chat hides bar and clears label', ordinary.hidden && ordinary.name === '' && ordinary.note === '', JSON.stringify(ordinary));
  await page.evaluate(() => openPeer('channel:901'));
  await page.waitForSelector('.msg');
  await sleep(500);
  const again = await readBar();
  check('forum revisit retains neutral label', !again.hidden && again.name === 'Forum messages' && again.note === '', JSON.stringify(again));

  // A refused/hidden/closed General lookup must not alter the label. Override
  // the API only as an observation guard: the product should never call it.
  const noLookup = await page.evaluate(async () => {
    const orig = api;
    let called = 0;
    api = async (path, opts) => {
      if (String(path).includes('/api/topics')) {
        called++;
        throw new Error('No topic list available');
      }
      return orig(path, opts);
    };
    try {
      await openPeer('user:1');
      await openPeer('channel:901');
      await new Promise(r => setTimeout(r, 500));
      const bar = document.querySelector('#topic-bar');
      return {called, hidden: bar.hidden, name: document.querySelector('#topic-bar-name').textContent};
    } finally { api = orig; }
  });
  check('refused list is not requested and cannot change view label', noLookup.called === 0 && !noLookup.hidden && noLookup.name === 'Forum messages', JSON.stringify(noLookup));

  const arabic = await page.evaluate(() => {
    LANG = 'ar';
    applyLocale();
    renderMessages();
    const bar = document.querySelector('#topic-bar');
    const name = document.querySelector('#topic-bar-name');
    return {name: name.textContent, dir: document.documentElement.dir, hidden: bar.hidden};
  });
  check('Arabic neutral label in RTL', arabic.name === 'رسائل المنتدى' && arabic.dir === 'rtl' && !arabic.hidden, JSON.stringify(arabic));
  check('zero incidental topic RPC across renders and chat switches', asks.length === 0, JSON.stringify(asks));

  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : '  -> ' + r.detail}`);
  if (errors.length) { console.error('page errors:', errors); process.exitCode = 1; }
  if (failed.length) process.exitCode = 1;
  console.log(`${results.length - failed.length}/${results.length} passed`);
  await browser.close();
})().catch((e) => { console.error(e); process.exitCode = 1; });
