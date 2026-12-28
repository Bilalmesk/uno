const puppeteer = require('puppeteer-core');

// A forum's topics are separate conversations, and the bar is where the reader
// says which one the window shows. Until one is chosen the history is
// peer-wide, and the bar says so instead of naming a topic it cannot verify:
// no General or Closed state is inferred from the list. Preserve the compact
// layout, ordinary chats and English/Arabic rendering.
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
  // The bar is also the chooser, so opening a forum reads its topic list once.
  check('forum asks for its topic list once', asks.length === 1 && asks[0] === 'channel:901', JSON.stringify(asks));

  await page.evaluate(() => openPeer('user:1'));
  await sleep(500);
  const ordinary = await readBar();
  check('ordinary chat hides bar and clears label', ordinary.hidden && ordinary.name === '' && ordinary.note === '', JSON.stringify(ordinary));
  await page.evaluate(() => openPeer('channel:901'));
  await page.waitForSelector('.msg');
  await sleep(500);
  const again = await readBar();
  check('forum revisit retains neutral label', !again.hidden && again.name === 'Forum messages' && again.note === '', JSON.stringify(again));

  // A list that cannot be read must not change the label or invent a topic:
  // the window is still a real view of the chat, and the menu says the list is
  // what failed rather than showing a forum with no topics.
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
  check('refused list leaves the bar neutral', noLookup.called > 0 && !noLookup.hidden &&
    noLookup.name === 'Forum messages', JSON.stringify(noLookup));
  const refusedMenu = await page.evaluate(async () => {
    const orig = api;
    api = async (path, opts) => {
      if (String(path).includes('/api/topics')) throw new Error('No topic list available');
      return orig(path, opts);
    };
    try {
      document.querySelector('#topic-bar-open').click();
      await new Promise(r => setTimeout(r, 200));
      const menu = document.querySelector('#topic-menu');
      const text = menu.textContent.trim();
      const items = menu.querySelectorAll('[role="menuitemradio"]').length;
      const open = !menu.hidden;
      document.querySelector('#topic-bar-open').click();
      return { open, text, items };
    } finally { api = orig; }
  });
  check('refused list opens the chooser without inventing topics',
    refusedMenu.open && refusedMenu.items === 1 && refusedMenu.text.includes('All topics') &&
    refusedMenu.text.includes('Topics could not be read'), JSON.stringify(refusedMenu));

  const arabic = await page.evaluate(() => {
    LANG = 'ar';
    applyLocale();
    renderMessages();
    const bar = document.querySelector('#topic-bar');
    const name = document.querySelector('#topic-bar-name');
    return {name: name.textContent, dir: document.documentElement.dir, hidden: bar.hidden};
  });
  check('Arabic neutral label in RTL', arabic.name === 'رسائل المنتدى' && arabic.dir === 'rtl' && !arabic.hidden, JSON.stringify(arabic));
  // One list per forum window: a render or a redraw asks for nothing new.
  check('one topic list per forum window', asks.length === 2, JSON.stringify(asks));

  // General is not offered as a scoped selection, and the membership rule the
  // live path uses is the same one the core's read applies: four cases, pinned
  // here so a fifth predicate has to argue with this test.
  const membership = await page.evaluate(() => {
    const cases = [
      ['forum reply naming the root', { forum_topic: 1, reply_to_top: 7 }, 7, true],
      ['forum direct reply to the root', { forum_topic: 1, reply_to: 7 }, 7, true],
      ['non-forum reply with the same number', { reply_to_top: 7 }, 7, false],
      ['headerless message', {}, 7, false],
      ['another topic', { forum_topic: 1, reply_to_top: 11 }, 7, false],
    ];
    return cases.map(([name, row, topic, want]) => ({
      name, want, got: messageInTopic(row, topic),
    }));
  });
  for (const c of membership) {
    check(`membership: ${c.name}`, c.got === c.want, JSON.stringify(c));
  }
  const menuAfter = await page.evaluate(async () => {
    openPeer('channel:901');
    await new Promise(r => setTimeout(r, 600));
    document.querySelector('#topic-bar-open').click();
    await new Promise(r => setTimeout(r, 250));
    const menu = document.querySelector('#topic-menu');
    const labels = [...menu.querySelectorAll('[role="menuitemradio"]')].map(el => el.textContent.trim());
    document.querySelector('#topic-bar-open').click();
    return labels;
  });
  check('General is not offered as a scoped selection',
    !menuAfter.some((label) => label.startsWith('General')), JSON.stringify(menuAfter));
  // The page is left in Arabic by the section above, so this counts what is
  // offered rather than matching English labels: All topics plus the one named
  // topic the fixture has.
  check('All topics and the named topics are offered', menuAfter.length === 2, JSON.stringify(menuAfter));

  // A topic's line comes from the topic's own floor, and the fixture makes the
  // two sources disagree on purpose: the chat marker is 472 and Off topic's own
  // floor is 470. A line above 471 can only have come from the topic, and one
  // above 473 only from the chat.
  const lines = () => page.evaluate(() => {
    const rows = [...document.querySelectorAll('#messages > *')];
    const at = rows.findIndex(el => el.classList.contains('divider') && el.classList.contains('unread'));
    const after = at >= 0 ? rows.slice(at + 1).find(el => el.classList.contains('msg')) : null;
    return {
      chosen: document.querySelector('#topic-bar-name')?.textContent.trim() || '',
      lines: rows.filter(el => el.classList.contains('divider') && el.classList.contains('unread')).length,
      next: after ? after.dataset.id : '',
    };
  });
  const before = await lines();
  check('the peer-wide view draws the chat marker\'s line, above 473',
    before.next === '473', JSON.stringify(before));
  // The menu refuses untrusted clicks, so the choice is made with a real one:
  // a scripted click leaves the view peer-wide and the check would pass on the
  // wrong source.
  await page.evaluate(() => { document.querySelector('#topic-bar-open').click(); });
  await sleep(250);
  // The first entry is "All topics" in whatever language the page is in, and the
  // rest are the forum's own topics in Telegram's order: the last is the named
  // one this fixture has, chosen by position rather than by an English label.
  const items = await page.$$('#topic-menu [role="menuitemradio"]');
  const pick = items[items.length - 1];
  await pick.click();
  await page.waitForFunction(() => {
    const name = document.querySelector('#topic-bar-name');
    return name && name.textContent.trim() && !document.querySelector('#topic-menu:not([hidden])');
  }, { timeout: 5000 }).catch(() => {});
  await sleep(600);
  const divider = await lines();
  check('a topic draws its unread line from the topic floor, not the chat marker',
    divider.chosen === 'Off topic' && divider.lines === 1 && divider.next === '471',
    JSON.stringify(divider));

  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : '  -> ' + r.detail}`);
  if (errors.length) { console.error('page errors:', errors); process.exitCode = 1; }
  if (failed.length) process.exitCode = 1;
  console.log(`${results.length - failed.length}/${results.length} passed`);
  await browser.close();
})().catch((e) => { console.error(e); process.exitCode = 1; });
