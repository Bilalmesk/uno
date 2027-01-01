// One seam for the two-account world: bootstrap, account status and held
// responses, installed as the page's ipc before the app runs.
//
// The two accounts carry the same peer key and the same message ids on purpose.
// A row is not transferable between accounts, so a case can only tell "same id,
// same account" from "same id, other account" if the ids really do collide.
const { A, B } = require('./fixture-accounts-ids');

const SCOPES = { primary: 'a'.repeat(32), [B.profile]: 'b'.repeat(32) };

async function install(page) {
  await page.evaluateOnNewDocument((ids) => {
    const active = () => sessionStorage.fixtureActive || 'primary';
    const scopeOf = (id) => ids.scopes[id] || ids.scopes.primary;
    const scope = () => scopeOf(active());
    const label = () => active() === 'primary' ? 'First Account' : 'Second Account';
    // The same three chats in both accounts, with the same ids.
    const chats = () => [{
      peer: { key: 'user:7', kind: 'user', title: 'Private in ' + label() },
      dialog: { peer_key: 'user:7', order_ts: 4, unread: 0 },
    }, {
      peer: { key: 'channel:9', kind: 'channel', title: 'Channel in ' + label() },
      dialog: { peer_key: 'channel:9', order_ts: 3, unread: 0 },
    }];
    // The same message ids in both accounts, with the account's own text.
    const messages = (peer) => [1, 2, 3].map((id) => ({
      peer_key: peer, msg_id: id, ts: 100 + id, text: `${label()} ${peer} #${id}`, out: false,
    }));
    const holds = [];
    const calls = [];
    window.fixtureCalls = calls;
    window.fixtureHolds = holds;
    // Hold the next reply for a path prefix, so a case can overlap a switch with
    // an answer that is still in flight. The reply is delivered only when the
    // harness releases it, and never dropped silently.
    window.fixtureHold = (prefix, scopeOnly) => {
      const token = { prefix, scopeOnly: scopeOnly || null, released: false, waiters: [] };
      holds.push(token);
      return holds.length - 1;
    };
    window.fixtureRelease = (index) => {
      const token = holds[index];
      if (!token || token.released) return false;
      token.released = true;
      for (const send of token.waiters.splice(0)) send();
      return true;
    };
    window.ipc = { postMessage(raw) {
      const req = JSON.parse(raw);
      const { id, path, account_scope: view } = req;
      calls.push({ path, scope: view, body: req.body });
      const reply = (status, body, scopeForReply = view, onDeliver) => {
        const token = holds.find((h) => !h.released && path.startsWith(h.prefix) &&
          (!h.scopeOnly || h.scopeOnly === scopeForReply));
        const send = () => queueMicrotask(() => {
          if (token) token.delivered = (token.delivered || 0) + 1;
          // Whatever the reply changes about the fixture's own state happens
          // when the answer is delivered, not when the request is made: a case
          // has to be able to hold the switch and see the old account still
          // running.
          if (onDeliver) onDeliver();
          window.__unoReply(id, status, body, scopeForReply);
        });
        if (token) { token.waiters.push(send); token.pending = (token.pending || 0) + 1; return; }
        send();
      };
      if (path === '/api/accounts/bootstrap') {
        return reply(200, {
          active: active(), scope: scope(),
          profiles: [{ id: 'primary', label: 'First Account' }, { id: ids.secondProfile, label: 'Second Account' }],
        });
      }
      if (path === '/api/accounts/select') {
        const next = req.body.id;
        return reply(200, { reload: true }, view, () => { sessionStorage.fixtureActive = next; });
      }
      if (view !== scope()) return reply(409, { error: 'stale profile' });
      if (path === '/api/state') {
        return reply(200, {
          state: 'ready', configured: true, device_name: 'Fixture desktop',
          self: { id: ids.self[active()] || ids.self.primary, first_name: label() },
        });
      }
      if (path === '/api/dialogs') return reply(200, { dialogs: chats() });
      if (path.startsWith('/api/messages')) {
        const peer = new URL(path, location.href).searchParams.get('peer');
        return reply(200, { messages: messages(peer), peers: {}, read_outbox: 0, read_inbox: 0 });
      }
      if (path === '/api/read' || path === '/api/read-partial') return reply(200, { ok: true });
      if (path.startsWith('/api/avatar')) return reply(404, { error: 'no fixture photo' });
      // A route the fixture does not know is a 500 when it is one the app needs
      // to run, so a case fails where it should rather than passing on an empty
      // answer that hid a missing stub.
      const critical = ['/api/messages', '/api/dialogs', '/api/state', '/api/accounts', '/api/read'];
      if (critical.some((prefix) => path.startsWith(prefix))) {
        return reply(500, { error: 'fixture does not answer ' + path });
      }
      return reply(200, {});
    } };
  }, { scopes: SCOPES, self: { primary: A.self, [B.profile]: B.self }, secondProfile: B.profile });
}

module.exports = { install, SCOPES, A, B };
