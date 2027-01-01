const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const puppeteer = require('puppeteer-core');

// A real two-second 32x16 h264 file, so the browser can report a size from it.
const CLIP =     'AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAMxbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAB9AA' +
    'AQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
    'AAAAAAAAAAAAAgAAAlt0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAB9AAAAAAAAAAAAAAAAAAAAAAAAEA' +
    'AAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAACAAAAAQAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAfQ' +
    'AAAAAAABAAAAAAHTbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAABAAAAAgABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUA' +
    'AAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABfm1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYA' +
    'AAAAAAAAAQAAAAx1cmwgAAAAAQAAAT5zdGJsAAAAvnN0c2QAAAAAAAAAAQAAAK5hdmMxAAAAAAAAAAEAAAAAAAAAAAAA' +
    'AAAAAAAAACAAEABIAAAASAAAAAAAAAABFUxhdmM2Mi4yOC4xMDMgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAANGF2Y0MB' +
    'ZAAK/+EAF2dkAAqs2UuwEQAAAwABAAADAAIPEiWWAQAGaOvjyyLA/fj4AAAAABBwYXNwAAAAAQAAAAEAAAAUYnRydAAA' +
    'AAAAAAssAAAAAAAAABhzdHRzAAAAAAAAAAEAAAACAABAAAAAABRzdHNzAAAAAAAAAAEAAAABAAAAHHN0c2MAAAAAAAAA' +
    'AQAAAAEAAAACAAAAAQAAABxzdHN6AAAAAAAAAAAAAAACAAACvwAAAAwAAAAUc3RjbwAAAAAAAAABAAADYQAAAGJ1ZHRh' +
    'AAAAWm1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAG1kaXJhcHBsAAAAAAAAAAAAAAAALWlsc3QAAAAlqXRvbwAAAB1kYXRh' +
    'AAAAAQAAAABMYXZmNjIuMTIuMTAzAAAACGZyZWUAAALTbWRhdAAAAp8GBf//m9xF6b3m2Ui3lizYINkj7u94MjY0IC0g' +
    'Y29yZSAxNjUgLSBILjI2NC9NUEVHLTQgQVZDIGNvZGVjIC0gQ29weWxlZnQgMjAwMy0yMDI1IC0gaHR0cDovL3d3dy52' +
    'aWRlb2xhbi5vcmcveDI2NC5odG1sIC0gb3B0aW9uczogY2FiYWM9MSByZWY9MyBkZWJsb2NrPTE6MDowIGFuYWx5c2U9' +
    'MHgzOjB4MTEzIG1lPWhleCBzdWJtZT03IHBzeT0xIHBzeV9yZD0xLjAwOjAuMDAgbWl4ZWRfcmVmPTEgbWVfcmFuZ2U9' +
    'MTYgY2hyb21hX21lPTEgdHJlbGxpcz0xIDh4OGRjdD0xIGNxbT0wIGRlYWR6b25lPTIxLDExIGZhc3RfcHNraXA9MSBj' +
    'aHJvbWFfcXBfb2Zmc2V0PS0yIHRocmVhZHM9MSBsb29rYWhlYWRfdGhyZWFkcz0xIHNsaWNlZF90aHJlYWRzPTAgbnI9' +
    'MCBkZWNpbWF0ZT0xIGludGVybGFjZWQ9MCBibHVyYXlfY29tcGF0PTAgY29uc3RyYWluZWRfaW50cmE9MCBiZnJhbWVz' +
    'PTMgYl9weXJhbWlkPTIgYl9hZGFwdD0xIGJfYmlhcz0wIGRpcmVjdD0xIHdlaWdodGI9MSBvcGVuX2dvcD0wIHdlaWdo' +
    'dHA9MiBrZXlpbnQ9MjUwIGtleWludF9taW49MSBzY2VuZWN1dD00MCBpbnRyYV9yZWZyZXNoPTAgcmNfbG9va2FoZWFk' +
    'PTQwIHJjPWNyZiBtYnRyZWU9MSBjcmY9MjMuMCBxY29tcD0wLjYwIHFwbWluPTAgcXBtYXg9NjkgcXBzdGVwPTQgaXBf' +
    'cmF0aW89MS40MCBhcT0xOjEuMDAAgAAAABhliIQAFv/+7lT+BTa7SV0wQMBb4KLdePkAAAAIQZohbEFf/tw=';

(async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'uno-video-'));
  const file = path.join(temp, 'clip.mp4');
  fs.writeFileSync(file, Buffer.from(CLIP, 'base64'));
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const page = await browser.newPage();
  const uploads = [];
  try {
    await page.setRequestInterception(true);
    page.on('request', async (request) => {
      if (new URL(request.url()).pathname !== '/api/upload') return request.continue();
      uploads.push(await request.fetchPostData());
      await request.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ message: null }),
      });
    });
    await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
    await page.waitForSelector('#btn-plus', { visible: true });

    // Telegram lays a video out from the size on its document attribute, and a
    // video without that attribute is stored as an animation. The page has to
    // send the size it measured, on both ways a file gets in.
    const measured = () => page.waitForFunction(() => {
      const video = document.querySelector('#attachment-preview video');
      return video && video.videoWidth > 0 && video.videoHeight > 0;
    });
    function assertVideoFields(body, how) {
      assert.match(body, /name="width"\r?\n\r?\n32\r?\n/, how + ' must send the measured width');
      assert.match(body, /name="height"\r?\n\r?\n16\r?\n/, how + ' must send the measured height');
      assert.match(body, /name="duration"\r?\n\r?\n2\r?\n/, how + ' must send the measured duration');
      assert.doesNotMatch(body, /name="audio"/, how + ' must not claim a video is audio');
    }

    // The attachment picker.
    const waiting = page.waitForFileChooser();
    if (!(await page.$eval('#attach-menu', el => !el.hidden))) await page.click('#btn-plus');
    await page.click('#btn-attach');
    await (await waiting).accept([file]);
    await page.waitForSelector('#attachment-review[open]');
    await measured();
    await page.click('#attachment-send');
    await page.waitForFunction(() => !document.querySelector('#attachment-review').open);
    assert.equal(uploads.length, 1, 'the picker must send one upload');
    assertVideoFields(uploads[0], 'the attachment picker');

    // Drag and drop, which must reach the same upload with the same facts.
    await page.evaluate((b64) => {
      const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
      const dropped = new File([bytes], 'clip.mp4', { type: 'video/mp4' });
      const data = new DataTransfer();
      data.items.add(dropped);
      const target = document.querySelector('.composer') || document.querySelector('#messages');
      const init = { bubbles: true, cancelable: true, dataTransfer: data };
      target.dispatchEvent(new DragEvent('dragover', init));
      target.dispatchEvent(new DragEvent('drop', init));
    }, CLIP);
    await page.waitForSelector('#attachment-review[open]');
    await measured();
    await page.click('#attachment-send');
    await page.waitForFunction(() => !document.querySelector('#attachment-review').open);
    assert.equal(uploads.length, 2, 'the drop must send one upload');
    assertVideoFields(uploads[1], 'drag and drop');
  } finally {
    await browser.close();
    fs.rmSync(temp, { recursive: true, force: true });
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
