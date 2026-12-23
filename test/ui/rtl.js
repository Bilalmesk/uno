const puppeteer = require('puppeteer-core');

// Arabic has to look native in both directions: an Arabic message reads right
// to left inside an English window, and a window switched to right to left
// mirrors as a whole. This checks geometry, not class names.
const SHOT_DIR = process.env.SHOT_DIR || '/downloads';
const URL = process.argv[2] || 'http://127.0.0.1:8909/#peer=user:1';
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

  const now = Math.floor(Date.now() / 1000);
  await page.evaluate((now) => {
    const base = { peer_key: 'user:1', media_kind: '', media_json: '', reply_to: 0, edit_ts: 0 };
    window.__unoEvent('message', { peer_key: 'user:1', message: { ...base, msg_id: 9001, sender_key: 'user:1', ts: now, out: false, text: 'مرحبا، الحلقة 7 - 1080p جاهزة' } });
    window.__unoEvent('message', { peer_key: 'user:1', message: { ...base, msg_id: 9002, sender_key: 'user:5012345678', ts: now + 1, out: true, text: 'شكرا، سأحمّلها الآن' } });
    window.__unoEvent('message', { peer_key: 'user:1', message: { ...base, msg_id: 9003, sender_key: 'user:1', ts: now + 2, out: false, text: 'plain English reply' } });
  }, now);
  await page.waitForSelector('.msg[data-id="9003"]');

  const geo = () => page.evaluate(() => {
    const box = document.querySelector('#messages').getBoundingClientRect();
    const plain = (g) => ({ left: g.left, right: g.right, top: g.top, bottom: g.bottom });
    const r = (id, sel) => { const e = document.querySelector(`.msg[data-id="${id}"] ${sel}`); return e ? plain(e.getBoundingClientRect()) : null; };
    const text = (id) => { const e = document.querySelector(`.msg[data-id="${id}"] .body`); const g = e.getBoundingClientRect(); const cs = getComputedStyle(e); return { dir: cs.direction, align: cs.textAlign, left: g.left, right: g.right }; };
    return {
      box: { left: box.left, right: box.right },
      inAr: r(9001, '.bubble'), outAr: r(9002, '.bubble'), inEn: r(9003, '.bubble'),
      metaAr: r(9001, '.meta'), bodyAr: r(9001, '.body'),
      arText: text(9001), enText: text(9003),
      htmlDir: document.documentElement.dir || 'ltr',
      list: document.querySelector('.list').getBoundingClientRect().left,
      chat: document.querySelector('#chat-pane').getBoundingClientRect().left,
    };
  });

  // An English window, Arabic text.
  const ltr = await geo();
  // A chevron's bounding box is the same mirrored or not, so direction is read
  // from the transform rather than from geometry. The back chevron only exists
  // in the narrow reading layout, and a hidden element reports no transform at
  // all - which would pass whatever the stylesheet said - so the window is moved
  // to that layout for the read and put back afterwards.
  const collapseGlyph = (page) => page.evaluate(() =>
    getComputedStyle(document.querySelector('#btn-sidebar-collapse svg')).transform);
  const backChevron = async (page) => {
    const size = page.viewport();
    await page.setViewport({ width: 480, height: 700 });
    await page.evaluate(() => document.querySelector('#app').classList.add('reading'));
    const value = await page.evaluate(() => getComputedStyle(document.querySelector('#chat-back svg')).transform);
    await page.evaluate(() => document.querySelector('#app').classList.remove('reading'));
    await page.setViewport(size);
    return value;
  };
  const englishCollapse = await collapseGlyph(page);
  check('the collapse chevron is not mirrored in English', englishCollapse === 'none', englishCollapse);
  check('an Arabic message reads right to left inside the English window', ltr.arText.dir === 'rtl', ltr.arText.dir);
  check('English text still reads left to right', ltr.enText.dir === 'ltr', ltr.enText.dir);
  check('in the English window my message sits on the right and theirs on the left',
    ltr.outAr.right > ltr.box.right - 120 && ltr.inAr.left < ltr.box.left + 120, JSON.stringify({ out: ltr.outAr.right, inn: ltr.inAr.left, box: ltr.box }));
  check('the time stays at the inline end of the bubble', ltr.metaAr.right <= ltr.inAr.right + 1 && ltr.metaAr.left > ltr.inAr.left, '');
  check('there is a gap between the text and the time (English window)', ltr.metaAr.left - ltr.bodyAr.right >= 6 || ltr.bodyAr.left - ltr.metaAr.right >= 6, JSON.stringify({ m: ltr.metaAr, b: ltr.bodyAr }));
  await page.screenshot({ path: `${SHOT_DIR}/rtl-ltr-window.png` });

  // The whole window switched to right to left.
  await page.evaluate(() => { document.documentElement.dir = 'rtl'; document.documentElement.lang = 'ar'; });
  await new Promise((r) => setTimeout(r, 200));
  const rtl = await geo();
  check('the chat list moves to the right and the chat to the left', rtl.list > rtl.chat, `list ${rtl.list} chat ${rtl.chat}`);
  check('in the Arabic window my message sits on the left and theirs on the right',
    rtl.outAr.left < rtl.box.left + 120 && rtl.inAr.right > rtl.box.right - 120, JSON.stringify({ outL: rtl.outAr.left, inR: rtl.inAr.right, box: rtl.box }));
  check('the time moves to the other end of the bubble', rtl.metaAr.left >= rtl.inAr.left - 1 && rtl.metaAr.right < rtl.inAr.right, '');
  check('the Arabic text is aligned to the start, which is the right edge', rtl.arText.dir === 'rtl' && rtl.arText.align === 'start', JSON.stringify(rtl.arText));
  check('there is a gap between the text and the time (Arabic window)', rtl.metaAr.left - rtl.bodyAr.right >= 6 || rtl.bodyAr.left - rtl.metaAr.right >= 6, JSON.stringify({ m: rtl.metaAr, b: rtl.bodyAr }));
  const tb = await page.evaluate(() => getComputedStyle(document.querySelector('.titlebar')).direction);
  check('the window controls stay where Windows puts them', tb === 'ltr', tb);
  const arabicCollapse = await collapseGlyph(page);
  check('the collapse chevron points the other way in Arabic',
    arabicCollapse === 'matrix(-1, 0, 0, 1, 0, 0)', arabicCollapse);
  await page.screenshot({ path: `${SHOT_DIR}/rtl-rtl-window.png` });


  // The interface itself: English by default, Arabic when chosen, and the
  // choice survives a reload because it is what the reload is for.
  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForSelector('.msg');
  const english = await page.evaluate(() => ({ dir: document.documentElement.dir, placeholder: document.querySelector('#composer').placeholder }));
  check('the window is English and left to right by default', english.dir === 'ltr' && english.placeholder === 'Write a message', JSON.stringify(english));
  const englishBack = await backChevron(page);
  check('the back chevron is not mirrored in English', englishBack === 'none', englishBack);
  await page.evaluate(() => { localStorage.setItem('uno-lang', 'ar'); });
  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForSelector('.msg');
  const ar = await page.evaluate(() => ({
    dir: document.documentElement.dir, lang: document.documentElement.lang,
    composer: document.querySelector('#composer').placeholder,
    heading: document.querySelector('.list-title h2').textContent.trim(),
    search: document.querySelector('#search').placeholder,
    // The chip carries a count in its own element, so the label is read from
    // the label span rather than from the chip's whole text.
    chips: Array.from(document.querySelectorAll('#folders .chip .folder-label')).map((c) => c.textContent.trim()),
    chipBadgesHidden: Array.from(document.querySelectorAll('#folders .chip .folder-badge')).every((b) => b.getAttribute('aria-hidden') === 'true'),
    langSelect: document.querySelector('#lang').value,
    time: (document.querySelector('.meta') || {}).textContent || '',
  }));
  check('choosing Arabic makes the window right to left', ar.dir === 'rtl' && ar.lang === 'ar', JSON.stringify(ar));
  const arabicBack = await backChevron(page);
  check('the back chevron points the other way in Arabic', arabicBack === 'matrix(-1, 0, 0, 1, 0, 0)', arabicBack);
  check('the static interface is in Arabic', ar.composer === 'اكتب رسالة' && ar.heading === 'المحادثات' && ar.search === 'ابحث في المحادثات والرسائل', JSON.stringify(ar));
  check('the folder chips are in Arabic', ar.chips.join('|') === 'الكل|غير المقروءة|المجموعات|القنوات|الأرشيف', ar.chips.join('|'));
  check('a chip count is decoration, not part of the chip name', ar.chipBadgesHidden === true, String(ar.chipBadgesHidden));
  check('the language setting shows Arabic', ar.langSelect === 'ar', ar.langSelect);
  check('times keep Latin digits, which is how Moroccan Arabic writes them', /\d/.test(ar.time) && !/[\u0660-\u0669]/.test(ar.time), ar.time);
  await page.screenshot({ path: `${SHOT_DIR}/rtl-arabic-interface.png` });
  await page.evaluate(() => { localStorage.removeItem('uno-lang'); });

  await browser.close();
  let failed = 0;
  for (const r of results) { console.log((r.ok ? 'PASS  ' : 'FAIL  ') + r.name + (r.ok ? '' : '  -> ' + r.detail)); if (!r.ok) failed++; }
  console.log(`${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
