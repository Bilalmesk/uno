const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const puppeteer = require('puppeteer-core');

// One second of silence in a valid 8-bit mono WAV so the browser can read a
// real duration without any fixture download.
function wav(seconds) {
  const rate = 8000, samples = rate * seconds;
  const data = Buffer.alloc(samples, 128);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVE', 8);
  head.write('fmt ', 12); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate, 28);
  head.writeUInt16LE(1, 32); head.writeUInt16LE(8, 34);
  head.write('data', 36); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uno-audio-send-'));
  const song = path.join(dir, 'night-train.wav');
  const notes = path.join(dir, 'notes.txt');
  fs.writeFileSync(song, wav(1));
  fs.writeFileSync(notes, 'not an audio track');
  const labels = {
    en: { sendAudio: 'Send audio', reviewAudio: 'Review audio', reviewFile: 'Review attachment', sendFile: 'Send file' },
    ar: { sendAudio: 'إرسال الصوت', reviewAudio: 'مراجعة الصوت', reviewFile: 'مراجعة المرفق', sendFile: 'إرسال الملف' },
  };
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    for (const [lang, width, height] of [['en', 900, 700], ['ar', 360, 700]]) {
      const L = labels[lang];
      const context = await browser.createBrowserContext();
      try {
        const page = await context.newPage();
        await page.setViewport({ width, height });
        const errors = [];
        const uploads = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.evaluateOnNewDocument(lang => localStorage.setItem('uno-lang', lang), lang);
        await page.setRequestInterception(true);
        page.on('request', async req => {
          if (new URL(req.url()).pathname !== '/api/upload') return req.continue();
          uploads.push(await req.fetchPostData());
          return req.respond({ status: 200, contentType: 'application/json', body: '{"message":null}' });
        });
        await page.goto(process.argv[2] || 'http://127.0.0.1:8902/#peer=user:1', { waitUntil: 'networkidle2' });
        await page.waitForSelector('#btn-plus', { visible: true });
        await page.evaluate(() => {
          window.durationHelperCalls = 0;
          const original = window.attachmentObjectURL;
          window.attachmentObjectURL = (file) => {
            window.durationHelperCalls += 1;
            return original(file);
          };
        });
        await page.type('#composer', 'Keep my draft');

        // Music is an item in the plus menu now, and it is named by its label.
        await page.click('#btn-plus');
        await page.waitForSelector('#attach-menu:not([hidden])');
        const musicLabel = await page.$eval('#btn-audio', el => el.textContent.trim());
        assert.ok(lang === 'ar' ? musicLabel !== 'Music' : musicLabel === 'Music', 'the music item is labelled: ' + musicLabel);
        assert.equal(await page.$eval('#audio-file', el => el.getAttribute('accept')), 'audio/*');
        const layout = await page.$eval('#btn-audio', el => {
          const r = el.getBoundingClientRect();
          const svg = el.querySelector('svg');
          const drawing = svg?.getBBox(), glyph = svg?.getBoundingClientRect();
          return {
            inView: r.top >= 0 && r.bottom <= innerHeight && r.width > 0,
            size: [r.width, r.height],
            glyph: drawing && glyph ? [drawing.width * glyph.width / svg.viewBox.baseVal.width,
              drawing.height * glyph.height / svg.viewBox.baseVal.height] : null,
            box: glyph ? Math.round(glyph.width) : null,
            hidden: svg?.getAttribute('aria-hidden'),
          };
        });
        assert.equal(layout.inView, true, 'the music item sits inside the window');
        // The row is the chat menu's 35px row (see composer-menu-theme.js); the
        // floor here is that number, not a size of this menu's own.
        assert.ok(layout.size[1] >= 35, `music item hit target ${layout.size}`);
        // The box is the chat menu's 17px glyph box (see composer-menu-theme.js);
        // the drawn note inside it is smaller than the box by design, so the
        // floor below is the note's size, not the box's.
        assert.equal(layout.box, 17, `music glyph box ${layout.box}`);
        assert.ok(layout.glyph && layout.glyph[0] >= 12 && layout.glyph[1] >= 12, `music glyph ${layout.glyph}`);
        assert.equal(layout.hidden, 'true');
        await page.keyboard.press('Escape');

        const pick = async (selector, file) => {
          const waiting = page.waitForFileChooser();
          if (!(await page.$eval('#attach-menu', el => !el.hidden))) await page.click('#btn-plus');
          await page.click(selector);
          await (await waiting).accept([file]);
        };
        const sendDisabled = () => page.$eval('#attachment-send', el => el.disabled);

        // Selecting a track shows the audio review with a local duration and
        // uploads nothing until the user confirms.
        await pick('#btn-audio', song);
        await page.waitForSelector('#attachment-review[open]');
        assert.equal(uploads.length, 0, 'choosing an audio file never sends it');
        assert.equal(await page.$eval('#attachment-title', el => el.textContent), L.reviewAudio);
        assert.equal(await page.$eval('#attachment-filename', el => el.textContent), 'night-train.wav');
        assert.equal(await page.$eval('#attachment-send', el => el.textContent), L.sendAudio);
        assert.equal(await page.$eval('#attachment-caption', el => el.value), 'Keep my draft');
        assert.equal(await sendDisabled(), false);
        assert.ok(await page.$('#attachment-preview svg'), 'audio files keep the safe file tile');
        assert.ok(await page.evaluate(() => window.durationHelperCalls) >= 1, 'the duration probe gets its URL through the sanitizing helper');
        assert.equal(await page.evaluate(() => pendingAttachment?.duration), 1, 'the local track duration was read');

        // Cancelling preserves the draft and never uploads.
        await page.keyboard.press('Escape');
        await page.waitForSelector('#attachment-review[open]', { hidden: true });
        assert.equal(uploads.length, 0);
        assert.equal(await page.$eval('#composer', el => el.value), 'Keep my draft');

        // A non-audio file chosen through the audio button falls back to the
        // ordinary file review and upload.
        await pick('#btn-audio', notes);
        await page.waitForSelector('#attachment-review[open]');
        assert.equal(await page.$eval('#attachment-title', el => el.textContent), L.reviewFile);
        assert.equal(await page.$eval('#attachment-send', el => el.textContent), L.sendFile);
        await page.click('#attachment-send');
        await page.waitForSelector('#attachment-review[open]', { hidden: true });
        assert.equal(uploads.length, 1);
        assert.doesNotMatch(uploads[0], /name="audio"/);
        assert.match(uploads[0], /filename="notes\.txt"/);

        // Sending the track marks it as audio for Telegram and clears the draft.
        await page.$eval('#composer', el => { el.value = 'Keep my draft'; });
        await pick('#btn-audio', song);
        await page.waitForSelector('#attachment-review[open]');
        assert.equal(await page.$eval('#attachment-send', el => el.textContent), L.sendAudio);
        await page.click('#attachment-send');
        await page.waitForSelector('#attachment-review[open]', { hidden: true });
        assert.equal(uploads.length, 2);
        assert.match(uploads[1], /name="peer"\r?\n\r?\nuser:1/);
        assert.match(uploads[1], /name="caption"\r?\n\r?\nKeep my draft/);
        assert.match(uploads[1], /name="audio"\r?\n\r?\n1/);
        assert.match(uploads[1], /name="duration"\r?\n\r?\n1/);
        assert.match(uploads[1], /filename="night-train\.wav"/);
        assert.equal(await page.$eval('#composer', el => el.value), '', 'the sent draft clears');

        // Switching chats while the chooser is open refuses the stale pick.
        const stale = page.waitForFileChooser();
        await page.click('#btn-plus');
        await page.click('#btn-audio');
        const chooser = await stale;
        await page.evaluate(() => { void openPeer('user:2'); });
        await chooser.accept([song]);
        await page.waitForFunction(() =>
          document.querySelector('#toasts').textContent.includes(
            localStorage.getItem('uno-lang') === 'ar' ? 'تغيّرت المحادثة' : 'conversation changed'));
        assert.equal(await page.$eval('#attachment-review', el => el.open), false);
        assert.equal(uploads.length, 2, 'a pick from the previous chat never uploads');
        assert.deepEqual(errors, [], `no page errors in ${lang}`);
      } finally {
        await context.close();
      }
    }
    console.log('Audio send button: audio chooser, duration metadata, audio upload, fallback file review, stale pick refusal, and Arabic labels passed.');
  } finally {
    await browser.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch(err => { console.error(err); process.exitCode = 1; });

