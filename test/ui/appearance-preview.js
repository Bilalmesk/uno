const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// Appearance has to show the thing before it applies it. The preview carries the
// real bubble class and the real theme tokens, so a theme, a message size or a
// message font chosen in this panel is drawn in the preview from the same rules
// the conversation uses - which is what these cases check, one setting at a time.

async function previewTimes(browser, base) {
  const results=[];
  const check=(name,ok,detail)=>{
    results.push({name,ok});
    console.log((ok?'ok ':'FAIL ')+name+' '+JSON.stringify(detail||''));
  };
  for(const lang of ['en','ar']) {
    const context=await browser.createBrowserContext();
    const page=await context.newPage();
    page.setDefaultTimeout(12000);
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    await page.evaluateOnNewDocument(lang=>localStorage.setItem('uno-lang',lang),lang);
    const route=base.split('#')[0]+'#peer=user:1';
    const openSettings=async()=>{
      await page.click('#btn-settings');
      await page.waitForSelector('#settings[open]');
      await page.click('#settings-tab-appearance');
      await page.waitForSelector('#appearance-preview-body .ap-time');
    };
    const closeSettings=()=>page.click('#settings-close');
    const read=()=>page.evaluate(()=>{
      const on=document.documentElement.hasAttribute('data-message-seconds');
      const options={hour:'2-digit',minute:'2-digit',...(on?{second:'2-digit'}:{})};
      const format=new Intl.DateTimeFormat(dateLocale(),options);
      const times=[new Date(2020,0,1,12,30,14),new Date(2020,0,1,12,31,52)];
      const preview=[...document.querySelectorAll('#appearance-preview-body .ap-time')].map(e=>e.textContent);
      const expected=times.map(d=>format.format(d));
      const shared=times.map(d=>timeOf(d.getTime()/1000));
      // A real message row from the local synthetic fixture, not user data.
      const row=[...document.querySelectorAll('#messages .msg[data-id]')].find(el=>
        el.querySelector('.meta') && state.messages.some(m=>String(m.msg_id)===el.dataset.id && Number.isFinite(m.ts)));
      const m=row && state.messages.find(m=>String(m.msg_id)===row.dataset.id);
      const actualClock=row?.querySelector('.meta')?.textContent||'';
      return {on,preview,expected,shared,actualClock,
        actualExpected:m?format.format(new Date(m.ts*1000)):'',
        locale:document.documentElement.lang,dir:document.documentElement.dir,
        focused:document.activeElement?.id||'',
        checked:document.querySelector('#message-seconds').checked,
        hidden:document.querySelector('#appearance-preview-body').getAttribute('aria-hidden')};
    });
    const correct=(r,on)=>r.on===on && r.checked===on && r.locale===lang &&
      r.dir===(lang==='ar'?'rtl':'ltr') && r.hidden==='true' &&
      JSON.stringify(r.preview)===JSON.stringify(r.expected) &&
      JSON.stringify(r.shared)===JSON.stringify(r.expected) &&
      !!r.actualExpected && r.actualClock.endsWith(r.actualExpected);
    try {
      await page.goto(route,{waitUntil:'networkidle2'});
      await page.waitForSelector('#messages .msg .meta');
      await openSettings();
      const before=await read();
      check(lang+' preview seconds off uses same localized formatter as chat',correct(before,false),before);
      // Inspect the same open Settings frame immediately after the native
      // checkbox click, not after closing or calling the preview manually.
      await page.click('#message-seconds');
      const on=await read();
      check(lang+' preview seconds on immediately matches chat formatter and focus',
        correct(on,true)&&on.focused==='message-seconds'&&JSON.stringify(on.preview)!==JSON.stringify(before.preview),on);
      await closeSettings();
      await openSettings();
      const reopened=await read();
      check(lang+' reopened appearance retains seconds and exact dummy times',correct(reopened,true)&&
        JSON.stringify(reopened.preview)===JSON.stringify(on.preview),reopened);
      await closeSettings();
      await page.reload({waitUntil:'networkidle2'});
      await page.waitForSelector('#messages .msg .meta');
      await openSettings();
      const reloaded=await read();
      check(lang+' persisted seconds after reload match preview and chat',correct(reloaded,true),reloaded);
      await page.click('#message-seconds');
      const off=await read();
      check(lang+' turning seconds off immediately restores original sample format and focus',
        correct(off,false)&&off.focused==='message-seconds'&&JSON.stringify(off.preview)===JSON.stringify(before.expected),off);
      check(lang+' no page errors',errors.length===0,errors);
      await closeSettings();
    } finally { await context.close(); }
  }
  assert.deepEqual(results.filter(x=>!x.ok),[],'appearance preview timestamp parity');
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    defaultViewport: { width: 1100, height: 900 },
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  try {
    await page.goto(process.argv[2] || 'http://127.0.0.1:8907/', { waitUntil: 'networkidle2' });
    await page.waitForSelector('#btn-settings', { visible: true });
    await page.click('#btn-settings');
    await page.waitForSelector('#settings[open]');
    await page.click('#settings-tab-appearance');
    await page.waitForSelector('#appearance-preview-body .bubble');

    const look = () => page.evaluate(() => {
      const bubble = document.querySelector('#appearance-preview-body .bubble');
      const body = document.querySelector('#appearance-preview-body');
      const figure = document.querySelector('#appearance-preview');
      const style = getComputedStyle(bubble);
      const panel = getComputedStyle(figure);
      return {
        bubbles: document.querySelectorAll('#appearance-preview-body .bubble').length,
        hidden: body.getAttribute('aria-hidden'),
        caption: document.querySelector('#appearance-preview figcaption').textContent.trim(),
        fontSize: parseFloat(style.fontSize),
        fontFamily: style.fontFamily,
        bubbleBg: style.backgroundColor,
        panelBg: panel.backgroundColor,
        text: bubble.textContent,
      };
    });

    const start = await look();
    assert.equal(start.bubbles, 2, 'the preview draws an incoming and an outgoing bubble: ' + JSON.stringify(start));
    assert.equal(start.hidden, 'true', 'the preview is a picture of the settings, not content a screen reader has to read twice');
    assert.match(start.caption, /preview/i, 'the preview says what it is: ' + start.caption);
    assert.match(start.text, /Sara/, 'the preview shows a message, not an empty box: ' + start.text);

    // Message size: the slider is the only thing that changes.
    await page.evaluate(() => {
      const slider = document.querySelector('#message-size');
      slider.value = '18';
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const bigger = await look();
    assert.equal(bigger.fontSize, 18, 'the preview follows the message size: ' + JSON.stringify(bigger));
    await page.evaluate(() => {
      const slider = document.querySelector('#message-size');
      slider.value = '15';
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    });

    // Message font.
    await page.select('#message-font', 'mono');
    const mono = await look();
    assert.match(mono.fontFamily, /mono/i, 'the preview follows the message font: ' + mono.fontFamily);
    await page.select('#message-font', 'system');

    // Theme: the panel and the bubble are drawn from the theme's own tokens, so
    // both change when the theme does.
    await page.select('#theme', 'parchment');
    const parchment = await look();
    assert.notEqual(parchment.bubbleBg, start.bubbleBg, 'the preview bubble follows the theme: ' + start.bubbleBg + ' -> ' + parchment.bubbleBg);
    assert.notEqual(parchment.panelBg, start.panelBg, 'the preview panel follows the theme too: ' + start.panelBg + ' -> ' + parchment.panelBg);
    await page.select('#theme', 'telegram-dark');

    // Nothing in the preview is a control: it is a picture, and a click on it
    // must not do anything.
    const clickable = await page.evaluate(() => {
      const body = document.querySelector('#appearance-preview-body');
      return { pointer: getComputedStyle(body).pointerEvents, controls: body.querySelectorAll('button, a, input, select').length };
    });
    assert.equal(clickable.controls, 0, 'the preview holds no controls: ' + JSON.stringify(clickable));
    assert.equal(clickable.pointer, 'none', 'the preview does not take the pointer: ' + JSON.stringify(clickable));

    assert.deepEqual(errors, [], 'no page errors: ' + errors.join(' | '));
    console.log('PASS appearance-preview: the preview follows the theme, the message size and the message font, and is a picture rather than a control');
    await page.close();
    await previewTimes(browser,process.argv[2] || 'http://127.0.0.1:8907/');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err.message); process.exit(1); });
