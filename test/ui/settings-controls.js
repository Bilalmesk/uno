// Every control in Settings has to do something. A switch that renders, moves
// when clicked and changes nothing is worse than a missing feature: it tells the
// reader their choice was taken. This reads the page's own source rather than a
// browser, so it cannot be fooled by a control that is merely present.
//
//   node test/ui/settings-controls.js
//
// Self-contained: no fixture, no port, no browser.
const fs = require('fs');
const path = require('path');

const STATIC = path.resolve(__dirname, '..', '..', 'web', 'static');
const html = fs.readFileSync(path.join(STATIC, 'index.html'), 'utf8');

// The settings dialog, from its comment to its closing tag.
const start = html.indexOf('<!-- Settings -->');
const end = html.indexOf('</dialog>', start);
const dialog = html.slice(start, end);

const ids = [...dialog.matchAll(/<(?:input|select|button|textarea)[^>]*\bid="([^"]+)"/g)].map((m) => m[1]);

// The tab buttons are wired by one delegated handler that reads tab.id, so the
// id itself never appears in the script. That is a real wiring, not an exception
// to the rule, and it is named here so it stays one.
const GENERIC = /^settings-tab-/;

// Comments and prose are not wiring. The old row passed if the id appeared
// anywhere in any script, so a control named in a comment - or in the very
// comment that explains it is not wired yet - counted as working. The one row
// guarding the whole Settings pane has to read code.
// Only whole comment lines, never a regex over the text: a comment stripper
// that guesses where a string ends eats live code, and this row would then fail
// for a reason of its own making. The page writes its comments on their own
// lines, which is what this drops.
const stripComments = (src) => src
  .split('\n')
  .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
  .join('\n');

const scripts = fs.readdirSync(STATIC)
  .filter((name) => name.endsWith('.js'))
  .map((name) => stripComments(fs.readFileSync(path.join(STATIC, name), 'utf8')));

const unwired = ids.filter((id) => !GENERIC.test(id) && !scripts.some((src) => src.includes(id)));

const problems = [];
// The tab exemption is only honest while the delegated handler is there: the
// buttons carry ids no script names, and one handler reads tab.id for all of
// them. If that handler goes, every tab id is unwired and this row must say so.
const tabButtons = ids.filter((id) => GENERIC.test(id));
const delegated = scripts.some((src) => src.includes('.settings-tab'));
if (tabButtons.length && !delegated) {
  problems.push(`${tabButtons.length} tab button(s) are exempt from this check but no delegated handler was found`);
}
if (!ids.length) problems.push('no controls were found in the Settings dialog');
if (unwired.length) problems.push(`${unwired.length} control(s) with nothing behind them: ${unwired.join(', ')}`);

if (problems.length) {
  console.error('FAIL settings controls:', problems.join(' | '));
  process.exit(1);
}
console.log(`PASS settings controls: ${ids.length} controls, every one wired ` +
  `(${ids.filter((id) => GENERIC.test(id)).length} through the tab handler).`);
