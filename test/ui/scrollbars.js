const puppeteer = require('puppeteer-core');

// Every scroller in the app draws the same scrollbar: thin, no track, and a
// thumb that is transparent until something scrolls. The failure this catches is
// a panel added later that keeps the chunky default, which is the kind of thing
// nobody notices until the person using the app does.
const URL = process.argv[2] || 'http://127.0.0.1:8909/#peer=user:1';
const results = [];
function check(name, ok, detail) { results.push({ name, ok: !!ok, detail: detail || '' }); }
const thumbOf = (colour) => String(colour || '').trim().split(/\s+(?=rgba?\()|(?=color\()/)[0];

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
    defaultViewport: { width: 1280, height: 900 },
  });
  const page = await browser.newPage();
  await page.goto(URL, { waitUntil: 'networkidle2' });
  await page.waitForSelector('.msg');
  // Opening a conversation scrolls it, and that scroll is what marks the window
  // as scrolling. The at-rest reading is taken after that has passed.
  await new Promise((r) => setTimeout(r, 1000));

  // Every element that can actually scroll, as the browser sees it.
  const scrollers = await page.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll('*')) {
      const style = getComputedStyle(el);
      if (!/(auto|scroll)/.test(style.overflowY + ' ' + style.overflowX)) continue;
      const scrolls = el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;
      if (!scrolls) continue;
      out.push({
        selector: el.id ? '#' + el.id : el.className ? '.' + String(el.className).split(' ')[0] : el.tagName.toLowerCase(),
        inRail: !!el.closest('.folder-rail'),
        scrollbarWidth: style.scrollbarWidth,
        gutter: style.scrollbarGutter,
        color: style.scrollbarColor,
      });
    }
    return out;
  });

  check('the app has scrollers to check', scrollers.length > 0, `${scrollers.length} found`);
  // One scroller draws no bar on purpose: the compact rail's chip strip scrolls
  // sideways, and a bar under it steals a row from the rail and pushes the
  // selected folder out of the strip the folder tests measure. It is named here
  // rather than left to chance - anything else that hides its bar is chunky.
  // Keyed on the placement, not the class: the rail's folder list shares the
  // class with the chip strip and must keep its bar, so a class-name exemption
  // would pass while the list a person actually scrolls went blind.
  const hiddenOnPurpose = (s) => s.scrollbarWidth === 'none' && s.selector === '.folders' && !s.inRail;
  const chunky = scrollers.filter((s) => s.scrollbarWidth !== 'thin' && !hiddenOnPurpose(s));
  check('every scroller uses the thin scrollbar',
    chunky.length === 0, chunky.map((s) => `${s.selector}=${s.scrollbarWidth}`).join(', '));
  const shifting = scrollers.filter((s) => s.scrollbarWidth !== 'none' && !/stable|both-edges/.test(s.gutter || ''));
  check('every scroller reserves its gutter, so nothing shifts when the bar appears',
    shifting.length === 0, shifting.map((s) => `${s.selector}=${s.gutter || 'auto'}`).join(', '));
  // scrollbar-color is "thumb track": the track must be transparent everywhere,
  // and so must the thumb while nothing is scrolling.
  const withTrack = scrollers.filter((s) => !/\s+(rgba?\(0, 0, 0, 0\)|transparent)$/.test((s.color || '').trim()));
  check('no scroller draws a track',
    withTrack.length === 0, withTrack.map((s) => `${s.selector}=${s.color}`).join(', '));
  const drawnAtRest = scrollers.filter((s) => !/^(rgba?\(0, 0, 0, 0\)|transparent)/.test(thumbOf(s.color)));
  check('the thumb is not drawn while the lists are still',
    drawnAtRest.length === 0, drawnAtRest.map((s) => `${s.selector}=${thumbOf(s.color)}`).join(', '));

  // The thumb appears while scrolling and goes again after.
  const thumb = await page.evaluate(async () => {
    const list = document.querySelector('.messages');
    const colour = () => getComputedStyle(list).scrollbarColor;
    list.scrollTop = Math.max(0, list.scrollTop - 120);
    list.dispatchEvent(new Event('scroll', { bubbles: true }));
    const whileScrolling = colour();
    await new Promise((r) => setTimeout(r, 1200));
    return { whileScrolling, after: colour() };
  });
  check('the thumb is drawn while the list scrolls',
    !/^(rgba?\(0, 0, 0, 0\)|transparent)/.test(thumbOf(thumb.whileScrolling)), thumbOf(thumb.whileScrolling));
  check('the thumb fades again once the scrolling stops',
    /^(rgba?\(0, 0, 0, 0\)|transparent)/.test(thumbOf(thumb.after)), thumbOf(thumb.after));

  await browser.close();
  let failed = 0;
  for (const r of results) {
    if (!r.ok) failed++;
    console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ` [${r.detail}]` : ''}`);
  }
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
