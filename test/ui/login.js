// Checks the login screens themselves: each state shows its own pane, and the
// two-step password step is a screen rather than an error message.
//
//   python3 test/ui/stub.py 8840 2fa &
//   node test/ui/login.js http://127.0.0.1:8840/
const puppeteer = require('puppeteer-core');

const URL = process.argv[2] || 'http://127.0.0.1:8840/';
const results = [];
const check = (name, ok, detail) => results.push({ name, ok, detail });

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--force-prefers-reduced-motion'],
    defaultViewport: { width: 1440, height: 900 },
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/avatar|404/.test(m.text())) errors.push(m.text()); });

  await page.goto(URL, { waitUntil: 'networkidle2' });
  await page.waitForSelector('#login:not([hidden])', { timeout: 8000 });

  const visible = await page.evaluate(() => {
    const panes = Array.from(document.querySelectorAll('#login .pane')).filter((p) => !p.hidden);
    return panes.map((p) => p.id);
  });
  check('exactly one login pane is on screen', visible.length === 1, visible.join(','));

  const state = await page.evaluate(async () => (await fetch('/api/state')).json());
  const expected = {
    unconfigured: 'form-api',
    need_phone: 'form-phone',
    need_code: 'form-code',
    need_password: 'form-password',
    need_signup: 'form-signup',
  }[state.state];
  check(`the ${state.state} state shows ${expected}`, visible[0] === expected, visible[0]);

  if (state.state === 'need_password') {
    const fieldType = await page.$eval('#form-password input[name="password"]', (el) => el.type).catch(() => null);
    const masked = fieldType === 'password';
    check('the password field is masked and present', masked, masked ? '' : `password input ${fieldType === null ? 'missing' : 'not masked'}`);
    const errorShown = await page.$eval('#login-error', (el) => !el.hidden).catch(() => false);
    check('no error is shown on the password screen', errorShown === false, String(errorShown));
  }

  if (state.state === 'need_code') {
    const channel = await page.$eval('#code-channel', (el) => el.textContent.trim());
    check('the code screen says where the code went', /SMS|app|call/i.test(channel), channel.slice(0, 60));
    const callShown = await page.$eval('#call-code', (el) => !el.hidden);
    check('the call option appears only when Telegram offers it', callShown === !!state.can_call, String(callShown));
  }

  if (state.state === 'need_password' && state.password_hint) {
    const hint = await page.$eval('#password-hint', (el) => (el.hidden ? '' : el.textContent));
    check('the two-step hint is shown when the account has one', hint.includes(state.password_hint), hint);
  }

  check('no uncaught page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  await page.screenshot({ path: '/tmp/ui-login-state.png' });
  await browser.close();

  let bad = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  [' + r.detail + ']' : ''}`);
    if (!r.ok) bad++;
  }
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error('HARNESS ERROR', e.message); process.exit(2); });
