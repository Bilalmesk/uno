const puppeteer = require('puppeteer-core');

// The series view has to be exercised, not assumed: it is the one screen that
// reads a channel's captions back and turns them into downloads.
const URL = process.argv[2] || 'http://127.0.0.1:8875/#peer=user:1';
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
  await page.goto(URL, { waitUntil: 'networkidle2' });
  await page.waitForSelector('.msg');
  await sleep(500);

  await page.evaluate(() => {
    const original = window.fetch.bind(window);
    window.vaultFixtureRequests = [];
    window.fetch = async (input, options) => {
      const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
      if (path.startsWith('/api/vault') || path === '/api/downloads') window.vaultFixtureRequests.push(path);
      const response = await original(input, options);
      if (path !== '/api/vault') return response;
      const data = await response.json();
      const [first, second, third] = data.series[0].seasons[0].episodes;
      Object.assign(first, { source: 'WEB._-DL', hdr: true });
      Object.assign(second, { source: '<img src=x>', hdr: 'true' });
      Object.assign(third, { source: 'BLU--RAY', hdr: false });
      return Response.json(data, { status: response.status });
    };
  });

  const btn = await page.$('#btn-vault');
  check('the chat header offers the series view', !!btn);
  if (btn) await btn.click();
  await sleep(700);

  const open = await page.$eval('#vault', (el) => !el.hidden).catch(() => false);
  check('the series panel opens', open);

  const series = await page.$$eval('.vault-series', (els) => els.map((e) => e.dataset.key));
  check('every series renders', series.length === 3 && series.includes('the-sniffer') && series.includes('the-gift'),
    JSON.stringify(series));
  const title = await page.$eval('.vault-series h4', (el) => el.textContent.trim()).catch(() => '');
  check('the first series shows its title', /The Sniffer/.test(title), title);

  const seasons = await page.$$eval('.vault-season', (els) => els.length);
  check('every season is listed', seasons === 5, String(seasons));

  // The series page read in Arabic reads in Arabic, and the English name stays
  // one press away rather than being lost.
  const arabicTitle = await page.evaluate(() => {
    const previousLang = LANG, previousDir = document.documentElement.dir;
    LANG = 'ar';
    document.documentElement.dir = 'rtl';
    renderVault(vaultState.data);
    const head = document.querySelector('.vault-series .vault-series-title')?.textContent.trim() || '';
    const original = document.querySelector('.vault-series .vault-original bdi')?.textContent.trim() || '';
    LANG = previousLang;
    document.documentElement.dir = previousDir;
    renderVault(vaultState.data);
    return { head, original };
  });
  check('an Arabic page shows the Arabic title', arabicTitle.head === 'الشمّام', JSON.stringify(arabicTitle));
  check('the English title is still there', arabicTitle.original === 'The Sniffer', JSON.stringify(arabicTitle));

  const missing = await page.$$eval('.vault-missing', (els) => els.map((e) => e.textContent.trim()));
  check('the hole in the season is named', missing.length === 1 && /E3/.test(missing[0]), JSON.stringify(missing));

  // The copies behind a quality are buttons too, so the count of qualities
  // leaves them out: one button per quality, whatever is behind it.
  const chips = await page.$$eval('.vault-ep:not(.vault-ep-copy)', (els) => els.map((e) => e.textContent.trim()));
  check('episodes show with their quality', chips.length === 8, JSON.stringify(chips));

  const facts = await page.$$eval('.vault-ep:not(.vault-ep-copy)', (buttons) => buttons.map((el) => ({
    source: el.querySelector('.vault-ep-source')?.textContent || '',
    hdr: el.querySelector('.vault-ep-hdr')?.textContent || '',
    label: el.getAttribute('aria-label'),
    id: el.dataset.msg,
    quality: el.dataset.quality,
  })));
  check('source and HDR name the exact variant', facts[0].source === 'WEB-DL' &&
    facts[0].hdr === 'HDR' && facts[0].label.includes('1080p, WEB-DL, HDR'), JSON.stringify(facts[0]));
  check('unknown metadata is omitted and Blu-ray is canonical',
    !facts[1].source && !facts[1].hdr && facts[2].source === 'Blu-ray' && !facts[2].hdr &&
    !facts[3].source && !facts[3].hdr, JSON.stringify(facts.slice(1)));
  // An episode the channel posted twice is one episode with a count behind it,
  // and the count opens: a number nobody can check is a number to trust.
  const copies = await page.$eval('.vault-ep-copies', (el) => ({
    text: el.textContent.trim(), expanded: el.getAttribute('aria-expanded'),
    listHidden: document.getElementById(el.getAttribute('aria-controls'))?.hidden,
  })).catch(() => null);
  check('a reposted episode carries its copy count', copies && /2 copies/.test(copies.text), JSON.stringify(copies));
  check('the copies start closed', copies && copies.expanded === 'false' && copies.listHidden === true, JSON.stringify(copies));
  if (copies) {
    await page.click('.vault-ep-copies');
    const opened = await page.$eval('.vault-ep-copies', (el) => ({
      expanded: el.getAttribute('aria-expanded'),
      listHidden: document.getElementById(el.getAttribute('aria-controls'))?.hidden,
      ids: [...document.getElementById(el.getAttribute('aria-controls')).querySelectorAll('.vault-ep-copy')].map((b) => b.dataset.msg),
    }));
    check('the count opens the messages behind it', opened.expanded === 'true' && opened.listHidden === false && opened.ids.includes('512'), JSON.stringify(opened));
    await page.click('.vault-ep-copies');
  }

  // A subtitle posted beside one episode marks that episode and is counted once,
  // not once per language; the series with none says nothing.
  const subs = await page.evaluate(() => {
    const body = document.querySelector('#vault-body');
    const series = [...body.querySelectorAll('.vault-series')].map((section) => ({
      key: section.dataset.key,
      count: section.querySelector('.vault-sub-count')?.textContent.trim() || '',
      marked: [...section.querySelectorAll('.vault-episode-group')]
        .filter((group) => group.querySelector('.vault-sub'))
        .map((group) => ({ episode: group.querySelector('.vault-episode-number').textContent.trim(),
          chip: group.querySelector('.vault-sub').textContent.trim() })),
    }));
    return series;
  });
  const sniffer = subs.find((s) => s.key === 'the-sniffer');
  const dune = subs.find((s) => s.key === 'dune');
  const gift = subs.find((s) => s.key === 'the-gift');
  check('an episode with a subtitle is marked, and the series counts it once',
    sniffer && sniffer.marked.length === 1 && sniffer.marked[0].episode === 'E2' &&
    /1 episodes have a subtitle named in a file/.test(sniffer.count) && /ar, en/.test(sniffer.marked[0].chip),
    JSON.stringify(sniffer));
  // A file that names one episode of a two-episode post says which one it is.
  check('the count is episodes, not posts',
    gift && /^3 episodes have a subtitle named in a file$/.test(gift.count), JSON.stringify(gift && gift.count));
  check('a subtitle covering part of a post names the episode it covers',
    gift && gift.marked.length === 2 && gift.marked[0].chip === 'E2 only · ar', JSON.stringify(gift));
  // Two episodes of a three-episode post, each with its own language: the chip
  // pairs them rather than listing both languages against one episode.
  check('each covered episode is named with its own language',
    gift && gift.marked[1] && gift.marked[1].chip === 'E4 ar · E5 en', JSON.stringify(gift && gift.marked));
  check('a series with no subtitle says nothing about subtitles',
    dune && !dune.count && dune.marked.length === 0, JSON.stringify(dune));
  // The count is the episodes the Vault holds, not the files that mention one:
  // the fixture has a subtitle for an episode that was never posted.
  check('a subtitle for an episode the Vault does not hold is not counted',
    /1 episodes have a subtitle named in a file/.test(sniffer.count), JSON.stringify(sniffer.count));
  // Two Arabic files for one episode are one language, said once - and two
  // files claiming the same episode are a candidate, not a match, so the chip
  // says one word about it rather than a sentence.
  check('a language is named once, and two files make the claim possible',
    sniffer.marked[0].chip === 'Possible · ar, en', JSON.stringify(sniffer.marked[0].chip));

  const requests = () => page.evaluate(() => window.vaultFixtureRequests.slice());
  const beforePreview = await requests();
  await page.setViewport({ width: 360, height: 760 });
  const rtl = await page.evaluate(() => {
    const dir = document.documentElement.dir;
    const language = LANG;
    document.documentElement.dir = 'rtl';
    LANG = 'ar';
    renderVault(vaultState.data);
    const body = document.querySelector('#vault-body');
    const button = body.querySelector('.vault-ep');
    const tags = button.querySelectorAll('.vault-ep-source, .vault-ep-hdr');
    const bounds = button.getBoundingClientRect();
    const fits = tags.length === 2 && [...tags].every(el => {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.left >= bounds.left && rect.right <= bounds.right;
    });
    // The two counts in this row are read as numbers, and Arabic counts by the
    // number in front: two copies are a dual, and the hole in the season is a
    // word rather than an English "missing" left in place.
    const result = { fits, label: button.getAttribute('aria-label'),
      fitsStudio: body.scrollWidth <= body.clientWidth + 1, id: button.dataset.msg, quality: button.dataset.quality,
      copies: body.querySelector('.vault-ep-copies')?.textContent.trim() || '',
      missing: [...body.querySelectorAll('.vault-missing')].map((el) => el.textContent.trim()) };
    LANG = language;
    document.documentElement.dir = dir;
    renderVault(vaultState.data);
    return result;
  });
  await page.setViewport({ width: 1200, height: 800 });
  check('metadata fits compact RTL and keeps the download identity', rtl.fits && rtl.fitsStudio &&
    rtl.id === facts[0].id && rtl.quality === facts[0].quality && rtl.label.includes('WEB-DL, HDR'), JSON.stringify(rtl));
  check('Arabic counts the copies and names the hole in the season', rtl.copies === 'نسختان' &&
    rtl.missing.length === 1 && /^E3 \S/.test(rtl.missing[0]) && !/missing/.test(rtl.missing[0]),
    JSON.stringify({ copies: rtl.copies, missing: rtl.missing }));
  check('metadata requires no extra Vault or download requests', beforePreview.join() === '/api/vault,/api/downloads' &&
    (await requests()).join() === beforePreview.join(), JSON.stringify(await requests()));

  // Queue the first episode at 1080p.
  const target = await page.$('.vault-ep[data-quality="1080p"]');
  if (target) await target.click();
  await sleep(600);

  const rows = await page.$$eval('.download-row', (els) => els.map((e) => ({ state: e.dataset.state, name: e.querySelector('.download-name').textContent.trim() })));
  check('queueing an episode puts a row in the download list', rows.length === 1, JSON.stringify(rows));
  check('the row names the episode and its quality', rows.length === 1 && /The Sniffer/.test(rows[0].name) && /1080p/.test(rows[0].name), rows[0] && rows[0].name);

  // Pause it: the row must say paused and offer Resume.
  const pause = await page.$('.download-row [data-act="pause"]');
  if (pause) await pause.click();
  await sleep(500);
  const after = await page.$$eval('.download-row', (els) => els.map((e) => e.dataset.state));
  check('pausing a download is reflected in the list', after[0] === 'paused', JSON.stringify(after));
  const resumeVisible = await page.$eval('.download-row [data-act="resume"]', (el) => !el.hidden).catch(() => false);
  check('a paused row offers resume', resumeVisible);

  const shotDir = process.env.SHOT_DIR || '/downloads';
  await page.screenshot({ path: `${shotDir}/vault.png` });
  check('no page errors', errors.length === 0, errors.join(' | '));

  await browser.close();
  let failed = 0;
  for (const r of results) { if (!r.ok) failed++; console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  [' + r.detail + ']' : ''}`); }
  console.log(`${results.length - failed}/${results.length} passed (vault)`);
  process.exit(failed ? 1 : 0);
})();
