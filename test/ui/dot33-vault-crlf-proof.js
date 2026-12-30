const fs = require('fs');
const cp = require('child_process');
const assert = require('assert/strict');
const file = 'web/static/app.js';
const guard = 'test/ui/arabic-strings.js';
const original = fs.readFileSync(file);
const current = fs.readFileSync(guard);
const old = cp.execFileSync('git', ['show', '18b66641c11a655b7a6db51d03ca9ce472da73ea:' + guard]);
const source = original.toString('utf8').replace(/\r\n/g, '\n');
const fixture = (name) => '\nfunction ' + name + '() {\n  const el = {}; const n = 12;\n  el.innerHTML = `<p>Showing ${n} dummy channels</p>`;\n}\n';
function run(name, contents, test, expected, match) {
  fs.writeFileSync(file, contents);
  fs.writeFileSync(guard, test);
  const r = cp.spawnSync(process.execPath, [guard], {encoding:'utf8'});
  console.log(name + ' exit=' + r.status + '\n' + r.stdout + (r.stderr || ''));
  assert.equal(r.error, undefined);
  assert.equal(r.status, expected, name);
  if (match) assert.match(r.stdout, match, name);
}
try {
  for (const [label, eol] of [['LF','\n'], ['CRLF','\r\n']]) {
    const lineEndings = s => s.replace(/\n/g, eol);
    run(label + ' original full page', lineEndings(source), current, 0);
    run(label + ' adjacent non-Vault function', lineEndings(source + '\nfunction dot33VaultBoundary() {\n}\n' + fixture('dot33OtherPanel')), current, 0);
    run(label + ' genuine Vault sentence', lineEndings(source + fixture('dot33VaultNegative')), current, 1, /FAIL no vault sentence is assembled in English around a value[^\n]*dot33VaultNegative/);
  }
  run('old scanner on full-page CRLF', source.replace(/\n/g,'\r\n'), old, 1, /FAIL/);
} finally {
  fs.writeFileSync(file, original);
  fs.writeFileSync(guard, current);
}
