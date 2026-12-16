const puppeteer = require('puppeteer-core');

// Telegram says whether a bot's answer is a dialog or a passing notice. The
// dialog has to look like Telegram's: centered over a dimmed backdrop, an icon,
// the message, one button, Enter or Escape to close, and no timer. A notice
// stays a toast and never blocks the window.
const TARGET = process.argv[2] || 'http://127.0.0.1:8919/#peer=user:1';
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
  await page.goto(TARGET, { waitUntil: 'networkidle2' });
  await page.waitForSelector('.msg');

  // The page ignores an untrusted click on a bot button, which is a guard worth
  // keeping, so the harness presses with a real one.
  const press = async (text) => {
    const handle = await page.evaluateHandle((label) => {
      return [...document.querySelectorAll('.inline-key')].find((b) => b.textContent.includes(label)) || null;
    }, text);
    const element = handle.asElement();
    if (!element) throw new Error('no button matching ' + text);
    await element.click();
    await sleep(700);
  };
  // What the bot answers is set per press through a test route, so the shared
  // keyboard fixture keeps exactly the buttons the other harnesses assert.
  const answer = (message, alert) => page.evaluate(async (a) => {
    await fetch('/test/bot-answer', { method: 'POST', body: JSON.stringify(a) });
  }, { message, alert });

  const state = () => page.evaluate(() => {
    const dialog = document.querySelector('#alert-modal');
    const rect = dialog.open ? dialog.getBoundingClientRect() : null;
    return {
      open: dialog.open,
      modal: dialog.matches(':modal'),
      text: (document.querySelector('#alert-modal-text').textContent || '').trim(),
      button: (document.querySelector('#alert-modal-ok').textContent || '').trim(),
      focused: document.activeElement === document.querySelector('#alert-modal-ok'),
      icon: Boolean(document.querySelector('.alert-modal-icon svg')),
      center: rect ? [Math.round(rect.x + rect.width / 2), Math.round(rect.y + rect.height / 2)] : null,
      viewport: [innerWidth, innerHeight],
      toasts: document.querySelectorAll('.toast').length,
    };
  });

  // --- a notice Telegram did not mark as a dialog stays a toast
  await press('Choose');
  let s = await state();
  check('a plain answer shows a toast, not a dialog', !s.open && s.toasts > 0, JSON.stringify(s));

  // --- the answer Telegram marked as a dialog opens the dialog
  await answer('Claim expired <b>today</b>, press /bank or open https://example.invalid/bank and withdraw again.', true);
  await press('الرجوع');
  s = await state();
  check('an alert answer opens the dialog', s.open === true);
  check('it is modal, so the window behind it cannot be used', s.modal === true);
  check('it shows what the bot said', /Claim expired/.test(s.text), s.text);
  check('it has an icon', s.icon === true);
  check('it has one button', s.button === 'OK', s.button);
  check('the button is focused, so Enter works', s.focused === true);
  check('it sits in the middle of the window',
    Boolean(s.center) && Math.abs(s.center[0] - s.viewport[0] / 2) < 30 && Math.abs(s.center[1] - s.viewport[1] / 2) < 40,
    JSON.stringify(s.center) + ' vs ' + JSON.stringify(s.viewport));

  // --- bot text is text, never markup: a bot that could put a link in a dialog
  // could phish with it
  const literal = await page.evaluate(() => {
    const p = document.querySelector('#alert-modal-text');
    return {
      text: p.textContent,
      elements: p.childElementCount,
      anchors: p.querySelectorAll('a').length,
      html: p.innerHTML.slice(0, 200),
    };
  });
  check('a tag in the bot message is shown as characters, not markup',
    /<b>today<\/b>/.test(literal.text), literal.text);
  check('the dialog builds no element from it', literal.elements === 0 && literal.anchors === 0, JSON.stringify(literal));
  check('a url in the bot message is not turned into a link',
    /https:\/\/example\.invalid\/bank/.test(literal.text) && !/<a /.test(literal.html), literal.html);

  const toastLiteral = await page.evaluate(() => {
    const toast = [...document.querySelectorAll('.toast')].pop();
    if (!toast) return null;
    return { text: toast.textContent, elements: toast.childElementCount, anchors: toast.querySelectorAll('a').length };
  });
  check('a tag in a notice is shown as characters too',
    Boolean(toastLiteral) && /<b>details<\/b>/.test(toastLiteral.text) && toastLiteral.elements === 0 && toastLiteral.anchors === 0,
    JSON.stringify(toastLiteral));

  // --- no timer closes it
  await sleep(6000);
  s = await state();
  check('it is still there six seconds later', s.open === true);

  // --- Enter closes it
  await page.keyboard.press('Enter');
  await sleep(300);
  s = await state();
  check('Enter closes it', s.open === false);

  // --- Escape closes it, and nothing behind it reacts
  await press('الرجوع');
  s = await state();
  check('it opens again', s.open === true);
  const before = await page.evaluate(() => ({ search: !document.querySelector('#overlay').hidden, sel: document.body.classList.contains('selecting') }));
  await page.keyboard.press('Escape');
  await sleep(300);
  s = await state();
  const after = await page.evaluate(() => ({ search: !document.querySelector('#overlay').hidden, sel: document.body.classList.contains('selecting') }));
  check('Escape closes it', s.open === false);
  check('and Escape did nothing behind it', JSON.stringify(before) === JSON.stringify(after), JSON.stringify(after));

  // --- the button closes it too
  await press('الرجوع');
  s = await state();
  if (s.open) await page.click('#alert-modal-ok');
  await sleep(300);
  s = await state();
  check('OK closes it', s.open === false, JSON.stringify(s));

  // --- an alert with nothing to say still opens, rather than being lost
  await answer('', true);
  await press('الرجوع');
  s = await state();
  check('an alert with an empty body still opens the dialog', s.open === true, JSON.stringify(s));
  check('and it is empty rather than showing stale words', s.text === '', s.text);
  await page.keyboard.press('Escape');
  await sleep(200);

  // --- the shell's close prompt outranks an alert from a bot
  await answer('Claim expired <b>today</b>, press /bank and withdraw again.', true);
  await page.evaluate(() => window.__unoShellDialog(true));
  await press('الرجوع');
  s = await state();
  check('an alert that arrives while the shell prompt is up does not draw under it', s.open === false);
  await page.evaluate(() => window.__unoShellDialog(false));
  await sleep(300);
  s = await state();
  check('and it appears once the prompt is gone', s.open === true, JSON.stringify(s));
  check('with the message the bot sent', /Claim expired/.test(s.text), s.text);
  await page.keyboard.press('Escape');
  await sleep(200);

  // --- a prompt that arrives over an open alert dismisses it first
  await press('الرجوع');
  s = await state();
  check('the alert is open again', s.open === true);
  await page.evaluate(() => window.__unoShellDialog(true));
  await sleep(200);
  s = await state();
  check('the shell prompt dismisses an open alert instead of stacking on it', s.open === false);
  await page.evaluate(() => window.__unoShellDialog(false));
  await sleep(200);
  s = await state();
  check('nothing is left behind after the prompt', s.open === false);

  // --- two alerts behind the prompt are released in order, none overwritten
  await page.evaluate(() => window.__unoShellDialog(true));
  await answer('Claim expired, press /bank and withdraw again.', true);
  await press('الرجوع');
  await answer('Second alert from the bot.', true);
  await press('الرجوع');
  s = await state();
  check('neither held alert draws while the prompt is up', s.open === false, JSON.stringify(s));
  await page.evaluate(() => window.__unoShellDialog(false));
  await sleep(300);
  s = await state();
  check('the first held alert appears first', s.open === true && /Claim expired/.test(s.text), s.text);
  if (s.open) await page.click('#alert-modal-ok');
  await sleep(300);
  s = await state();
  check('the second follows it instead of being lost', s.open === true && /Second alert/.test(s.text), JSON.stringify(s));
  if (s.open) await page.click('#alert-modal-ok');
  await sleep(200);
  s = await state();
  check('and the queue is empty after that', s.open === false);

  await browser.close();
  let failed = 0;
  for (const r of results) { console.log((r.ok ? 'PASS  ' : 'FAIL  ') + r.name + (r.ok ? '' : '  -> ' + r.detail)); if (!r.ok) failed++; }
  console.log(`${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
