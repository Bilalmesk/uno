// Proof-only: execute the actual translation module with synthetic rows and
// minimal DOM semantics. This is a source-level model, not Chromium or Telegram.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
class Node {
  innerHTML = '';
  children = [];
  events = {};
  set textContent(value) { this.innerHTML = value; }
  get textContent() { return this.innerHTML; }
  append(...items) { this.children.push(...items); }
  after() {}
  remove() {}
  setAttribute() {}
  addEventListener(event, fn) { this.events[event] = fn; }
}
function row(original) {
  const body = new Node();
  body.innerHTML = original;
  return { isConnected: true, body, querySelector: () => body };
}
const posted = [];
const context = {
  window: {}, navigator: { language: 'en' },
  localStorage: { getItem: () => null, setItem() {} },
  document: { createElement: () => new Node() },
};
vm.runInNewContext(fs.readFileSync('web/static/translate.js', 'utf8'), context);
const t = context.window.createTranslate({
  t: x => x, toast() {}, profileKey: x => x,
  api: async (url, opts) => {
    const body = JSON.parse(opts.body);
    posted.push(body);
    return { texts: { '17': 'DUMMY-TRANSLATED' } };
  },
});
(async () => {
  const a = row('DUMMY-A-ORIGINAL');
  const b = row('DUMMY-B-ORIGINAL');
  await t.toggle({ peer_key: 'channel:1', msg_id: 17, text: 'DUMMY-A-ORIGINAL' }, a);
  assert.equal(a.body.innerHTML, 'DUMMY-TRANSLATED', 'positive translation');
  a.isConnected = false;
  await t.toggle({ peer_key: 'channel:2', msg_id: 17, text: 'DUMMY-B-ORIGINAL' }, b);
  console.log('TRANSLATE_SCOPE posted=' + posted.map(x => x.peer).join(',') + ' B=' + b.body.innerHTML);
  assert.notEqual(b.body.innerHTML, 'DUMMY-A-ORIGINAL', 'TRANSLATE_SCOPE original HTML crossed peer boundary');
  assert.equal(posted.length, 2, 'B must get its own translation request');
})().catch(err => { console.error(err); process.exitCode = 1; });
