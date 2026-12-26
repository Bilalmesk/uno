const puppeteer = require('puppeteer-core');

// A forum's history belongs to one of its topics. The bar above the history
// names the topic being read: it is one line high, it sits directly under the
// chat header and above the pinned bar, and it costs the history nothing. A
// chat that is not a forum has no bar at all, and a forum whose topic list does
// not carry the topic the history opens on names nothing rather than guessing.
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

  // 1. A forum's history is named by the topic it opens on.
  const forum = await readBar();
  check('a forum draws a bar above its history', forum.present && !forum.hidden, JSON.stringify(forum));
  check('the bar names the topic the history is in', forum.name === 'General', JSON.stringify(forum));
  check('the bar sits above the messages', forum.above === true, JSON.stringify(forum));
  check('and is one line high', forum.oneLine === true, JSON.stringify(forum));

  // 2. A chat that is not a forum has no bar, and is not asked about.
  const before = asks.length;
  await page.evaluate(() => openPeer('user:1'));
  await sleep(800);
  const ordinary = await readBar();
  check('a chat that is not a forum has no bar', ordinary.present && ordinary.hidden, JSON.stringify(ordinary));
  check('and no topic list is asked for it', !asks.slice(before).includes('user:1'), JSON.stringify(asks));

  // 3. Back to the forum: the bar is there again for the window it names.
  await page.evaluate(() => openPeer('channel:901'));
  await page.waitForSelector('.msg');
  await sleep(600);
  const again = await readBar();
  check('the forum draws its bar again when it is reopened', !again.hidden && again.name === 'General', JSON.stringify(again));

  // 4. A forum whose list does not carry the topic the history opens on names
  //    nothing: a bar with an invented name is worse than no bar.
  const noGeneral = await page.evaluate(async () => {
    const orig = api;
    api = async (path, opts) => {
      if (String(path).includes('/api/topics')) return { topics: [{ id: 7, title: 'Off topic', top: 700 }], total: 1, complete: true };
      return orig(path, opts);
    };
    try {
      await openPeer('channel:902');
      await openPeer('channel:901');
      await new Promise((r) => setTimeout(r, 500));
    } finally {
      api = orig;
    }
    const bar = document.querySelector('#topic-bar');
    return { hidden: bar ? bar.hidden : true, name: document.querySelector('#topic-bar-name')?.textContent || '' };
  });
  check('a list without the history\'s topic names nothing', noGeneral.hidden === true && noGeneral.name === '',
    JSON.stringify(noGeneral));

  // 5. The core saying "not a forum" is the same answer as not being one: no
  //    bar, and no error on screen.
  const refused = await page.evaluate(async () => {
    const orig = api;
    api = async (path, opts) => {
      if (String(path).includes('/api/topics')) throw new Error('This chat is not a forum.');
      return orig(path, opts);
    };
    try {
      await openPeer('channel:901');
      await new Promise((r) => setTimeout(r, 400));
    } finally {
      api = orig;
    }
    const bar = document.querySelector('#topic-bar');
    return { hidden: bar ? bar.hidden : true, toasts: document.querySelectorAll('.toast:not([hidden])').length };
  });
  check('a refused topic read leaves no bar and no error', refused.hidden === true && refused.toasts === 0,
    JSON.stringify(refused));

  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : '  -> ' + r.detail}`);
  if (errors.length) { console.error('page errors:', errors); process.exitCode = 1; }
  if (failed.length) process.exitCode = 1;
  console.log(`${results.length - failed.length}/${results.length} passed`);
  await browser.close();
})().catch((e) => { console.error(e); process.exitCode = 1; });
