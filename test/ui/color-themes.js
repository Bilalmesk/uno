const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');
const { overflow } = require('./overflow');

function luminance(css) {
  const values = css.match(/[0-9.]+/g).slice(0, 3).map(x => {
    const y = Number(x) / 255;
    return y <= 0.04045 ? y / 12.92 : ((y + 0.055) / 1.055) ** 2.4;
  });
  return values[0] * .2126 + values[1] * .7152 + values[2] * .0722;
}
function contrast(a, b) {
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (values[0] + .05) / (values[1] + .05);
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 360, height: 560 });
    await page.evaluateOnNewDocument(() => {
      localStorage.setItem('uno-lang', 'ar');
      if (!localStorage.getItem('uno-theme')) localStorage.setItem('uno-theme', 'graphite');
    });
    const url = process.argv[2] || 'http://127.0.0.1:8908/#peer=user:1';
    await page.goto(url, {waitUntil: 'networkidle2'});
    assert.equal(await page.$eval('html', el => el.dataset.theme), 'graphite');
    const baseColors = new Set();
    for (const [theme, label, scheme] of [
      ['parchment', 'ورق دافئ', 'light'],
      ['tideline', 'أزرق البحر', 'dark'],
      ['fern', 'أخضر السرخس', 'dark'],
      ['uno-mint', 'نعناع أونو', 'dark'],
      ['cinema', 'سينما', 'dark'],
    ]) {
      // Reading view below 900 hides the sidebar and the gear on it: go back to
      // the list first, then open Settings, which is the path a person takes.
      if (await page.evaluate(() => {
        const gear = document.querySelector('#btn-settings');
        return !!gear && gear.getBoundingClientRect().width === 0;
      })) {
        await page.click('#chat-back');
        await page.waitForFunction(() => !document.querySelector('#app').classList.contains('reading'));
      }
      await page.click('#btn-settings');
      await page.waitForSelector('#settings[open]');
      assert.equal(await page.$eval('#theme option[value="' + theme + '"]', el => el.textContent.trim()), label);
      assert.deepEqual(await page.select('#theme', theme), [theme]);
      assert.equal(await page.$eval('html', el => getComputedStyle(el).colorScheme), scheme);
      const settings = await overflow(page, '#settings');
      assert.equal(settings.horizontal, false, JSON.stringify(settings));
      await page.reload({waitUntil: 'networkidle2'});
      assert.equal(await page.$eval('html', el => el.dataset.theme), theme);
      assert.equal(await page.$eval('html', el => el.dir), 'rtl');
      assert.equal(await page.$eval('#theme', el => el.value), theme);
      const pairs = await page.evaluate(() => {
        const pairs = [];
        function check(label, fg, bg) {
          if (bg.backgroundImage !== 'none') {
            for (const stop of bg.backgroundImage.match(/rgb\([^)]*\)/g) || []) pairs.push([label, fg.color, stop]);
          } else pairs.push([label, fg.color, bg.backgroundColor]);
        }
        const style = selector => getComputedStyle(document.querySelector(selector));
        check('settings text', style('#settings'), style('#settings'));
        check('chat text', style('.msg:not(.out) .bubble'), style('.msg:not(.out) .bubble'));
        check('sent text', style('.msg.out .bubble'), style('.msg.out .bubble'));
        check('send control', style('.send'), style('.send'));
        const badge = document.querySelector('.badge') ?? document.createElement('span');
        if (!badge.isConnected) {
          badge.className = 'badge';
          document.body.append(badge);
        }
        check('unread badge', getComputedStyle(badge), getComputedStyle(badge));
        const bubble = document.querySelector('.msg.out .bubble');
        const link = document.createElement('a');
        link.href = '#local-fixture';
        bubble.append(link);
        check('sent link', getComputedStyle(link), getComputedStyle(bubble));
        const base = getComputedStyle(document.body).backgroundColor;
        return { pairs, base };
      });
      baseColors.add(pairs.base);
      assert.ok(pairs.pairs.length >= 6);
      for (const [label, fg, bg] of pairs.pairs) {
        const ratio = contrast(fg, bg);
        assert.ok(ratio >= 4.5, theme + ' ' + label + ': ' + ratio.toFixed(2));
        console.log(theme + ' ' + label + ': ' + ratio.toFixed(2) + ':1');
      }
    }
    assert.equal(baseColors.size, 5);
    const current = () => page.$eval('html', el => el.dataset.theme);
    const system = value => page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value }]);
    await page.select('#theme', 'telegram-dark');
    await page.reload({ waitUntil: 'networkidle2' });
    assert.equal(await current(), 'telegram-dark', 'a manual selection is never migrated as an old default');
    await page.select('#auto-theme', 'system');
    await page.select('#day-theme', 'parchment');
    await page.select('#night-theme', 'oled');
    await system('light');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'parchment');
    await system('dark');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'oled');
    assert.equal(await page.evaluate(() => localStorage.getItem('uno-theme')), 'telegram-dark');
    await page.select('#auto-theme', 'schedule');
    const results = await page.evaluate(() => {
      const at = (hour, minute, from = '20:00', to = '07:00') =>
        isThemeNight(new Date(2025, 0, 1, hour, minute), from, to);
      return [at(19, 59), at(20, 0), at(0, 0), at(6, 59), at(7, 0),
        at(9, 0, '08:00', '11:00'), at(11, 0, '08:00', '11:00'), at(12, 0, '08:00', '08:00')];
    });
    assert.deepEqual(results, [false, true, true, true, false, true, false, false]);
    await page.evaluate(() => {
      const field = document.querySelector('#night-end');
      field.value = '20:00';
      field.dispatchEvent(new Event('change'));
    });
    await page.reload({ waitUntil: 'networkidle2' });
    assert.equal(await current(), 'parchment');
    assert.equal(await page.$eval('#night-end', el => el.value), '20:00');
    await page.select('#auto-theme', 'off');
    assert.equal(await current(), 'telegram-dark', 'turning off the schedule restores the manual choice');
    await page.close();
    console.log('Theme choices persist; all five palettes and labels are distinct and available in Arabic.');
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
