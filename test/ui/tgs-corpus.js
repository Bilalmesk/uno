// The .tgs corpus run: evidence, not a test.
//
// This is deliberately not part of run-all.sh and not part of the build. It
// downloads real Telegram stickers once, runs the renderer over them offline,
// and prints how many decoded, how many drew anything, and which unsupported
// feature each document hit, ranked. The files are hostile input: they are
// parsed, never executed, and the page is switched offline before the first one
// is handed over, so a document cannot reach the network.
//
//   node test/ui/tgs-corpus.js --fetch /tmp/uno-tgs-corpus
//   node test/ui/tgs-corpus.js /tmp/uno-tgs-corpus
//
// The deterministic fixtures in test/ui/tgs/ stay the tests. This script only
// says how the renderer does against documents nobody here wrote.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const puppeteer = require('puppeteer-core');

const SOURCE = 'jimmckeeth/TelegramStickerBrowser';
const PACKS = 8;
const PER_PACK = 3;

function fetchCorpus(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const tree = execFileSync('gh', ['api', `repos/${SOURCE}/git/trees/HEAD?recursive=1`], { encoding: 'utf8' });
  const paths = JSON.parse(tree).tree.map((t) => t.path).filter((p) => p.endsWith('.tgs'));
  const packs = new Map();
  for (const p of paths) {
    const pack = p.split('/')[1];
    if (!packs.has(pack)) packs.set(pack, []);
    packs.get(pack).push(p);
  }
  let taken = 0;
  for (const [pack, items] of [...packs.entries()].sort()) {
    if (taken >= PACKS * PER_PACK) break;
    for (const p of items.slice(0, PER_PACK)) {
      const out = path.join(dir, p.replace(/\//g, '__'));
      if (fs.existsSync(out)) continue;
      const url = `https://raw.githubusercontent.com/${SOURCE}/HEAD/${encodeURI(p)}`;
      execFileSync('curl', ['-sS', '-L', '--max-time', '30', '-o', out, url]);
      taken++;
    }
  }
  console.log(`fetched ${taken} new files into ${dir} from ${packs.size} packs`);
}

async function run(dir, page, outDir) {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.tgs')).sort();
  const rows = [];
  for (const name of files) {
    const b64 = fs.readFileSync(path.join(dir, name)).toString('base64');
    const row = await page.evaluate(async (data, wanted) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const canvas = document.createElement('canvas');
      let shot = null;
      try {
        const doc = await window.UnoLottie.load(bytes);
        const seen = new Set();
        let painted = false;
        let opaque = 0;
        let contradiction = false;
        let bestFrame = doc.ip;
        for (const frame of [doc.ip, (doc.ip + doc.op) / 2, doc.op - 1]) {
          const drawn = window.UnoLottie.draw(canvas, doc, frame);
          drawn.unsupported.forEach((u) => seen.add(u));
          painted = painted || drawn.painted;
          contradiction = contradiction || drawn.contradiction === true;
          const px = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
          let n = 0;
          for (let i = 3; i < px.length; i += 4) if (px[i] > 8) n++;
          if (n > opaque) { opaque = n; bestFrame = frame; }
        }
        if (wanted) {
          // The frame with the most coverage, so the picture shows what the
          // renderer actually draws rather than whichever frame came out empty.
          window.UnoLottie.draw(canvas, doc, bestFrame);
          const small = document.createElement('canvas');
          small.width = 256;
          small.height = 256;
          const sctx = small.getContext('2d');
          sctx.fillStyle = '#ffffff';
          sctx.fillRect(0, 0, 256, 256);
          sctx.drawImage(canvas, 0, 0, 256, 256);
          shot = small.toDataURL('image/png');
        }
        return { ok: true, layers: doc.layers.length, frames: doc.op - doc.ip, unsupported: [...seen], painted, opaque, contradiction, shot };
      } catch (err) {
        return { ok: false, error: String(err.sticker || err.message) };
      }
    }, b64, Boolean(outDir));
    if (outDir && row.shot) {
      const file = path.join(outDir, name.replace(/\.tgs$/, '') + '.png');
      fs.writeFileSync(file, Buffer.from(row.shot.split(',')[1], 'base64'));
    }
    rows.push({ name, ...row });
  }
  return rows;
}

// motion renders a document at the start, the middle and the end of its own
// timeline and counts how many pixels differ between them. A sticker that
// draws one frame and sits there is the same user-visible failure as a blank,
// so this is the number that says the animation is actually moving.
async function motion(dir, page, outDir) {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.tgs')).sort();
  const rows = [];
  for (const name of files) {
    const b64 = fs.readFileSync(path.join(dir, name)).toString('base64');
    const row = await page.evaluate(async (data, wanted) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const canvas = document.createElement('canvas');
      try {
        const doc = await window.UnoLottie.load(bytes);
        const frames = [doc.ip, (doc.ip + doc.op) / 2, doc.op - 1];
        const shots = [];
        const counts = [];
        for (const frame of frames) {
          window.UnoLottie.draw(canvas, doc, frame);
          const ctx = canvas.getContext('2d');
          const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
          let opaque = 0;
          for (let i = 3; i < px.length; i += 4) if (px[i] > 8) opaque++;
          counts.push(opaque);
          const small = document.createElement('canvas');
          small.width = 256;
          small.height = 256;
          const sctx = small.getContext('2d');
          sctx.fillStyle = '#ffffff';
          sctx.fillRect(0, 0, 256, 256);
          sctx.drawImage(canvas, 0, 0, 256, 256);
          const smallData = sctx.getImageData(0, 0, 256, 256).data;
          shots.push({ png: wanted ? small.toDataURL('image/png') : null, data: Array.from(smallData) });
        }
        const diff = (a, b) => {
          let n = 0;
          for (let i = 0; i < a.length; i += 4) {
            if (Math.abs(a[i] - b[i]) > 8 || Math.abs(a[i + 1] - b[i + 1]) > 8 || Math.abs(a[i + 2] - b[i + 2]) > 8) n++;
          }
          return n;
        };
        return {
          ok: true,
          frames: [doc.ip, (doc.ip + doc.op) / 2, doc.op - 1].map((f) => Math.round(f)),
          counts,
          startVsMid: diff(shots[0].data, shots[1].data),
          midVsEnd: diff(shots[1].data, shots[2].data),
          startVsEnd: diff(shots[0].data, shots[2].data),
          pngs: shots.map((s) => s.png),
        };
      } catch (err) {
        return { ok: false, error: String(err.sticker || err.message) };
      }
    }, b64, Boolean(outDir));
    if (outDir && row.ok) {
      const stem = name.replace(/\.tgs$/, '');
      ['start', 'mid', 'end'].forEach((label, index) => {
        if (!row.pngs[index]) return;
        fs.writeFileSync(path.join(outDir, `${stem}-${label}.png`), Buffer.from(row.pngs[index].split(',')[1], 'base64'));
      });
    }
    rows.push({ name, ...row });
  }
  let moved = 0;
  console.log('\nmotion, three frames per document (pixels differing, 256x256)');
  for (const r of rows) {
    if (!r.ok) {
      console.log(`  ${r.name.padEnd(44)} FAILED ${r.error}`);
      continue;
    }
    const differs = Math.max(r.startVsMid, r.midVsEnd, r.startVsEnd);
    if (differs > 0) moved++;
    console.log(`  ${r.name.padEnd(44)} frames ${r.frames.join('/')}  opaque ${r.counts.join('/')}  differs ${r.startVsMid}/${r.midVsEnd}/${r.startVsEnd}`);
  }
  console.log(`  documents whose pixels change across their timeline: ${moved} of ${rows.length}`);
  if (moved !== rows.filter((r) => r.ok).length) {
    throw new Error('a document draws but never moves: ' + rows.filter((r) => r.ok && Math.max(r.startVsMid, r.midVsEnd, r.startVsEnd) === 0).map((r) => r.name).join(', '));
  }
}

function histogram(rows) {
  const decoded = rows.filter((r) => r.ok);
  const drew = decoded.filter((r) => r.painted && r.opaque > 0);
  const blank = decoded.filter((r) => !r.painted || r.opaque === 0);
  const clean = decoded.filter((r) => r.painted && r.opaque > 0 && r.unsupported.length === 0);
  const features = new Map();
  for (const r of rows) for (const u of r.unsupported || []) features.set(u, (features.get(u) || 0) + 1);
  console.log(`\n${rows.length} documents`);
  console.log(`  decoded:            ${decoded.length}`);
  console.log(`  drew something:     ${drew.length}`);
  console.log(`  drew a blank canvas:${blank.length}   <- must be zero before this ships`);
  console.log(`  drew with nothing unsupported: ${clean.length}`);
  console.log('  unsupported features, by documents affected:');
  for (const [feature, count] of [...features.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`    ${String(count).padStart(3)}  ${feature}`);
  }
  for (const r of rows) {
    const state = !r.ok ? `FAILED ${r.error}` : r.painted && r.opaque > 0 ? `${r.unsupported.length ? 'held' : 'clean'}` : 'BLANK';
    console.log(`  ${r.name.padEnd(44)} ${state}${r.unsupported && r.unsupported.length ? '  ' + r.unsupported.join(', ') : ''}`);
  }
}

(async () => {
  const args = process.argv.slice(2);
  const outAt = args.indexOf('--out');
  const outDir = outAt >= 0 ? args[outAt + 1] : null;
  if (outDir) fs.mkdirSync(outDir, { recursive: true });
  const dir = args.find((a, i) => !a.startsWith('--') && i !== outAt + 1) || '/tmp/uno-tgs-corpus';
  if (args.includes('--fetch')) fetchCorpus(dir);
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const page = await browser.newPage();
    const external = [];
    page.on('request', (r) => {
      let host = '';
      try { host = new URL(r.url()).hostname; } catch { return; }
      if (host && host !== '127.0.0.1' && host !== 'localhost') external.push(r.url());
    });
    await page.goto(process.env.UNO_STUB || 'http://127.0.0.1:8901/');
    await page.addScriptTag({ url: '/lottie.js' });
    await page.setOfflineMode(true);
    if (args.includes('--motion')) {
      await motion(dir, page, outDir);
      console.log(`\nexternal requests attempted: ${external.length}`);
      return;
    }
    const rows = await run(dir, page, outDir);
    histogram(rows);
    console.log(`\nexternal requests attempted: ${external.length}`);
    // A document that paints nothing while naming nothing is this renderer's
    // own hole, not an unknown feature. It must never pass as a quiet blank.
    const contradictions = rows.filter((r) => r.contradiction);
    if (contradictions.length) {
      throw new Error('blank without a reason: ' + contradictions.map((r) => r.name).join(', '));
    }
  } finally {
    await browser.close();
  }
})();
