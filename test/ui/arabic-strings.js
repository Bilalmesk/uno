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

const source = fs.readFileSync(SRC, 'utf8');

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
// This reads the source for those three shapes and fails on a literal that is
// not asking the table. A handful of values are not words and are listed
// instead of translated.
const NOT_WORDS = new Set([
  '0:00',   // a clock, written the same in every language
  '✓✓',     // a read receipt
  'Premium', // the product name Telegram uses
]);

const direct = [];
for (const [pattern, where] of [
  [/\.textContent\s*=\s*'((?:[^'\\]|\\.){2,})'/g, 'textContent'],
  [/aria-label="((?:[^"$]|\$\{[^}]*\}){2,})"/g, 'aria-label'],
  [/placeholder="([^"]{2,})"/g, 'placeholder'],
]) {
  for (const m of source.matchAll(pattern)) {
    const value = m[1];
    if (value.includes('${t(') || value.includes('${esc(t(')) continue;
    if (NOT_WORDS.has(value)) continue;
    direct.push(`${where}: ${value}`);
  }
}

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

const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ` [${r.detail}]` : ''}`);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exitCode = 1;
