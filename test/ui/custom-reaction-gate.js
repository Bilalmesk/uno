const puppeteer = require('puppeteer-core');

// A custom emoji reaction is a document, and adding one needs Telegram
// Premium. A free account must still see the pill and its count, must not be
// able to click it, and must be able to take off a custom reaction it added
// while it was premium. The document id travels as a string, because a 64-bit
// id rounded to a JS number would react with a different document.
const TARGET = process.argv[2] || 'http://127.0.0.1:8916/#peer=user:1';
const CUSTOM = '5361600000000000001';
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
  const posts = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/react') posts.push(r.postData());
  });

  const setPremium = async (on) => {
    await page.evaluate(async (v) => {
      await fetch('/test/self-premium', { method: 'POST', body: JSON.stringify({ premium: v }) });
    }, on);
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg');
  };
  const pill = (text) => page.evaluate((t) => {
    const row = [...document.querySelectorAll('.msg')].find((m) => m.textContent.includes(t));
    if (!row) return null;
    const p = row.querySelector('.reaction.custom');
    if (!p) return null;
    return {
      tag: p.tagName,
      text: p.textContent.replace(/\s+/g, ' ').trim(),
      title: p.getAttribute('title') || '',
      disabled: p.getAttribute('aria-disabled') || '',
      react: p.getAttribute('data-react') || '',
      doc: p.getAttribute('data-react-doc') || '',
      face: p.querySelector('.cemoji[data-doc]')?.dataset.doc || '',
      faceImg: Boolean(p.querySelector('.cemoji img')),
      faceText: p.querySelector('.cemoji')?.textContent.trim() || '',
      mine: p.classList.contains('mine'),
      locked: p.classList.contains('locked'),
      cursor: getComputedStyle(p).cursor,
    };
  }, text);

  await page.goto(TARGET, { waitUntil: 'networkidle2' });
  await page.waitForSelector('.msg');

  // --- a free account sees the pill, and cannot press it
  let p = await pill('nice. and the history?');
  check('the pill is drawn for a free account', p !== null);
  check('it keeps the count it shows everyone', /3/.test(p.text), p.text);
  check('it is not a button', p.tag === 'SPAN', p.tag);
  check('it says it is disabled', p.disabled === 'true', p.disabled);
  check('its title says what Premium is for', /Telegram Premium/.test(p.title), p.title);
  check('it carries no react attribute to fall through on', p.react === '' && p.doc === '', `${p.react}/${p.doc}`);
  check('it does not look clickable', p.cursor === 'default', p.cursor);
  // The pill is the document, not a star: before this every custom reaction
  // read as one, so two different ones looked identical in a chat.
  check('the pill draws the document it stands for', p.face === CUSTOM, p.face);
  check('and it resolves to the picture, not the star placeholder', p.faceImg === true, p.faceText);

  // Display preferences must not mutate the Telegram reaction or its rights.
  const visible = () => page.$eval('#messages .reactions', el => getComputedStyle(el).display !== 'none');
  check('reactions are visible by default', await visible());
  await page.click('#btn-settings');
  await page.click('#settings-tab-appearance');
  await page.click('label[for="hide-channel-reactions"]');
  check('hiding channel reactions leaves the private chat alone', await visible());
  const kinds = await page.evaluate(() => {
    const values = [];
    const fixture = document.createElement('div');
    document.body.append(fixture);
    try {
      for (const peer of [
        { key: 'channel:91', kind: 'channel', group: false },
        { key: 'channel:92', kind: 'channel', group: true },
        { key: 'chat:93', kind: 'chat' },
      ]) {
        const saved = state.peers;
        try {
          state.peers = { ...saved, [peer.key]: peer };
          fixture.innerHTML = reactionsHTML({ peer_key: peer.key, reactions: '[{"emoji":"ok","count":1}]' });
          values.push(getComputedStyle(fixture.firstElementChild).display !== 'none');
        } finally { state.peers = saved; }
      }
    } finally { fixture.remove(); }
    return values;
  });
  check('only broadcasts are hidden, including neither kind of group', kinds.join() === 'false,true,true', JSON.stringify(kinds));
  await page.click('#hide-group-reactions');
  await page.click('#hide-user-reactions');
  check('private reactions disappear immediately', !await visible());
  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForSelector('#messages .reactions');
  check('all three choices survive reload', !await visible() &&
    await page.$$eval('input[id^="hide-"][id$="-reactions"]', inputs => inputs.length === 3 && inputs.every(el => el.checked)));
  await page.click('#btn-settings');
  await page.click('#settings-tab-appearance');
  await page.click('#hide-user-reactions');
  await page.click('#settings-close');
  check('restoring visibility keeps the locked reaction and sends nothing',
    await visible() && (await pill('nice. and the history?')).locked && !posts.length);

  posts.length = 0;
  await page.evaluate(() => {
    const row = [...document.querySelectorAll('.msg')].find((m) => m.textContent.includes('nice. and the history?'));
    row.querySelector('.reaction.custom').click();
  });
  await new Promise((r) => setTimeout(r, 300));
  check('clicking a locked pill sends nothing', posts.length === 0, JSON.stringify(posts));

  // --- premium: the same pill becomes a real control
  await setPremium(true);
  p = await pill('nice. and the history?');
  check('a premium account gets a button', p.tag === 'BUTTON', p.tag);
  check('it carries the whole document id', p.doc === CUSTOM, p.doc);
  check('it is not marked disabled', p.disabled === '' && !p.locked, `${p.disabled}/${p.locked}`);

  posts.length = 0;
  await page.evaluate(() => {
    const row = [...document.querySelectorAll('.msg')].find((m) => m.textContent.includes('nice. and the history?'));
    row.querySelector('.reaction.custom').click();
  });
  await new Promise((r) => setTimeout(r, 500));
  const sent = posts.map((b) => JSON.parse(b));
  check('pressing it sends one reaction', sent.length === 1, JSON.stringify(posts));
  check('the document id is sent as a string, unrounded', sent[0] && sent[0].doc_id === CUSTOM, JSON.stringify(sent[0] || {}));
  check('it sends no emoji alongside it', sent[0] && sent[0].emoji === '', JSON.stringify(sent[0] || {}));
  p = await pill('nice. and the history?');
  check('it reads as mine with the count up', p.mine && /4/.test(p.text), p.text);

  // --- an ordinary emoji pill still works
  posts.length = 0;
  await page.evaluate(() => {
    const row = [...document.querySelectorAll('.msg')].find((m) => m.textContent.includes('what about media'));
    row.querySelector('.reaction:not(.custom)').click();
  });
  await new Promise((r) => setTimeout(r, 400));
  const plain = posts.map((b) => JSON.parse(b));
  check('an emoji pill still sends its emoji', plain[0] && plain[0].emoji === '\u{1F44D}' && !plain[0].doc_id, JSON.stringify(plain[0] || {}));

  // --- lapsed: your own custom reaction can still come off
  await setPremium(false);
  p = await pill('code came through the app');
  check('a lapsed account still sees its own custom pill as a button', p.tag === 'BUTTON', p.tag);
  check('and it says it removes', /Remove/.test(p.title), p.title);
  posts.length = 0;
  await page.evaluate(() => {
    const row = [...document.querySelectorAll('.msg')].find((m) => m.textContent.includes('code came through the app'));
    row.querySelector('.reaction.custom').click();
  });
  await new Promise((r) => setTimeout(r, 500));
  const off = posts.map((b) => JSON.parse(b));
  check('removal sends an empty reaction', off[0] && off[0].emoji === '' && !off[0].doc_id, JSON.stringify(off[0] || {}));
  const gone = await page.evaluate(() => {
    const row = [...document.querySelectorAll('.msg')].find((m) => m.textContent.includes('code came through the app'));
    return row.querySelector('.reaction.custom') === null;
  });
  check('the pill goes away when its last reaction is yours', gone);

  // --- and the pill someone else left is locked again
  p = await pill('nice. and the history?');
  check('the other pill is locked again once premium lapses', p.tag === 'SPAN' && p.disabled === 'true', `${p.tag}/${p.disabled}`);

  // --- a paid star reaction is a row of its own: it has a count and no emoji
  // and no document, so it used to be dropped from the pill row entirely.
  const paid = await page.evaluate(() => {
    const row = [...document.querySelectorAll('.msg')].find((m) => m.textContent.includes('that one deserves a paid star'));
    if (!row) return null;
    const p = row.querySelector('.reaction.paid');
    if (!p) return null;
    return {
      tag: p.tagName,
      text: p.textContent.replace(/\s+/g, ' ').trim(),
      title: p.getAttribute('title') || '',
      react: p.getAttribute('data-react') || '',
      doc: p.getAttribute('data-react-doc') || '',
    };
  });
  check('a paid reaction is drawn as its own pill', paid !== null, JSON.stringify(paid));
  check('it keeps its count', Boolean(paid) && /5/.test(paid.text), paid && paid.text);
  check('it says what it is', Boolean(paid) && /Paid/.test(paid.title), paid && paid.title);
  check('it is not a button that would send an emoji', Boolean(paid) && paid.tag === 'SPAN' && paid.react === '' && paid.doc === '',
    JSON.stringify(paid));

  // Hold the transport while the actual page changes ownership of a message.
  await page.setViewport({ width: 380, height: 740 });
  for (const dir of ['ltr', 'rtl']) {
    const kept = await page.evaluate(async (direction) => {
      document.documentElement.dir = direction;
      const pill = document.querySelector('button.reaction[data-react]');
      const msg = pill.closest('.msg').dataset.id;
      pill.focus();
      await toggleReaction(Number(msg), pill.dataset.react, pill.classList.contains('mine'));
      return document.activeElement?.dataset.react === pill.dataset.react &&
        document.activeElement.closest('.msg')?.dataset.id === msg;
    }, dir);
    check('narrow reaction keeps focus / ' + dir, kept);
  }
  const races = await page.evaluate(async () => {
    const original = { api, toast, peer: state.active, messages: state.messages, id: state.status.self.id, load: state.chatLoad };
    const pending = [], errors = [], results = {};
    // The mocked server keeps what the real handler sends: a one-element
    // replacement, so the message holds exactly the emoji of the last request
    // that landed, or nothing at all.
    let remote = [], lastBody = null;
    api = (path, options) => path === '/api/react'
      ? new Promise((resolve, reject) => {
        const body = JSON.parse(options.body);
        pending.push({
          body,
          land: () => {
            lastBody = body;
            // Only the user's own reaction is replaced here: the aggregate the
            // server keeps for the message is exactly what was last sent.
            remote = body.emoji || body.doc_id ? [{ ...(body.doc_id ? { doc_id: body.doc_id } : { emoji: body.emoji }), count: 1, chosen: true }] : [];
            resolve();
          },
          fail: reject,
        });
      })
      : original.api(path, options);
    toast = (message) => errors.push(message);
    const row = { ...state.messages[0], peer_key: 'channel:1', msg_id: 17, reactions: '' };
    const list = (target) => JSON.parse(target.reactions || '[]');
    const chosen = (target) => list(target).filter((r) => r.chosen);
    const settle = () => new Promise((r) => setTimeout(r, 0));
    try {
      state.active = row.peer_key;
      state.messages = [row];

      // Two clicks in one burst: one request at a time, and the last click is
      // what both the server and the screen end with.
      const first = toggleReaction(17, '👍', false);
      const second = toggleReaction(17, '💡', false);
      results.serialized = pending.length === 1;
      pending.shift().land();
      await settle();
      results.coalesced = pending.length === 1 && pending[0].body.emoji === '💡';
      pending.shift().land();
      await first;
      await second;
      results.remote = remote.length === 1 && remote[0].emoji === '💡';
      results.shown = chosen(row).length === 1 && chosen(row)[0].emoji === '💡';
      results.matches = JSON.stringify(list(row)) === JSON.stringify(remote);

      // Switching: the previous choice goes away instead of staying chosen
      // beside the new one, which is a state the server never returns.
      row.reactions = JSON.stringify([{ emoji: '👍', count: 2, chosen: true }, { emoji: '💡', count: 1 }]);
      const swap = toggleReaction(17, '💡', false);
      pending.shift().land();
      await swap;
      const swapped = list(row);
      results.switched = chosen(row).length === 1 && chosen(row)[0].emoji === '💡' &&
        swapped.find((r) => r.emoji === '👍').count === 1 && !swapped.find((r) => r.emoji === '👍').chosen;
      results.switchRemote = remote.length === 1 && remote[0].emoji === '💡';

      // A rapid switch and take-off: 👍 was chosen, then 💡 twice in one burst,
      // which is a switch and a removal.
      row.reactions = JSON.stringify([{ emoji: '👍', count: 2, chosen: true }]);
      remote = [{ emoji: '👍', count: 1, chosen: true }];
      const on = toggleReaction(17, '💡', false);
      const off = toggleReaction(17, '💡', true);
      pending.shift().land();
      await settle();
      results.burstQueued = pending.length === 1 && pending[0].body.emoji === '';
      pending.shift().land();
      await on;
      await off;
      results.burstRemote = lastBody.emoji === '' && lastBody.doc_id === '';
      const burst = list(row);
      results.burstShown = chosen(row).length === 0 && burst.length === 1 &&
        burst[0].emoji === '👍' && burst[0].count === 1 && !burst[0].chosen;

      // A waiting click is never dispatched once the chat or the account moved.
      row.reactions = '';
      remote = [];
      const moving = toggleReaction(17, '👍', false);
      const waiting = toggleReaction(17, '💡', false);
      state.active = 'channel:2';
      const other = { ...row, peer_key: state.active };
      state.messages = [other];
      pending.shift().land();
      await moving;
      await waiting;
      results.retiredQueued = pending.length === 0;
      results.peer = other.reactions === '' && row.reactions === '';

      const account = toggleReaction(17, '👍', false);
      state.status.self.id++;
      pending.shift().land();
      await account;
      results.account = other.reactions === '';

      const retired = toggleReaction(17, '👍', false);
      state.chatLoad++;
      pending.shift().fail(new Error('retired'));
      await retired;
      results.retired = !errors.length;

      const live = toggleReaction(17, '👍', false);
      const snapshot = JSON.stringify([{ emoji: '👍', count: 7, chosen: true }]);
      other.reactions = snapshot;
      pending.shift().land();
      await live;
      results.live = other.reactions === snapshot;

      const replaced = toggleReaction(17, '👍', false);
      state.messages = [{ ...other }];
      pending.shift().land();
      await replaced;
      results.replaced = state.messages[0].reactions === other.reactions;
    } finally {
      api = original.api;
      toast = original.toast;
      state.active = original.peer;
      state.messages = original.messages;
      state.status.self.id = original.id;
      state.chatLoad = original.load;
      renderMessages();
    }
    return results;
  });
  for (const [name, ok] of Object.entries(races)) check('held reaction / ' + name, ok);

  await browser.close();
  let failed = 0;
  for (const r of results) { console.log((r.ok ? 'PASS  ' : 'FAIL  ') + r.name + (r.ok ? '' : '  -> ' + r.detail)); if (!r.ok) failed++; }
  console.log(`${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
