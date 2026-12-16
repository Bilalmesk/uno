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

  await browser.close();
  let failed = 0;
  for (const r of results) { console.log((r.ok ? 'PASS  ' : 'FAIL  ') + r.name + (r.ok ? '' : '  -> ' + r.detail)); if (!r.ok) failed++; }
  console.log(`${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
