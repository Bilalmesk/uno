const puppeteer = require('puppeteer-core');
const url = process.argv[2];
(async () => {
  const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--lang=en-US'] });
  const page = await browser.newPage();
  const shot = async (name, lang, width) => {
    await page.setViewport({ width, height: 820 });
    await page.evaluateOnNewDocument((l) => {
      try { localStorage.setItem('uno-lang', l); localStorage.setItem('uno-profile:primary:uno-lang', l); } catch (e) {}
    }, lang);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.evaluate((l) => { try { localStorage.setItem('uno-lang', l); } catch (e) {} }, lang);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#chatlist [data-peer="user:1"]', { timeout: 20000 });
    await page.click('#chatlist [data-peer="user:1"]');
    await page.waitForSelector('#composer', { visible: true });
    await new Promise((r) => setTimeout(r, 600));
    const row = await page.$('.composer');
    await row.screenshot({ path: '/downloads/' + name + '.png' });
    return page.evaluate(() => {
      const row = document.querySelector('.composer');
      const tools = [...row.querySelectorAll('.composer-tool, .send')].map((el) => {
        const r = el.getBoundingClientRect();
        return { id: el.id, w: Math.round(r.width), h: Math.round(r.height) };
      });
      return { dir: document.documentElement.dir, tools };
    });
  };
  const out = {};
  out.wide_en = await shot('composer-before-wide-en', 'en', 1120);
  out.wide_ar = await shot('composer-before-wide-ar', 'ar', 1120);
  out.narrow_en = await shot('composer-before-narrow-en', 'en', 620);
  // The two pickers, wide, English.
  await page.setViewport({ width: 1120, height: 820 });
  await page.click('#chatlist [data-peer="user:1"]').catch(() => {});
  await page.click('#btn-emoji');
  await new Promise((r) => setTimeout(r, 500));
  await page.screenshot({ path: '/downloads/composer-before-emoji-en.png' });
  out.emoji = await page.evaluate(() => {
    const pop = document.querySelector('#emoji-pop');
    const r = pop?.getBoundingClientRect();
    return { open: Boolean(pop && !pop.hidden), w: r && Math.round(r.width), h: r && Math.round(r.height),
      cells: pop ? pop.querySelectorAll('button, .emoji-cell').length : 0 };
  });
  await page.keyboard.press('Escape');
  await page.click('#btn-plus');
  await new Promise((r) => setTimeout(r, 500));
  await page.screenshot({ path: '/downloads/composer-before-attach-en.png' });
  out.attach = await page.evaluate(() => {
    const menu = document.querySelector('#attach-menu');
    const r = menu?.getBoundingClientRect();
    return { open: Boolean(menu && !menu.hidden), w: r && Math.round(r.width), h: r && Math.round(r.height),
      items: menu ? menu.querySelectorAll('button, [role="menuitem"]').length : 0 };
  });
  console.log(JSON.stringify(out, null, 1));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
