// An Arabic reader should not meet an English sentence in the middle of the
// page. `t()` answers a missing key by returning the English it was given, so a
// string with no entry in the Arabic table is not an error anywhere: it simply
// arrives in the wrong language, in a menu title, a hover fact or a toast, where
// nobody looks for it.
//
// This reads the page's own source, not a browser: every t('...') key must have
// an entry in the table, wherever in app.js that table is extended. There are
// three blocks today - the literal and two Object.assign calls - and the check
// follows all of them, because reading only the first one is how a missing
// string stays missing.
//
//   node test/ui/arabic-strings.js
//
// Self-contained: no fixture, no port, no browser.
const fs = require('fs');
const path = require('path');

const SRC = path.resolve(__dirname, '..', '..', 'web', 'static', 'app.js');
const results = [];
const check = (name, ok, detail) => results.push({ name, ok, detail: detail || '' });

// A multiplier, not a word: Arabic readers see "1x" and "2x" exactly as English
// ones do, and translating it would be the wrong fix rather than a missing one.
const UNTRANSLATED_ON_PURPOSE = new Set(['1x']);

// Both region scans use a bare closing brace as the end of a function.
const normalizeLines = text => text.replace(/\r\n/g, '\n');
const source = normalizeLines(fs.readFileSync(SRC, 'utf8'));

// Every block that adds to the table: the literal and each Object.assign.
const blocks = [];
const literalAt = source.indexOf('const AR = {');
if (literalAt >= 0) {
  const end = source.indexOf('\n};', literalAt);
  blocks.push(source.slice(literalAt, end));
}
for (let at = source.indexOf('Object.assign(AR, {'); at >= 0; at = source.indexOf('Object.assign(AR, {', at + 1)) {
  const end = source.indexOf('\n});', at);
  blocks.push(source.slice(at, end));
}

const KEY = /'((?:[^'\\]|\\.)*)'\s*:/g;
const keys = new Set();
for (const block of blocks) {
  for (const m of block.matchAll(KEY)) keys.add(m[1].replace(/\\'/g, "'"));
}

const CALL = /\bt\('((?:[^'\\]|\\.)*)'\)/g;
const asked = new Set();
for (const m of source.matchAll(CALL)) asked.add(m[1].replace(/\\'/g, "'"));

check('the Arabic table was found and has entries', blocks.length >= 1 && keys.size > 100, `${blocks.length} block(s), ${keys.size} keys`);
check("the page's translated strings were found", asked.size > 100, `${asked.size} keys`);

const missing = [...asked].filter((k) => !keys.has(k) && !UNTRANSLATED_ON_PURPOSE.has(k)).sort();
check('every string the page translates has an Arabic entry', missing.length === 0,
  missing.length ? `${missing.length} missing: ${missing.join(' | ')}` : `${asked.size} checked`);

// A key mapped to nothing is the same failure one step later: the reader gets an
// empty label where the English would at least have said something.
const empty = [];
for (const block of blocks) {
  for (const m of block.matchAll(/'((?:[^'\\]|\\.)*)'\s*:\s*'((?:[^'\\]|\\.)*)'/g)) {
    if (m[2].trim() === '') empty.push(m[1]);
  }
}
check('no Arabic entry is empty', empty.length === 0, empty.join(' | '));

// The quote header is the one place the page writes the word itself instead of
// asking the table for it, and an Arabic reader met "You" there in English.
const bareYou = /[?:]\s*'You'\s*:|\|\|\s*'You'/.test(source);
check('the quote header and the self name ask the table for "You"', !bareYou,
  bareYou ? "a bare 'You' literal is still in the page" : '');

// Appended checks: the words the page writes directly into an element.
//
// t('...') is only half the story. A label assigned straight to textContent, an
// aria-label or a placeholder is never translated, and the table check above
// cannot see it because it only reads t() calls. The TMDB panel reached him that
// way: eight English strings in an Arabic interface, every one of them a literal
// with no t() around it.
//
// The first version of this scan only saw a literal that was the whole of
// `textContent = '...'`, and the boot screen walked past it: `setBootStep('
// Starting the core...')` is a helper, the chat-list banner picks between two
// literals with a ternary, and the settings status lines fall back with `||`.
// "Starting the core..." therefore sat in English in every Arabic window, at
// every launch, with this check green. So the scan now blanks out each t(...)
// span first and then reads every literal that is left in the shapes that reach
// an element, including backticked ones and the two display helpers.
const NOT_WORDS = new Set([
  '0:00',   // a clock, written the same in every language
  '✓✓',     // a read receipt
]);

// Everything between the opening paren of a t( and its matching close is the
// table's business, not this scan's.
function withoutTableCalls(line) {
  let out = '', i = 0;
  for (;;) {
    const at = line.slice(i).search(/(?<![A-Za-z0-9_$.])t\(/);
    if (at < 0) { out += line.slice(i); return out; }
    const start = i + at;
    out += line.slice(i, start);
    let j = start + 2, depth = 1;
    while (j < line.length && depth) {
      if (line[j] === '(') depth++;
      else if (line[j] === ')') depth--;
      j++;
    }
    out += 'TSPAN';
    i = j;
  }
}

// The shapes that put a word in front of a reader without asking the table.
// The first version of this scan knew only one of them, which is how the boot
// screen and the chat-list banner stayed English while the check was green. The
// three the original scan had - a quoted textContent, an aria-label and a
// placeholder in markup - are all still here: widening a guard must not narrow
// it, and the self-test below inserts one literal of each shape to prove it.
const DIRECT_SHAPES = [
  [/\.(?:textContent|innerText|placeholder|title)\s*=\s*(.*)$/, 'assignment'],
  [/(?<![A-Za-z0-9_$.])(?:setBootStep|showListBanner|showAttachmentTransfer|setStatus|statusLine)\s*\((.*)$/, 'helper'],
  [/(?:aria-label|placeholder|title)="([^"]{2,})"/, 'markup'],
];

function proseLiterals(line) {
  // A literal on the right of === is compared, not written into the element.
  const rest = withoutTableCalls(line).replace(/[!=]==\s*'(?:[^'\\]|\\.)*'/g, 'CMP');
  const out = [];
  for (const lm of rest.matchAll(/['"`]((?:(?!['"`]).)*)['"`]/g)) {
    const value = lm[1];
    if (!/^[A-Z]/.test(value)) continue;          // code values, ids and classes are lowercase
    if (/^[A-Z0-9 _-]+$/.test(value) && value.length < 4) continue; // initials and statuses
    if (/[.#][A-Za-z-]+\s*[{,)]|<|>|px\b|rgba?\(|https?:|viewBox|\$\{/.test(value)) continue;
    if (NOT_WORDS.has(value)) continue;
    out.push(value);
  }
  return out;
}

function untranslated(source) {
  const found = [];
  const lines = source.split('\n');
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n];
    if (line.trim().startsWith('//')) continue;
    for (const [shape, where] of DIRECT_SHAPES) {
      const m = shape.exec(line);
      if (!m) continue;
      for (const value of proseLiterals(m[0])) found.push(`${where} line ${n + 1}: ${value}`);
    }
  }
  return found;
}

const direct = untranslated(source);

check('every word the page writes into a label or a field asks the table',
  direct.length === 0,
  direct.length ? `${direct.length} not translated: ${direct.join(' | ')}` : 'none');

// A map whose values are handed to t() where they are used is invisible to the
// scan above: it reads t(messageMenuLabels[a]), never the words themselves. The
// message sheet reached an Arabic reader that way - "Pin" in English between two
// Arabic rows - while every check here passed.
const mapAt = source.indexOf('const messageMenuLabels = {');
const mapEnd = mapAt >= 0 ? source.indexOf('};', mapAt) : -1;
const mapped = [];
if (mapAt >= 0 && mapEnd > mapAt) {
  for (const m of source.slice(mapAt, mapEnd).matchAll(/:\s*'((?:[^'\\]|\\.)*)'/g)) mapped.push(m[1]);
}
check('the message sheet labels were found', mapped.length >= 5, `${mapped.length} labels`);
const unmapped = mapped.filter((k) => !keys.has(k));
check('every label the message sheet asks the table for has an Arabic entry', unmapped.length === 0,
  unmapped.length ? `${unmapped.length} missing: ${unmapped.join(' | ')}` : `${mapped.length} checked`);

// The guard's own test: one literal in every shape it claims to catch, and it
// has to name each one. A guard whose test covers only the shapes it was just
// widened for is how the aria-label case comes back.
const SHAPE_SAMPLES = [
  ['a quoted textContent', "x.textContent = 'Some English label';"],
  ['a backticked textContent', 'x.textContent = `Some English label`;'],
  ['an aria-label in markup', 'x.innerHTML = `<span aria-label="Some English label"></span>`;'],
  ['a placeholder in markup', "x.innerHTML = '<input placeholder=\"Some English label\">';"],
  ['a helper call', "setBootStep('Some English label');"],
  ['a ternary in an assignment', "x.textContent = cond ? 'Some English label' : 'Another English label';"],
  ['an || fallback', "x.textContent = err.message || 'Some English label';"],
];
const blind = SHAPE_SAMPLES.filter(([, snippet]) => untranslated(snippet).length === 0).map(([name]) => name);
check('the scan names a literal in every shape it claims to catch',
  blind.length === 0,
  blind.length ? `blind to: ${blind.join(', ')}` : `${SHAPE_SAMPLES.length} shapes`);

// Appended checks: interpolated English inside the vault region.
//
// The scan above reads literals that are whole words. It cannot see a sentence
// assembled around a value, and that is the shape the vault screens are written
// in: a template literal that puts a count, a size or a date into the middle of
// an English sentence. `x.textContent = \`Showing ${n} channels\`` is English in
// an Arabic window and every check above passes it, because there is no t() call
// to read and no quoted label to compare.
//
// The rule for the region is the one the rest of the page already follows: the
// sentence comes from the table, and only the value is interpolated. So a
// template literal inside a vault function may hold markup and ${...}
// expressions, and it may not hold English words of its own once the
// expressions and the tags are taken out.
const vaultFunctions = (text) => {
  const found = [];
  const lines = text.split('\n');
  for (let n = 0; n < lines.length; n++) {
    const sig = /^(?:async\s+)?function\s+([A-Za-z0-9_$]+)\s*\(/.exec(lines[n]) ||
      /^(?:const|let)\s+([A-Za-z0-9_$]+)\s*=\s*(?:async\s*)?\(/.exec(lines[n]);
    if (!sig || !/vault/i.test(sig[1])) continue;
    let end = n + 1;
    while (end < lines.length && lines[end] !== '}') end++;
    found.push({ name: sig[1], body: lines.slice(n, end + 1).join('\n') });
    n = end;
  }
  return found;
};

// Everything between ${ and its matching } is a value, not a word.
function withoutValues(text) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '$' && text[i + 1] === '{') {
      let depth = 1;
      i += 2;
      while (i < text.length && depth) {
        if (text[i] === '{') depth++;
        else if (text[i] === '}') depth--;
        i++;
      }
      i--;
      continue;
    }
    out += text[i];
  }
  return out;
}

function interpolatedEnglish(fn) {
  const found = [];
  for (const m of fn.body.matchAll(/`(?:[^`\\]|\\.)*`/gs)) {
    const prose = withoutValues(m[0])
      .replace(/<[^>]*>/g, ' ')
      // A URL or a path is not a sentence: /api/vault/stats?peer= is an address,
      // and its slashes and query mark are the reason it reads as words here.
      .split(/\s+/)
      .filter((token) => token && !/[/=?]/.test(token))
      .join(' ')
      .trim();
    if (/\b[A-Za-z]{2,}\b(?:[\s,.:;!?]+\b[A-Za-z]{2,}\b)+/.test(prose)) found.push(`${fn.name}: ${prose.slice(0, 80)}`);
  }
  return found;
}

const sample = ['function vaultA() {', '}', 'function other() {', '}', 'function vaultB() {', '}'];
check('Vault boundaries survive Windows and Unix checkouts', ['\r\n', '\n'].every(eol => {
  const regions = vaultFunctions(normalizeLines(sample.join(eol)));
  return regions.length === 2 && regions[0].body === 'function vaultA() {\n}' && regions[1].name === 'vaultB';
}));

const vaultFns = vaultFunctions(source);
check('the vault region was found', vaultFns.length >= 5, `${vaultFns.length} vault functions`);

const interpolated = vaultFns.flatMap(interpolatedEnglish);
check('no vault sentence is assembled in English around a value', interpolated.length === 0,
  interpolated.length ? `${interpolated.length} interpolated: ${interpolated.join(' | ')}` : `${vaultFns.length} functions checked`);

// The check's own test: the shape it claims to catch has to be caught, and the
// translated shape beside it has to pass, or a guard that matches everything
// would look green here while the region stayed English.
const VAULT_SAMPLES = [
  ['an interpolated sentence', 'function renderVaultThing() {\n  el.innerHTML = `<p>Showing ${n} channels</p>`;\n}', 1],
  ['a translated sentence with a value', "function renderVaultThing() {\n  el.innerHTML = `<p>${t('Showing {count} channels.').replace('{count}', n)}</p>`;\n}", 0],
  ['markup with no words of its own', 'function renderVaultThing() {\n  el.innerHTML = `<div class="vault-row"><span>${name}</span></div>`;\n}', 0],
];
const wrong = VAULT_SAMPLES.filter(([, snippet, want]) => interpolatedEnglish({ name: 'sample', body: snippet }).length !== want)
  .map(([name]) => name);
check('the interpolated scan catches a sentence and passes a translated one', wrong.length === 0,
  wrong.length ? `wrong on: ${wrong.join(', ')}` : `${VAULT_SAMPLES.length} samples`);

const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ` [${r.detail}]` : ''}`);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exitCode = 1;
