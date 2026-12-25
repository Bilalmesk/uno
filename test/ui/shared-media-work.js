// Work counter, not a timing benchmark. Run with node test/ui/shared-media-work.js.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

class Node {
  children = [];
  dataset = {};
  handlers = {};
  classList = { add() {} };
  addEventListener(type, fn) { this.handlers[type] = fn; }
  removeEventListener() {}
  setAttribute() {}
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  contains(node) { return this === node || this.children.some(child => child.contains(node)); }
  focus() { document.activeElement = this; }
}
class Observer {
  observe() {}
  disconnect() {}
}
let resize;
class ResizeObserver extends Observer {
  constructor(callback) { super(); resize = callback; }
}
const ids = ['chat', 'messages', 'chat-pane', 'shared-media', 'btn-shared-media',
  'shared-media-close', 'shared-media-results', 'viewer', 'player'];
const nodes = Object.fromEntries(ids.map(id => [id, new Node()]));
Object.assign(nodes.chat, { clientWidth: 1000 });
Object.assign(nodes.messages, { scrollHeight: 100, clientHeight: 100, scrollTop: 0 });
const tabs = ['photos', 'files', 'links'].map(tab => {
  const node = new Node();
  node.dataset.mediaTab = tab;
  return node;
});
nodes['shared-media'].querySelectorAll = () => tabs;
const document = {
  getElementById: id => nodes[id], createElement: () => new Node(),
  createDocumentFragment: () => new Node(),
};
let parses = 0;
const env = {
  document, window: {}, JSON: { ...JSON, stringify: JSON.stringify, parse(text) { parses++; return JSON.parse(text); } },
  IntersectionObserver: Observer, MutationObserver: Observer, ResizeObserver,
  requestAnimationFrame: fn => fn(),
};
const source = (require.main === module && process.argv[2]) || path.join(__dirname, '../../web/static/shared-media.js');
vm.runInNewContext(fs.readFileSync(source, 'utf8'), env, { filename: source });
const click = node => node.handlers.click();
const output = nodes['shared-media-results'];
const tileIDs = node => [
  ...(node.dataset.mediaId ? [Number(node.dataset.mediaId)] : []),
  ...node.children.flatMap(tileIDs),
];
const context = { peer: 'channel:1' };
const link = 'https://example.invalid/synthetic';
const caption = JSON.stringify([{ t: 'url', o: 0, l: link.length }]);
const spoiler = JSON.stringify([{ t: 'url', o: 0, l: link.length }, { t: 'spoiler', o: 0, l: link.length }]);
const msg = (id, kind = '', extra = {}) => ({
  msg_id: id, peer_key: context.peer, ts: 1797595200, media_kind: kind,
  media_json: '{}', text: link, entities: '[]', noforwards: 'allowed', ...extra,
});
const rows = Array.from({ length: 20000 }, (_, i) => msg(i + 1));
rows.push(
  msg(20001, 'photo', { entities: caption }),
  msg(20002, 'file', { entities: caption, media_json: '{"name":"File.pdf"}' }),
  msg(20003, 'page', { media_json: JSON.stringify({ url: link }) }),
  msg(20004, 'page', { entities: spoiler, media_json: JSON.stringify({ url: link }) }),
  msg(20005, 'file', { entities: spoiler }),
  msg(20006, 'video', { media_json: '{"duration":42}' }),
  msg(20007, 'page', { noforwards: 'protected', entities: caption }),
  msg(20008, 'audio', { media_json: '{"missing":true}' }),
  msg(20009, 'photo', { noforwards: 'unknown', entities: caption }),
  msg(20010, 'video', { noforwards: false, entities: caption }),
  msg(20011, 'file', { noforwards: undefined, entities: caption }),
  msg(20012, 'page', { noforwards: 'unexpected', entities: caption }),
  msg(20013, 'photo', { noforwards: true, entities: caption }),
  // A damaged concealment descriptor must not become a visible URL or card.
  msg(20014, 'page', { entities: JSON.stringify([{ t: 'spoiler', o: 0, l: link.length + 1 }]), media_json: JSON.stringify({ url: link }) }),
  msg(20015, '', { entities: JSON.stringify([{ t: 'url', o: 0, l: link.length }, { t: 'spoiler', o: -1, l: link.length }]) }),
  msg(20016, 'page', { entities: JSON.stringify([null]), media_json: JSON.stringify({ url: link }) }),
  msg(20017, 'page', { entities: false, media_json: JSON.stringify({ url: link }) }),
  // A known ordinary formatting entity cannot conceal an otherwise valid link.
  msg(20018, '', { entities: JSON.stringify([{ t: 'url', o: 0, l: link.length }, { t: 'bold', o: -1, l: link.length }]) }),
  msg(20019, 'page', { entities: JSON.stringify([{ t: 'SPOILER', o: -1, l: link.length }]), media_json: JSON.stringify({ url: link }) }),
  msg(20020, '', { entities: JSON.stringify([{ t: 'url', o: 0, l: link.length }, { t: 'unrecognized', o: 0, l: link.length }]) }),
  msg(20021, '', { entities: JSON.stringify([{ t: 'url', o: 0, l: link.length }, { t: 'unknown', o: 0, l: link.length }]) }),
);
const metadata = [];
env.window.createSharedMedia({
  t: s => s, locale: () => 'en', captureContext: () => context, current: token => token === context,
  messages: () => rows, mediaInfo: m => { metadata.push(m.msg_id); return JSON.parse(m.media_json); },
  canView: () => true, duration: String, bytes: String, safeHref: x => x || '',
  capture: () => [], restore() {},
});
assert.deepEqual(metadata, [], 'closed drawer reads no metadata');
click(nodes['btn-shared-media']);
assert.deepEqual(tileIDs(output), [20006, 20001]);
assert.equal(metadata.length, 1, 'Photos only parse needed video metadata');
assert.deepEqual(metadata.splice(0), [20006]);

click(tabs[1]);
assert.deepEqual(tileIDs(output), [20005, 20002]);
assert.deepEqual(metadata.splice(0), [20008, 20005, 20002], 'Files only parse eligible audio/file metadata');

click(tabs[2]);
assert.deepEqual(tileIDs(output), [20021, 20018, 20003, 20002, 20001], 'keep visible caption/card links and ordinary style, never uncertain spoilers');
assert.deepEqual(metadata, [20003], 'Links read metadata only for eligible card fallback');
assert.equal(parses, 11, 'Links should parse only nonempty entity lists, not 20,000 empty arrays');
console.log('Shared Media: sparse history bounded metadata parsing; caption/spoiler eligibility preserved.');

// Resize the model at the exact drawer breakpoint, with real focus bookkeeping
// and an explicit Escape dispatch. This does not emulate Chromium layout.
const pane = nodes['chat-pane'];
const toggle = nodes['btn-shared-media'];
const close = nodes['shared-media-close'];
const composer = new Node();
composer.value = 'Unsaved draft';
pane.append(toggle, composer);
composer.focus();
nodes.chat.clientWidth = 800;
resize();
assert.equal(nodes.chat.dataset.sharedMedia, 'side');
assert.equal(document.activeElement, composer, 'side layout leaves the composer focused');
nodes.chat.clientWidth = 799;
resize();
assert.equal(pane.inert, true);
assert.equal(document.activeElement, close, 'focus moves out of the newly inert conversation');
assert.equal(composer.value, 'Unsaved draft');
tabs[2].focus();
nodes.chat.clientWidth = 800;
resize();
nodes.chat.clientWidth = 799;
resize();
assert.equal(document.activeElement, tabs[2], 'resize preserves focus already in the drawer');
nodes['shared-media'].handlers.keydown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
assert.equal(nodes['shared-media'].hidden, true);
assert.ok(!pane.inert);
assert.equal(document.activeElement, toggle, 'Escape focuses the now-interactive trigger');
assert.equal(composer.value, 'Unsaved draft');
assert.equal(nodes.messages.scrollTop, 100, 'focus repair keeps the bottom reading anchor');
console.log('Shared Media: resize restores keyboard access without changing the draft or reading anchor.');
