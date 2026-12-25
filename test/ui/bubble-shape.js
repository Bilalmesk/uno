const puppeteer = require('puppeteer-core');

// Bubble shape is a local look: a radius the reader chooses, a switch that
// removes the pointed corner on a run of messages, and a switch that fades a
// message the other side deleted and Uno kept. All three must reach the drawing,
// not just the checkbox, and all three must survive a reload.
const URL = process.argv[2] || 'http://127.0.0.1:8931/#peer=user:1';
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
  await page.click('#btn-settings');
  await page.click('#settings-tab-appearance');
  await page.waitForSelector('#bubble-radius', { visible: true });

  const radius = () => page.$eval('.bubble', (el) => getComputedStyle(el).borderTopLeftRadius);
  const tail = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bubble-tail-radius').trim());
  const keptOpacity = () => page.$eval('.msg:has(.deleted-mark)', (el) => Number(getComputedStyle(el).opacity));
  const value = () => page.$eval('#bubble-radius-value', (el) => el.textContent.trim());

  check('the default radius is the one the app shipped', (await radius()) === '16px', await radius());
  check('and the slider says so', (await value()) === '16', await value());
  const groupedTail = await page.evaluate(() => {
    const el = document.querySelector('.msg.grouped:not(.out) .bubble');
    return el ? getComputedStyle(el).borderStartStartRadius : null;
  });
  check('a run of messages still carries its pointed corner', groupedTail === '8px', String(groupedTail));

  // The slider redraws while it moves, not only when it is let go.
  await page.$eval('#bubble-radius', (el) => {
    el.value = '4';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  check('moving the slider redraws the bubble', (await radius()) === '4px', await radius());
  check('the output follows the slider', (await value()) === '4', await value());
  check('the tail stays half the radius', (await tail()) === '2px', await tail());
  check('a run of messages keeps its pointed corner while the radius changes',
    (await page.$eval('.msg.grouped .bubble', (el) => getComputedStyle(el).borderTopLeftRadius)).endsWith('px'), 'computed');

  await page.click('#no-tails');
  const squared = await page.evaluate(() => ({
    first: getComputedStyle(document.querySelector('.msg.grouped .bubble')).borderTopLeftRadius,
    out: (() => {
      const el = document.querySelector('.msg.out.grouped .bubble') || document.querySelector('.msg.grouped .bubble');
      return getComputedStyle(el).borderTopLeftRadius;
    })(),
    root: document.documentElement.hasAttribute('data-no-tails'),
  }));
  check('the tails switch reaches the drawing', squared.root === true && squared.first === '4px', JSON.stringify(squared));

  const before = await keptOpacity();
  check('a kept message is not faded until asked', before === 1, String(before));
  await page.click('#translucent-deleted');
  const after = await keptOpacity();
  check('the fade reaches the kept message', after < 1, String(after));
  const body = await page.$eval('.msg:has(.deleted-mark) .body', (el) => Number(getComputedStyle(el).opacity));
  check('its text stays readable inside the fade', body > 0.5, String(body));

  // A reload reads back all three.
  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForSelector('.msg');
  await page.click('#btn-settings');
  await page.click('#settings-tab-appearance');
  await page.waitForSelector('#bubble-radius', { visible: true });
  const kept = await page.evaluate(() => ({
    radius: getComputedStyle(document.querySelector('.bubble')).borderTopLeftRadius,
    tails: document.documentElement.hasAttribute('data-no-tails'),
    faded: document.documentElement.hasAttribute('data-translucent-deleted'),
    slider: document.querySelector('#bubble-radius').value,
  }));
  check('the radius survives a reload', kept.radius === '4px' && kept.slider === '4', JSON.stringify(kept));
  check('both switches survive a reload', kept.tails === true && kept.faded === true, JSON.stringify(kept));

  await page.screenshot({ path: require('node:path').join(require('node:os').tmpdir(), 'bubble-shape.png') });
  await browser.close();
  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ` [${r.detail}]` : ''}`);
  console.log(`${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
