const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    for (const lang of ['en', 'ar']) {
      const page = await browser.newPage();
      await page.setViewport({ width: lang === 'en' ? 1140 : 550, height: 820 });
      const text = '🏆 جدول المباريات هذا الأسبوع في المدينة\n\n• الأحد 12:30\n• الثلاثاء 3–2\nFinal score: 2–1';
      const base = { peer_key: 'user:1', sender_key: 'user:1', ts: 1700000000 };
      const messages = [
        { ...base, msg_id: 801, text, forward_key: 'channel:88', forward_name: 'نشرة المساء' },
        { ...base, msg_id: 802, forward_name: '<b>Guest</b> @sample', text: '🏆 GoldBlue',
          entities: JSON.stringify([{ t: 'bold', o: 3, l: 4 }, { t: 'italic', o: 7, l: 4 }, { t: 'underline', o: 3, l: 8 }]) },
        { ...base, msg_id: 803, text: 'Ordinary message' },
        { ...base, msg_id: 804, text: 'Missing source', forward_key: 'user:998', forward_name: 'User 998' },
        { ...base, msg_id: 805, text: '', media_kind: 'photo', media_json: '{}',
          forward_key: 'user:999', forward_name: 'Sample Author' },
      ];
      await page.evaluateOnNewDocument(({ lang, messages }) => {
        localStorage.setItem('uno-lang', lang);
        const fetchOriginal = window.fetch;
        window.fetch = (url, init) => new URL(url, location.href).pathname === '/api/messages'
          ? Promise.resolve(Response.json({ messages, peers: {} })) : fetchOriginal(url, init);
      }, { lang, messages });
      await page.goto(process.argv[2] + '#peer=user:1');
      await page.waitForSelector('#messages .msg[data-id="805"]');
      const result = await page.evaluate(() => {
        const row = id => document.querySelector('#messages .msg[data-id="' + id + '"]');
        const source = id => row(id).querySelector('.forward-origin');
        const body = row(801).querySelector('.body');
        const width = row(801).querySelector('.bubble').getBoundingClientRect();
        const line = s => {
          const range = document.createRange();
          const i = body.textContent.indexOf(s);
          range.setStart(body.firstChild, i);
          range.setEnd(body.firstChild, i + s.length);
          const { top, left, right } = range.getBoundingClientRect();
          return { top, left: left - width.left, right: width.right - right };
        };
        return {
          text: body.textContent, sun: line('• الأحد 12:30'), tue: line('• الثلاثاء 3–2'), end: line('Final score: 2–1'),
          channel: source(801)?.textContent, hidden: source(802)?.textContent,
          markup: !!source(802)?.querySelector('a,b,button'), ordinary: !!source(803),
          unknown: source(804)?.textContent, photo: source(805)?.textContent, empty: !row(805).querySelector('.body'),
          underline: row(802).querySelector('.body u')?.textContent,
          bold: row(802).querySelector('.body b')?.textContent, italic: row(802).querySelector('.body i')?.textContent,
        };
      });
      assert.equal(result.text, text);
      assert.ok(result.sun.top < result.tue.top && result.tue.top < result.end.top);
      assert.ok(result.sun.right < 20 && result.tue.right < 20 && result.end.left < 20, 'each line starts on its own reading side');
      assert.equal(result.underline, 'GoldBlue');
      assert.equal(result.bold, 'Gold');
      assert.equal(result.italic, 'Blue');
      assert.ok(result.channel.includes(lang === 'ar' ? 'أُعيد التوجيه من' : 'Forwarded from'));
      assert.ok(result.channel.includes('نشرة المساء'));
      assert.ok(result.hidden.includes('<b>Guest</b> @sample') && !result.markup);
      assert.equal(result.ordinary, false);
      assert.equal(result.unknown, lang === 'ar' ? 'رسالة مُعاد توجيهها' : 'Forwarded message');
      assert.ok(result.empty && result.photo.includes('Sample Author'));
      await page.evaluate(() => showDeletedPeer('user:999'));
      assert.equal(await page.$eval('.msg[data-id="805"] .forward-origin bdi', el => el.textContent),
        lang === 'ar' ? 'حساب محذوف' : 'Deleted Account');
      await page.close();
    }
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
