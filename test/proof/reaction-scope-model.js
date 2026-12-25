// Proof only: run the exact current toggleReaction function in a synthetic
// state model, never a real Telegram session. Current baseline is expected to
// fail the four invariants. An independently fixed app.js must turn these
// green; the product writer must also exercise actual browser and event scope.
// Run from the repository root: node test/proof/reaction-scope-model.js
const assert = require('node:assert/strict');
const fs = require('node:fs');

const app = fs.readFileSync('web/static/app.js', 'utf8');
const start = app.indexOf('async function toggleReaction(');
const end = app.indexOf('function openReactionPicker(', start);
assert.ok(start >= 0 && end > start);
const source = app.slice(start, end);
const make = (peer, list = []) => ({ peer_key: peer, msg_id: 17, reactions: JSON.stringify(list) });
const failures = [];

function fixture(peer, list = []) {
  const state = { active: peer, messages: [make(peer, list)] };
  const requests = [];
  const toasts = [];
  let renders = 0;
  const api = (url, opts) => new Promise((resolve, reject) => {
    assert.equal(url, '/api/react');
    requests.push({ body: JSON.parse(opts.body), resolve, reject });
  });
  const fn = new Function('state', 'api', 'renderMessages', 'toast', source + '\nreturn toggleReaction;')(
    state, api, () => { renders++; }, (message, error) => toasts.push([message, error]),
  );
  return { state, requests, toasts, fn, get renders() { return renders; } };
}
function equals(label, got, want) {
  console.log(label, JSON.stringify(got));
  try { assert.deepEqual(got, want); } catch (err) { failures.push(label + ': ' + err.message); }
}
const list = f => JSON.parse(f.state.messages[0].reactions || '[]');

(async () => {
  const p = fixture('channel:1');
  let pending = p.fn(17, '👍', false);
  p.requests[0].resolve({});
  await pending;
  equals('REACTION_NORMAL', list(p), [{ emoji: '👍', count: 1, chosen: true }]);

  const a = fixture('channel:1');
  pending = a.fn(17, '👍', false);
  const localB = [{ emoji: '💡', count: 2, chosen: false }];
  a.state.active = 'channel:2';
  a.state.messages = [make('channel:2', localB)];
  a.requests[0].resolve({});
  await pending;
  assert.equal(a.requests[0].body.peer, 'channel:1');
  equals('REACTION_CROSS_PEER', list(a), localB);

  const b = fixture('channel:1');
  pending = b.fn(17, '👍', false);
  const live = [{ emoji: '👍', count: 2, chosen: true }];
  b.state.messages[0].reactions = JSON.stringify(live);
  b.requests[0].resolve({});
  await pending;
  equals('REACTION_AUTHORITATIVE', list(b), live);

  const c = fixture('channel:1');
  pending = c.fn(17, '👍', false);
  c.state.active = 'channel:2';
  c.requests[0].reject(new Error('DUMMY-OLD-ERROR'));
  await pending;
  equals('REACTION_STALE_TOAST', c.toasts, []);

  const d = fixture('channel:1');
  const first = d.fn(17, '👍', false);
  const second = d.fn(17, '👍', false);
  // If the repair serializes duplicate intents, there may be only one request.
  if (d.requests.length === 2) d.requests[1].resolve({});
  d.requests[0].resolve({});
  await Promise.all([first, second]);
  assert.ok(d.requests.every(r => r.body.emoji === '👍'));
  equals('REACTION_REPEAT_ADD', list(d), [{ emoji: '👍', count: 1, chosen: true }]);

  if (failures.length) {
    for (const failure of failures) console.error(failure);
    process.exitCode = 1;
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
