// Checks that links inside a conversation are routed through the app and never
// loaded in the window.
//
//   python3 test/ui/stub.py 8844 app &
//   node test/ui/links.js http://127.0.0.1:8844/
const puppeteer = require('puppeteer-core');

const URL = process.argv[2] || 'http://127.0.0.1:8844/';
const results = [];
const check = (name, ok, detail) => results.push({ name, ok, detail });

const FORMS = [
  'https://t.me/durov',
  'https://telegram.me/durov',
  'https://telegram.dog/durov',
  'tg://resolve?domain=durov',
  'https://t.me/+AbCdEf123',
  'tg://joinchat?invite=AbCdEf123',
];

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--force-prefers-reduced-motion'],
    defaultViewport: { width: 1280, height: 800 },
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));

  await page.goto(URL, { waitUntil: 'networkidle2' });
  await page.waitForSelector('#app:not([hidden])', { timeout: 8000 });
  const startUrl = page.url();

  const baseline = await page.evaluate(async () => ((await (await fetch('/api/stats')).json()).links || []).length);
  for (const form of FORMS) {
    const handedOff = page.waitForResponse(r => r.url().endsWith('/api/open-link') &&
      JSON.parse(r.request().postData()).url === form, {timeout: 8000});
    await page.evaluate((href) => {
      const a = document.createElement('a');
      a.href = href;
      a.textContent = href;
      a.id = 'link-probe';
      document.querySelector('#messages').appendChild(a);
      // A history redraw can detach the probe between browser calls.
      a.click();
    }, form);
    await handedOff;
    check(`${form} stays inside the app`, page.url() === startUrl, page.url());
    await page.evaluate(() => { const a = document.querySelector('#link-probe'); if (a) a.remove(); });
  }

  const stats = await page.evaluate(async () => (await fetch('/api/stats')).json());
  check('every Telegram link was handed to the core', JSON.stringify((stats.links || []).slice(baseline)) === JSON.stringify(FORMS),
    JSON.stringify((stats.links || []).slice(baseline)));
  check('no uncaught page errors', errors.length === 0, errors.slice(0, 2).join(' | '));

  await browser.close();
  let bad = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  [' + r.detail + ']' : ''}`);
    if (!r.ok) bad++;
  }
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error('HARNESS ERROR', e.message); process.exit(2); });
