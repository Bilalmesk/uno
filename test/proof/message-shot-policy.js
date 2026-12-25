// Proof-only: exact page functions with isolated dummy message and protection
// responses. Inspect the input passed to the PNG renderer, not a user image.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('web/static/app.js', 'utf8');
const start = source.indexOf('function shotSpoilers(message)');
const end = source.indexOf('function bindSurfaceMenu()', start);
assert.ok(start > 0 && end > start);
const code = source.slice(start, end);
const captured = [];
const protectedQuote = { peer_key: 'channel:1', msg_id: 11, text: 'DUMMY-PROTECTED-QUOTE', noforwards: 'protected', entities: '[{"t":"spoiler","o":0,"l":21}]' };
const unverified = { peer_key: 'channel:1', msg_id: 17, text: 'DUMMY-UNKNOWN-TEXT', noforwards: 'unknown', media_kind: '', reply_to: 0 };
const allowed = { peer_key: 'channel:1', msg_id: 18, text: 'DUMMY-ALLOWED', noforwards: 'allowed', media_kind: '', reply_to: 11 };
const state = { active: 'channel:1', messages: [protectedQuote, unverified, allowed] };
const context = vm.createContext({
  state, t: x => x, peerOf: key => ({ title: key }), peerTitle: p => p.title,
  messageShot: { open: x => captured.push(x) },
  messageProtections: async (peer, list) => new Map(list.map(m => [m.msg_id, m.noforwards])),
  shotPhoto: async () => null,
});
vm.runInContext(code, context);
(async () => {
  await context.openMessageShot([unverified]);
  await context.openMessageShot([allowed]);
  const output = JSON.stringify(captured);
  console.log('SHOT_POLICY unknown_text=' + output.includes('DUMMY-UNKNOWN-TEXT') + ' quote=' + output.includes('DUMMY-PROTECTED-QUOTE') + ' preview_count=' + captured.length);
  assert.ok(output.includes('DUMMY-ALLOWED'), 'positive allowed item reached preview');
  assert.ok(!output.includes('DUMMY-UNKNOWN-TEXT') && !output.includes('DUMMY-PROTECTED-QUOTE'), 'SHOT_POLICY unverified/protected text reached export renderer');
})().catch(err => { console.error(err); process.exitCode = 1; });
