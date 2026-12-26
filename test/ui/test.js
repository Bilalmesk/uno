const puppeteer = require('puppeteer-core');
const { unreadBoundary, fixFixtureDates, atMidnight } = require('./unread-boundary');

// Screenshots land beside the run, wherever it is: a CI runner has no
// /downloads, and a harness that cannot save a picture is not a failing app.
const SHOT_DIR = process.env.SHOT_DIR || '/downloads';

// Drives the real UI against test/ui/stub.py, so every interaction here is
// actually exercised: reply, edit, forward, delete.
//   python3 test/ui/stub.py 8840 app &
//   node test/ui/test.js http://127.0.0.1:8840/#peer=user:1
const URL = process.argv[2] || 'http://127.0.0.1:8840/#peer=user:1';
const results = [];
function check(name, ok, detail) { results.push({ name, ok, detail }); }

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--window-size=1440,900'],
    defaultViewport: { width: 1440, height: 900 },
  });
  const page = await browser.newPage();
  await page.emulateTimezone('UTC');
  await page.evaluateOnNewDocument(fixFixtureDates, atMidnight);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    const t = m.text();
    // The stub has no avatars, so /api/avatar 404s on purpose.
    if (m.type() === 'error' && !/avatar|404/.test(t)) errors.push(t);
  });
  page.on('dialog', async (d) => { await d.accept(); });

  // The fixture sends one typing update shortly after the SSE connection
  // opens. Hold that real HTTP request until this test is ready to observe
  // it, rather than racing the five-second label against unrelated clicks.
  let initialEvents;
  await page.setRequestInterception(true);
  page.on('request', req => {
    if (!initialEvents && new globalThis.URL(req.url()).pathname === '/api/events') {
      initialEvents = req;
      return;
    }
    void req.continue().catch(err => errors.push(String(err)));
  });

  await page.goto(URL, { waitUntil: 'networkidle2' });
  await page.waitForSelector('.msg', { timeout: 8000 });
  check('messages render', (await page.$$('.msg')).length > 0);

  // reply
  await page.hover('.msg[data-id="405"]');
  await page.click('.msg[data-id="405"] [data-act="reply"]');
  const replyVisible = await page.$eval('#reply-bar', (el) => !el.hidden);
  const replyText = await page.$eval('#reply-text', (el) => el.textContent);
  check('reply bar opens with the target text', replyVisible && replyText.includes('what about media'), replyText);
  await page.click('#reply-cancel');

  // edit: it lives in the sheet now, the way Telegram's own context menu carries
  // it, so the second press is the behaviour and not a side effect. Scroll the
  // row into view first, the way delete-confirm-ar.js does: hovering a row that
  // is still off screen leaves the click landing on a node the list is free to
  // replace under it.
  await page.$eval('.msg[data-id="402"] .bubble', (el) => el.scrollIntoView({ block: 'center' }));
  await page.hover('.msg[data-id="402"] .bubble');
  await page.click('.msg[data-id="402"] .msg-actions [data-act="menu"]');
  await page.waitForSelector('#message-menu [data-message-menu-action="edit"]', { timeout: 4000 });
  await page.click('#message-menu [data-message-menu-action="edit"]');
  const editVisible = await page.$eval('#edit-bar', (el) => !el.hidden);
  const composer = await page.$eval('#composer', (el) => el.value);
  check('edit loads the text into the composer', editVisible && composer.length > 10, composer.slice(0, 40));
  await page.keyboard.press('Escape');
  const editHidden = await page.$eval('#edit-bar', (el) => el.hidden);
  check('escape cancels editing', editHidden);

  // forward
  await page.hover('.msg[data-id="405"]');
  // Forward lives in the sheet now, not in the pill.
  await page.click('.msg[data-id="405"] [data-act="menu"]');
  await page.click('#message-menu [data-message-menu-action="forward"]');
  await page.waitForSelector('#palette-results .hit', { timeout: 4000 });
  const picks = (await page.$$('#palette-results .hit')).length;
  check('forward lists the other chats', picks >= 3, picks + ' chats');
  await page.screenshot({ path: '/tmp/ui-forward.png' });
  await page.click('#palette-results .hit');
  await new Promise((r) => setTimeout(r, 400));
  const overlayClosed = await page.$eval('#overlay', (el) => el.hidden);
  check('picking a chat closes the picker', overlayClosed);

  // delete, from the same sheet, for the same reason.
  const before = (await page.$$('.msg')).length;
  await page.$eval('.msg[data-id="404"] .bubble', (el) => el.scrollIntoView({ block: 'center' }));
  await page.hover('.msg[data-id="404"] .bubble');
  await page.click('.msg[data-id="404"] .msg-actions [data-act="menu"]');
  await page.waitForSelector('#message-menu [data-message-menu-action="delete"]', { timeout: 4000 });
  await page.click('#message-menu [data-message-menu-action="delete"]');
  await new Promise((r) => setTimeout(r, 500));
  const after = (await page.$$('.msg')).length;
  check('delete removes the message', after === before - 1, `${before} -> ${after}`);

  // formatting
  const boldText = await page.$eval('.msg[data-id="408"] b', (el) => el.textContent).catch(() => null);
  const linkHref = await page.$eval('.msg[data-id="408"] a', (el) => el.getAttribute('href')).catch(() => null);
  const codeText = await page.$eval('.msg[data-id="408"] code.inline', (el) => el.textContent).catch(() => null);
  check('entities render as bold, link and code', boldText === 'green' && linkHref === 'https://example.com/run' && codeText === 'make ship', `${boldText} / ${linkHref} / ${codeText}`);

  // read ticks
  const readTick = await page.$eval('.msg[data-id="402"] .tick', (el) => el.className + ':' + el.textContent).catch(() => null);
  const sentTick = await page.$eval('.msg[data-id="406"] .tick', (el) => el.className + ':' + el.textContent).catch(() => null);
  check('read ticks distinguish read from sent', readTick === 'tick read:✓✓' && sentTick === 'tick:✓', `${readTick} / ${sentTick}`);

  // emoji picker
  // One category at a time, and the rule is Recent when there is history and
  // Faces when there is none: the Recent tab only exists while it has items, so
  // an empty store falls through to the first real category. Assert both.
  const recentsKey = await page.evaluate(() => profileKey('emoji-recents'));
  await page.evaluate((key) => localStorage.setItem(key, JSON.stringify(['😀', '🔥'])), recentsKey);
  await page.click('#btn-emoji');
  await page.waitForSelector('#emoji-pop button[data-emoji]', { timeout: 3000 });
  const openTab = await page.$eval('#emoji-tabs [aria-selected="true"]', (el) => el.dataset.emojiTab);
  const recentCount = (await page.$$('#emoji-pop button[data-emoji]')).length;
  check('the picker opens on Recent when there is history', openTab === 'recent' && recentCount === 2, `${openTab}: ${recentCount} tiles`);

  await page.evaluate((key) => localStorage.removeItem(key), recentsKey);
  await page.click('#btn-emoji');   // close: the picker only repaints on open
  await page.click('#btn-emoji');   // reopen with an empty store
  await page.waitForFunction(() => !document.querySelector('#emoji-pop').hidden, { timeout: 3000 });
  const emptyTab = await page.$eval('#emoji-tabs [aria-selected="true"]', (el) => el.dataset.emojiTab);
  const facesCount = (await page.$$('#emoji-pop button[data-emoji]')).length;
  check('with no history it opens on Faces, with a full grid', emptyTab === 'faces' && facesCount >= 90, `${emptyTab}: ${facesCount} tiles`);

  // Keyboard: the strip is one tab stop on the open category and the arrows move
  // between categories, so a keyboard user is not stuck on the one it opened on.
  const stripStops = await page.$$eval('#emoji-tabs [data-emoji-tab]', (els) => els.filter((el) => el.tabIndex === 0).map((el) => el.dataset.emojiTab));
  check('the strip is a single tab stop, on the open category', stripStops.length === 1 && stripStops[0] === emptyTab, stripStops.join(',') || 'none');
  await page.focus('#emoji-tabs [aria-selected="true"]');
  await page.keyboard.press('ArrowRight');
  const afterRight = await page.evaluate(() => ({
    tab: document.querySelector('#emoji-tabs [aria-selected="true"]')?.dataset.emojiTab,
    focused: document.activeElement?.dataset?.emojiTab || '',
  }));
  const stripOrder = await page.$$eval('#emoji-tabs [data-emoji-tab]', (els) => els.map((el) => el.dataset.emojiTab));
  const nextTab = stripOrder[stripOrder.indexOf(emptyTab) + 1];
  check('an arrow moves to the next category and keeps focus on it', nextTab && afterRight.tab === nextTab && afterRight.focused === nextTab, `${afterRight.tab} / focused ${afterRight.focused}, wanted ${nextTab}`);
  await page.keyboard.press('Home');
  const afterHome = await page.$eval('#emoji-tabs [aria-selected="true"]', (el) => el.dataset.emojiTab);
  check('Home returns to the first category', afterHome === 'faces', afterHome);
  await page.keyboard.press('ArrowDown');
  const inGrid = await page.evaluate(() => document.activeElement?.dataset?.emoji || '');
  await page.keyboard.press('ArrowUp');
  const backOnStrip = await page.evaluate(() => document.activeElement?.dataset?.emojiTab || '');
  check('Down enters the grid and Up out of its top row returns to the strip', inGrid.length > 0 && backOnStrip === 'faces', `${inGrid ? 'tile' : 'no tile'} / ${backOnStrip || 'nowhere'}`);

  // Six tone buttons have to be six different controls, not six "Skin tone".
  const toneNames = await page.$$eval('#emoji-foot [data-emoji-tone]', (els) => els.map((el) => el.getAttribute('aria-label')));
  const toneGroup = await page.$eval('#emoji-foot', (el) => `${el.getAttribute('role')}:${el.getAttribute('aria-label')}`);
  check('the six tones are named and sit in a labelled group', toneNames.length === 6 && new Set(toneNames).size === 6 && toneGroup === 'group:Skin tone', `${toneNames.join(' / ')} in ${toneGroup}`);

  // Fire lives in Things, so the tab switch is part of the path. Then the tile
  // that was clicked has to be the value that lands.
  await page.click('#emoji-tabs [data-emoji-tab="things"]');
  const thingsCount = (await page.$$('#emoji-pop button[data-emoji]')).length;
  const fireTile = await page.$('#emoji-pop button[data-emoji="🔥"]');
  check('switching tabs shows the other category', thingsCount >= 25 && fireTile !== null, `${thingsCount} tiles, fire ${fireTile ? 'present' : 'missing'}`);
  await page.click('#emoji-pop button[data-emoji="🔥"]');
  const composed = await page.$eval('#composer', (el) => el.value);
  const popHidden = await page.$eval('#emoji-pop', (el) => el.hidden);
  check('the emoji picker inserts the clicked tile into the composer', composed === '🔥' && popHidden, `value "${composed}"`);
  await page.$eval('#composer', (el) => { el.value = ''; });

  // unread divider
  const unread = await page.evaluate(unreadBoundary);
  check('the unread divider sits before the first unread message',
    unread.label === 'Unread messages' && unread.id === 405,
    `${unread.label} before ${unread.id}, calendar divider: ${unread.calendar}`);
  check('the fixture places the first unread message on a new day', unread.calendar);

  // typing: the other side's update shows in the header, and typing sends a ping
  if (!initialEvents) throw new Error('Chat did not connect to the event stream');
  const typingSeen = page.waitForFunction(() => {
    const label = document.querySelector('#chat-sub')?.textContent;
    return label?.includes('typing') ? label : false;
  }, { timeout: 6000 }).then(handle => handle.jsonValue()).catch(() => null);
  await initialEvents.continue();
  const typingLabel = await typingSeen;
  check('an incoming typing update shows in the chat header', Boolean(typingLabel),
    typingLabel || await page.$eval('#chat-sub', el => el.textContent));

  await page.click('#composer');
  await page.type('#composer', 'x');
  await new Promise((r) => setTimeout(r, 600));
  const stats = await page.evaluate(async () => (await fetch('/api/_stats')).json());
  check('typing in the composer pings the server', stats.typing_posts > 0, `${stats.typing_posts} posts`);
  await page.$eval('#composer', (el) => { el.value = ''; });

  // online status shows once the typing window expires
  const online = await page.waitForFunction(() => document.querySelector('#chat-sub')?.textContent === 'online',
    { timeout: 7500 }).then(() => true).catch(() => false);
  check('online status replaces the handle in the header', online,
    online ? 'online' : await page.$eval('#chat-sub', el => el.textContent));

  // drafts survive switching chats
  await page.click('#composer');
  await page.type('#composer', 'half written thought');
  await new Promise((r) => setTimeout(r, 400));
  await page.click('.row[data-peer="chat:3"]');
  await new Promise((r) => setTimeout(r, 600));
  const otherEmpty = await page.$eval('#composer', (el) => el.value);
  await page.click('.row[data-peer="user:1"]');
  await new Promise((r) => setTimeout(r, 600));
  const restored = await page.$eval('#composer', (el) => el.value);
  check('a draft is kept per chat and restored', otherEmpty === '' && restored === 'half written thought', `${JSON.stringify(otherEmpty)} / ${JSON.stringify(restored)}`);
  await page.$eval('#composer', (el) => { el.value = ''; });

  check('no uncaught page errors', errors.length === 0, errors.slice(0, 2).join(' | '));

  await browser.close();
  let bad = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  [' + r.detail + ']' : ''}`);
    if (!r.ok) bad++;
  }
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error('HARNESS ERROR', e.message); process.exit(2); });
