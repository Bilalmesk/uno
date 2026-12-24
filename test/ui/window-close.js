// An IPC recorder exercises Uno's real renderer, without decisions about an
// actual process. Native WebView2 and liveness tests are a separate gate.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');
const { overflow } = require('./overflow');
const base = process.argv[2];
const shot = process.env.UNO_CLOSE_SCREENSHOTS;
const token = 'de'.repeat(16), a = 'aa'.repeat(16), b = 'bb'.repeat(16), c = 'cc'.repeat(16), p = 'f1'.repeat(16);

async function run() {
  if (!base) throw Error('Pass the loopback Uno UI stub URL');
  const browser = await puppeteer.launch({executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--no-proxy-server']});
  try {
    const page = await browser.newPage();
    const issues = [];
    page.on('pageerror', e => issues.push(String(e)));
    await page.setViewport({width: 800, height: 590});
    const url = new URL(base);
    url.searchParams.set('t', token);
    await page.goto(url.toString(), {waitUntil: 'domcontentloaded'});
    assert.equal(await page.evaluate(() => Boolean(window.__unoNativeClose)), false, 'ordinary web build cannot expose the prompt');
    // Add a fake native bridge after ordinary app boot, so all other app I/O
    // still uses its usual HTTP fixture. The script and CSS themselves are real.
    await page.evaluate(() => {
      window.closeRecords = [];
      window.ipc = {postMessage: raw => {
        const request = JSON.parse(raw);
        if (request.path === '/__shell/close-dialog') closeRecords.push(request);
      }};
    });
    await page.addScriptTag({url: '/window-close.js'});
    await page.waitForFunction(() => !!window.__unoNativeClose);
    async function read() {
      const data = await page.evaluate(() => closeRecords.splice(0));
      for (const item of data) {
        assert.equal(item.token, token);
        assert.equal(item.method, 'POST');
        assert.equal(item.path, '/__shell/close-dialog');
      }
      return data.map(x => x.body);
    }
    // Keep in tray is the leading choice and Quit the trailing one: the same
    // order in the reading direction, so the mirror is asserted rather than
    // assumed. A stacked pair at a narrow width leads with its top.
    async function sides() {
      return page.evaluate(() => {
        const box = id => document.getElementById(id).getBoundingClientRect();
        const keep = box('window-close-keep'), quit = box('window-close-quit');
        const rtl = getComputedStyle(document.getElementById('window-close-confirm')).direction === 'rtl';
        const sameRow = Math.abs(keep.top - quit.top) < 4;
        return {
          rtl, sameRow,
          keep: {left: Math.round(keep.left), top: Math.round(keep.top)},
          quit: {left: Math.round(quit.left), top: Math.round(quit.top)},
          keepLeads: sameRow ? (rtl ? keep.left > quit.left : keep.left < quit.left) : keep.top < quit.top,
        };
      });
    }
    async function show(id) {
      await page.evaluate(id => window.__unoNativeClose.show(id), id);
      await page.waitForFunction(() => closeRecords.length > 0);
      assert.deepEqual(await read(), [{kind: 'presented', id}]);
    }
    async function focus() { return page.evaluate(() => document.activeElement.id); }
    async function isOpen() { return page.$eval('#window-close-confirm', d => d.open); }
    async function dismiss(id) { return page.evaluate(id => window.__unoNativeClose.dismiss(id), id); }

    await page.evaluate(() => {
      const control = document.createElement('button');
      control.id='prior-close-focus';
      document.body.append(control);
      control.focus();
    });
    assert.equal(await focus(), 'prior-close-focus');
    await page.evaluate(() => window.__unoNativeClose.show('invalid'));
    assert.equal(await isOpen(), false);
    await show(a);
    assert.equal(await isOpen(), true);
    // The handshake the native probe has to wait for: the panel is visible
    // before the page has told the host it presented, and a choice made in that
    // gap is refused. The attribute is that moment, observable from outside.
    assert.equal(await page.$eval('#window-close-confirm', d => d.dataset.presented), '1',
      'the panel did not mark itself presented');
    const enSides = await sides();
    assert.equal(enSides.rtl, false, 'the English prompt is not left to right');
    assert.ok(enSides.keepLeads, 'Keep in tray is not the leading choice in English: ' + JSON.stringify(enSides));
    assert.equal(await focus(), 'window-close-keep');
    assert.deepEqual(await page.$eval('#window-close-confirm', d =>
      [d.getAttribute('role'), d.lang, d.dir, d.matches(':modal'),
       document.getElementById(d.getAttribute('aria-labelledby')).textContent.trim(),
       d.getAttribute('aria-describedby').split(' ').every(id => document.getElementById(id)?.textContent.trim())]),
    ['alertdialog','en','ltr',true,'Close Uno?',true]);
    const cdp = await page.createCDPSession();
    const ax = await cdp.send('Accessibility.getFullAXTree');
    const announcement = ax.nodes.find(n => n.role?.value === 'alertdialog' && n.name?.value === 'Close Uno?');
    assert.ok(announcement?.description?.value.includes('Keep Uno in the tray'), 'accessibility tree exposes the decision');
    if (shot) await page.screenshot({path: shot + '/uno-close-en-dark.png'});

    await page.evaluate(b => {
      window.__unoNativeClose.show(b);
      window.__unoNativeClose.dismiss(b);
      document.querySelector('#window-close-quit').click(); // untrusted script
    }, b);
    assert.equal(await isOpen(), true);
    assert.deepEqual(await read(), []);
    await page.keyboard.press('Tab');
    assert.equal(await focus(), 'window-close-quit');
    await page.keyboard.press('Tab');
    assert.equal(await focus(), 'window-close-keep');
    await page.keyboard.down('Shift');
    await page.keyboard.press('Tab');
    await page.keyboard.up('Shift');
    assert.equal(await focus(), 'window-close-quit');
    await page.keyboard.press('Escape');
    await page.mouse.click(10, 10); // backdrop is not a decision
    assert.equal(await isOpen(), true);
    assert.deepEqual(await read(), []);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    assert.deepEqual(await read(), [{kind: 'answer', id: a, choice: 'quit'}]);
    await page.evaluate((a,b,p) => {
      window.__unoNativeClose.probe(b,p);
      window.__unoNativeClose.probe(a,'not-a-nonce');
      window.__unoNativeClose.probe(a,p);
    }, a,b,p);
    assert.deepEqual(await read(), [{kind: 'alive', id: a, nonce: p}]);
    await dismiss(a);
    assert.equal(await isOpen(), false);
    assert.equal(await page.$eval('#window-close-confirm', d => d.dataset.presented ?? null), null,
      'a dismissed panel still claims to be presented');
    assert.equal(await focus(), 'prior-close-focus');

    await page.setViewport({width: 320, height: 420});
    await page.emulateMediaFeatures([{name: 'forced-colors', value: 'active'}]);
    await page.evaluate(() => {
      document.documentElement.lang = 'ar';
      document.documentElement.dir = 'rtl';
      document.documentElement.dataset.theme = 'daylight';
    });
    await show(c);
    assert.equal(await focus(), 'window-close-keep');
    const layout = await page.$eval('#window-close-confirm', d => {
      const rc = d.getBoundingClientRect();
      return {rtl: getComputedStyle(d).direction === 'rtl', lang:d.lang, forced:matchMedia('(forced-colors: active)').matches,
        onScreen:rc.left >= 0 && rc.right <= innerWidth && rc.top >= 0 && rc.bottom <= innerHeight,
        hasArabic: /[\u0600-\u06ff]/.test(d.textContent)};
    });
    assert.deepEqual(layout, {rtl:true, lang:'ar', forced:true, onScreen:true, hasArabic:true});
    const arSides = await sides();
    assert.equal(arSides.rtl, true, 'the Arabic prompt is not right to left');
    assert.ok(arSides.keepLeads, 'Keep in tray is not the leading choice in Arabic: ' + JSON.stringify(arSides));
    // Two claims this used to make with scrollWidth, which does not grow when a
    // word runs out past the box's start edge - the right in Arabic: the prompt
    // fits, and nothing wrapped out of the keep button.
    const prompt = await overflow(page, '#window-close-confirm');
    assert.equal(prompt.horizontal, false, 'the Arabic prompt does not fit: ' + JSON.stringify(prompt));
    const keep = await overflow(page, '#window-close-keep');
    assert.equal(keep.horizontal, false, 'the Arabic keep button does not fit: ' + JSON.stringify(keep));
    if (shot) await page.screenshot({path: shot + '/uno-close-ar-high-contrast.png'});
    await dismiss(a);
    assert.equal(await isOpen(), true, 'an old dismissal cannot close the new prompt');
    await page.click('#window-close-keep');
    assert.deepEqual(await read(), [{kind:'answer', id:c, choice:'tray'}]);
    await dismiss(c);
    assert.equal(await isOpen(), false);
    // The host falls back to the native dialog when the renderer misses its
    // deadline, and a show for that same session can still be in flight. It must
    // not draw this panel over the dialog the person is looking at.
    await page.evaluate(b => window.__unoNativeClose.show(b), b);
    assert.equal(await isOpen(), false, 'a dismissed session cannot be drawn again');
    assert.deepEqual(await read(), []);
    assert.deepEqual(issues, []);
    console.log('Uno close modal: dark EN, 320px Arabic forced colors, leading/trailing order in both languages, name/description, Tab, Escape, both answers, stale/synthetic response and focus restoration');
  } finally { await browser.close(); }
}
run().catch(e => { console.error(e); process.exitCode = 1; });
