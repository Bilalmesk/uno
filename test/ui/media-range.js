// The stub is the media server in these harnesses, and the server the app
// actually ships answers byte ranges: a player seeks by asking for a range, and
// a file still arriving answers with the part it has and waits for the rest.
// Without ranges the stub cannot exercise either, which is why this check is
// here rather than folded into a cost harness.
//
// Usage: node test/ui/media-range.js [--url URL] [--present BYTES] [--hold MS]
//
// It reads the gate off the server's own `/__probe/clip`, so against the
// `app-stall` fixture it needs no arguments at all; `--present` and `--hold`
// stay for a server started with explicit values:
//
//   whole file:   python3 test/ui/stub.py 8094 app-media
//                 node test/ui/media-range.js --url http://127.0.0.1:8094/
//   a held tail:  python3 test/ui/stub.py 8094 app-stall
//                 node test/ui/media-range.js --url http://127.0.0.1:8094/
async function ask(url, range, timeoutMs) {
  const controller = new AbortController();
  const timer = timeoutMs ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetch(url, { headers: range ? { Range: range } : {}, signal: controller.signal });
    let length = -1, error = '';
    try {
      length = Buffer.from(await res.arrayBuffer()).length;
    } catch (err) {
      error = err.cause && err.cause.code ? err.cause.code : (err.name || 'body error');
    }
    return { status: res.status, range: res.headers.get('content-range'),
      accepts: res.headers.get('accept-ranges'), length, error };
  } catch (err) {
    return { status: 0, error: err.name || 'fetch error' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

(async () => {
  const args = process.argv.slice(2);
  const opt = { url: 'http://127.0.0.1:8094', present: 0, hold: 0 };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--url') opt.url = args[++i];
    else if (args[i] === '--present') opt.present = Number(args[++i]);
    else if (args[i] === '--hold') opt.hold = Number(args[++i]);
  }
  // Every other harness in this directory takes its URL as the first
  // positional argument, which is how run-all.sh passes it. This one used to
  // read only --url, so the line in the suite pointed at the default port and
  // the run failed with nothing listening there.
  if (args[0] && !args[0].startsWith('--')) opt.url = args[0];
  const failures = [];
  const check = (label, ok, detail) => {
    console.log((ok ? 'ok ' : 'FAIL ') + label + ' ' + JSON.stringify(detail === undefined ? '' : detail));
    if (!ok) failures.push(label);
  };
  const clip = opt.url.replace(/\/$/, '') + '/clip.mp4';
  // The gate the server is running with, read from the server rather than
  // passed in, so the check cannot drift from the fixture it is checking.
  if (!opt.present) {
    try {
      const probe = await fetch(opt.url.replace(/\/$/, '') + '/__probe/clip');
      if (probe.ok) {
        const gate = await probe.json();
        if (gate && gate.present && gate.total && gate.present < gate.total) opt.present = gate.present;
        if (gate && gate.hold_ms) opt.hold = gate.hold_ms;
      }
    } catch (err) { /* an older stub has no probe; --present still works */ }
  }

  // The whole file first: it settles what the total is, so this check works
  // against any clip the fixture is serving rather than one hard-coded size.
  const whole = await ask(clip, '', 0);
  const total = whole.status === 200 ? whole.length
    : Number((whole.range || '').split('/')[1] || 0);
  check('a plain request answers the file, or the part of it that exists',
    whole.status === 200 || whole.status === 206, { status: whole.status, length: whole.length });
  check('it says ranges are accepted', whole.accepts === 'bytes', whole.accepts);
  check('and the total is readable', total > 0, { total });
  if (!total) { console.error('failed: no total to check ranges against'); process.exit(1); }

  const present = opt.present && opt.present < total ? opt.present : total;
  const waitMs = Math.max(800, Math.min(3000, (opt.hold || 4000) - 500));

  const head = await ask(clip, 'bytes=0-99', 0);
  check('a range at the front answers 206 with its own slice',
    head.status === 206 && head.length === 100 && head.range === `bytes 0-99/${total}`,
    { status: head.status, length: head.length, range: head.range });

  const mid = await ask(clip, 'bytes=6000-', present > 6000 ? 0 : waitMs);
  if (present > 6000) {
    check('a range inside what is here answers the rest of it',
      mid.status === 206 && mid.length === present - 6000,
      { status: mid.status, length: mid.length, expected: present - 6000, range: mid.range });
  } else {
    check('a range past what is here answers honest headers and no body',
      mid.status === 206 && mid.range === `bytes 6000-${total - 1}/${total}` && mid.length === -1,
      { status: mid.status, range: mid.range, length: mid.length, error: mid.error });
  }

  if (present < total) {
    const tail = await ask(clip, `bytes=${present}-`, waitMs);
    check('the tail answers headers for the range it was asked for',
      tail.status === 206 && tail.range === `bytes ${present}-${total - 1}/${total}`,
      { status: tail.status, range: tail.range });
    check('and its body does not arrive while the file is unfinished', tail.length === -1,
      { length: tail.length, error: tail.error, waited_ms: waitMs });
  }

  if (failures.length) {
    console.error('failed: ' + failures.join(', '));
    process.exit(1);
  }
})().catch(err => { console.error(err); process.exit(1); });
