// A module the page builds through a factory asks for things by name:
//
//   window.createTranslate = function createTranslate(deps) {
//     const captureScope = deps.captureScope;
//
// and the page answers them in one object literal:
//
//   translator = window.createTranslate({ t, toast, profileKey, api });
//
// Nothing checks that the two lists agree. When they do not, the module is
// unsatisfiable at the only place it is built, and the failure looks like a
// feature that does nothing: a menu entry that produces no request. The module's
// own tests cannot see it, because a module test builds the module itself with
// its own deps - a test that supplies what production does not.
//
// This reads the two files and compares the lists. It is a source check, like
// arabic-strings.js: no browser, no fixture, a few hundred milliseconds.
//
//   node test/ui/factory-deps.js
const fs = require('fs');
const path = require('path');

const DIR = path.resolve(__dirname, '..', '..', 'web', 'static');
const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });

const app = fs.readFileSync(path.join(DIR, 'app.js'), 'utf8');
const modules = fs.readdirSync(DIR)
  .filter((name) => name.endsWith('.js') && name !== 'app.js')
  .map((name) => ({ name, source: fs.readFileSync(path.join(DIR, name), 'utf8') }));

// The factories the page can build. A file that defines none is not part of this
// question - tray-menu.js and updates.js are pages of their own.
const factories = [];
for (const file of modules) {
  const declared = /window\.(create[A-Za-z0-9_]+)\s*=\s*function\s+[A-Za-z0-9_]*\s*\(\s*([A-Za-z0-9_]+)\s*\)/.exec(file.source);
  if (!declared) continue;
  const [, factory, param] = declared;
  // Every `param.name` the module reads. Over-collecting is safe: the check then
  // demands a key that may not be needed, which shows up as a red rather than as
  // a module that quietly cannot be built.
  const asked = new Set();
  const use = new RegExp(`\\b${param}\\.([A-Za-z0-9_]+)`, 'g');
  for (const match of file.source.matchAll(use)) asked.add(match[1]);
  // A module may also take its dependencies apart in one go:
  //   const { t, toast } = deps;
  // which is the same statement in another spelling, and a check that reads only
  // the dotted form would call that module satisfied with nothing at all.
  const destructured = new RegExp(`\\{([^}]*)\\}\\s*=\\s*${param}\\b`, 'g');
  for (const match of file.source.matchAll(destructured)) {
    for (const entry of match[1].split(',')) {
      const name = entry.split(':')[0].trim().replace(/^['"]|['"]$/g, '');
      if (name) asked.add(name);
    }
  }
  // A dependency the module guards with typeof/|| is optional: the module has a
  // path for its absence, so it is reported but not required.
  const optional = new Set();
  for (const name of asked) {
    const guard = new RegExp(`typeof\\s+${param}\\.${name}\\b|\\b${param}\\.${name}\\s*\\|\\||\\b${param}\\.${name}\\s*==`);
    if (guard.test(file.source)) optional.add(name);
  }
  factories.push({ factory, file: file.name, asked, optional });
}

check('the page has factories to check', factories.length > 0, factories.map((f) => f.factory).join(', '));

// The keys of the object literal a factory is called with, at the top level
// only: a nested object's keys are not dependencies of the module.
function suppliedKeys(factory, source) {
  const at = source.indexOf(`window.${factory}(`);
  if (at < 0) return null;
  const open = source.indexOf('{', at);
  if (open < 0) return null;
  // A call with no object literal - `window.createX(deps)` - cannot be checked
  // here and is reported rather than passed.
  const between = source.slice(at + `window.${factory}(`.length, open);
  if (between.trim()) return { opaque: between.trim() };
  const keys = new Set();
  let depth = 0;
  let current = '';
  let spread = false;
  for (let i = open; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '{' || ch === '(' || ch === '[') { depth += 1; if (depth === 1) continue; }
    else if (ch === '}' || ch === ')' || ch === ']') {
      depth -= 1;
      if (depth === 0) {
        const tail = current.trim();
        if (tail) keys.add(tail.split(':')[0].trim().replace(/^['"]|['"]$/g, ''));
        break;
      }
    }
    if (depth === 1 && ch === ',') {
      const entry = current.trim();
      if (entry) {
        if (entry.startsWith('...')) spread = true;
        else keys.add(entry.split(':')[0].trim().replace(/^['"]|['"]$/g, ''));
      }
      current = '';
      continue;
    }
    if (depth >= 1) current += ch;
  }
  return { keys, spread };
}

for (const factory of factories) {
  const supplied = suppliedKeys(factory.factory, app);
  const label = `${factory.factory} in ${factory.file}`;
  if (!supplied) {
    check(`${label} is built somewhere in the page`, false, 'no window.' + factory.factory + '(...) call in app.js');
    continue;
  }
  if (supplied.opaque) {
    check(`${label} is built with an object literal this check can read`, false,
      `the page passes ${supplied.opaque} instead of a literal`);
    continue;
  }
  const missing = [...factory.asked].filter((name) => !factory.optional.has(name) && !supplied.keys.has(name));
  const optionalMissing = [...factory.optional].filter((name) => !supplied.keys.has(name));
  check(`${label} is given every dependency it reads`, missing.length === 0 && !supplied.spread,
    missing.length
      ? `missing: ${missing.join(', ')} - the module cannot be built, so nothing it does can happen`
      : supplied.spread ? 'the call spreads an object, so its keys cannot be checked here' : `${supplied.keys.size} keys, ${factory.asked.size} read`);
  if (optionalMissing.length) {
    check(`${label} names the optional dependencies it does without`, true, optionalMissing.join(', '));
  }
}

let bad = 0;
for (const r of results) {
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  [' + r.detail + ']' : ''}`);
  if (!r.ok) bad++;
}
process.exit(bad ? 1 : 0);
