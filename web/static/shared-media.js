/* The drawer is deliberately idle until a person opens it. It works on the
   active chat's loaded messages, not a separate Telegram history scan. */
window.createSharedMedia = function createSharedMedia(deps) {
  const byId = id => document.getElementById(id);
  const root = byId('chat');
  const history = byId('messages');
  const pane = byId('chat-pane');
  const box = byId('shared-media');
  const toggle = byId('btn-shared-media');
  const closeButton = byId('shared-media-close');
  const result = byId('shared-media-results');
  const tabs = [...box.querySelectorAll('[role="tab"]')];
  const limit = 80;
  let view = null;
  let frame = 0;
  let releaseScroll = null;
  let restorePane = null;
  let entries = new Map();
  let renderedKey = '';
  let lastViewerTile = null;
  const t = deps.t;

  function current() {
    return !!view && deps.current(view.token);
  }

  // The core serializes Protection as allowed/protected/unknown, not a boolean.
  // Unknown, missing and malformed values are not a positive permission.
  function allowed(m, peer) {
    return m?.peer_key === peer && Number.isSafeInteger(m.msg_id) &&
      m.msg_id > 0 && m.msg_id <= 2147483647 && !m.deleted && m.noforwards === 'allowed' && !m.ttl;
  }

  // Exact entityInfo.Type values emitted by internal/tg/data.go.
  // The explicit "unknown" kind is plain text; arbitrary malformed kinds
  // are not known to be plain and cannot authorize a card fallback.
  const linkEntityTypes = new Set([
    'bold', 'italic', 'underline', 'strike', 'code', 'pre', 'quote',
    'spoiler', 'texturl', 'url', 'mention', 'hashtag', 'command', 'email',
    'cashtag', 'bankcard', 'phone', 'tonaddress', 'date',
    'diffadd', 'diffdel', 'diffreplace', 'unknown', 'custom',
  ]);

  function links(m) {
    const text = typeof m.text === 'string' ? m.text : '';
    const raw = m.entities;
    const empty = raw == null || raw === '' || raw === '[]';
    if (!empty && typeof raw !== 'string') return [];
    if (m.media_kind !== 'page' && empty) return [];
    let entities;
    try { entities = empty ? [] : JSON.parse(raw); } catch { return []; }
    const validRange = e => Number.isInteger(e.o) && Number.isInteger(e.l) &&
      e.o >= 0 && e.l > 0 && e.o + e.l <= text.length;
    // A malformed spoiler has no reliable visible range. Do not discard it
    // and then reveal a link (including the web-card fallback). Known ordinary
    // styling with an invalid range is still safe to discard.
    if (!Array.isArray(entities) || entities.some(e => !e || !linkEntityTypes.has(e.t) ||
      (e.t === 'spoiler' && !validRange(e)))) return [];
    entities = entities.filter(validRange);
    const spoilers = entities.filter(e => e.t === 'spoiler');
    const found = new Set();
    const add = raw => {
      const safe = deps.safeHref(raw);
      if (/^https?:\/\//i.test(safe)) found.add(safe);
    };
    for (const ent of entities) {
      if (!['url', 'texturl'].includes(ent.t) ||
          spoilers.some(s => s.o < ent.o + ent.l && ent.o < s.o + s.l)) continue;
      add(ent.t === 'texturl' ? ent.u : text.slice(ent.o, ent.o + ent.l));
    }
    // A web-card URL may be the same thing as a concealed entity. If any
    // spoiler is present, only use explicit visible URL entities.
    if (m.media_kind === 'page' && !spoilers.length) add(deps.mediaInfo(m).url);
    return [...found];
  }

  function itemFor(m, token, tab) {
    if (!allowed(m, token.peer)) return null;
    const kind = m.media_kind;
    if (tab === 'photos') {
      if (kind === 'photo' && deps.canView(m)) {
        return { m, kind, label: t('Photo'), revision: String(m.photo_revision || ''), duration: '', thumb: true };
      }
      if (kind === 'video') {
        const info = deps.mediaInfo(m);
        if (info.missing === true) return null;
        return { m, kind, label: t('Play video'), revision: '',
          duration: deps.duration(info.duration), thumb: typeof info.thumb_type === 'string' && info.thumb_type !== '' };
      }
      return null;
    }
    if (tab === 'files') {
      if (kind !== 'file' && kind !== 'audio') return null;
      const info = deps.mediaInfo(m);
      if (info.missing === true) return null;
      return { m, kind, label: String(info.name || t('File')),
        detail: Number.isFinite(info.size) && info.size > 0 ? deps.bytes(info.size) : '' };
    }
    const urls = links(m);
    if (!urls.length) return null;
    return { m, kind: 'link', label: urls[0], detail: urls.length > 1 ? String(urls.length) : '' };
  }

  function sameItem(a, b) {
    return !!b && a.kind === b.kind && a.label === b.label && a.revision === b.revision &&
      a.m.media_json === b.m.media_json && a.m.ts === b.m.ts;
  }

  function month(m, format) {
    const date = new Date(Number(m.ts) * 1000);
    return Number(m.ts) > 0 && Number.isFinite(date.getTime()) ? format.format(date) : t('Unknown date');
  }

  const thumbs = new IntersectionObserver(parts => {
    for (const part of parts) {
      if (!part.isIntersecting) continue;
      const tile = part.target;
      thumbs.unobserve(tile);
      const img = tile.querySelector('img');
      const ownView = view;
      const item = entries.get(Number(tile?.dataset.mediaId));
      if (!item) continue;
      const valid = () => view === ownView && current() && tile.isConnected &&
        sameItem(item, itemFor(deps.message(item.m.msg_id), ownView.token, ownView.tab));
      if (!valid()) continue;
      void deps.thumbnail(item.m, item.revision, valid, ownView.token.scope).then(src => {
        // Still images only, even if the existing media pipe can hand back an
        // animated sticker/video blob. Recheck live identity before painting.
        if (valid() && typeof src === 'string' && src.startsWith('data:image/')) {
          img.src = src;
          img.hidden = false;
        }
      });
    }
  }, { root: result, threshold: 0.05 });
  const messageChanges = new MutationObserver(() => {
    if (!view || frame) return;
    frame = requestAnimationFrame(() => { frame = 0; render(); });
  });
  const widthChanges = new ResizeObserver(() => {
    if (current()) reflow();
  });

  function make(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function render(force = false) {
    if (!current()) return;
    const list = deps.messages();
    const found = [];
    for (let i = list.length - 1; i >= 0 && found.length <= limit; i--) {
      const item = itemFor(list[i], view.token, view.tab);
      if (item) found.push(item);
    }
    const capped = found.length > limit;
    if (capped) found.pop();
    const key = JSON.stringify([view.tab, deps.locale(), capped, found.map(item => [
      item.m.msg_id, item.m.ts, item.m.media_json, item.kind, item.revision, item.label, item.duration, item.detail,
    ])]);
    if (!force && key === renderedKey) return;
    renderedKey = key;
    const focusedId = result.contains(document.activeElement) ? document.activeElement.dataset.mediaId : '';
    const previousScroll = force ? 0 : result.scrollTop;
    entries = new Map(found.map(item => [item.m.msg_id, item]));
    thumbs.disconnect();
    const nodes = document.createDocumentFragment();
    const format = new Intl.DateTimeFormat(deps.locale(), { year: 'numeric', month: 'long' });
    let group, prior;
    for (const item of found) {
      const label = month(item.m, format);
      if (prior !== label) {
        prior = label;
        nodes.append(make('h5', 'shared-media-month', label));
        group = make('div', 'shared-media-group' + (view.tab === 'photos' ? ' shared-media-grid' : ''));
        nodes.append(group);
      }
      const control = make('button', 'shared-media-item');
      control.type = 'button';
      control.dataset.mediaId = String(item.m.msg_id);
      const body = make('span', 'shared-media-item-label', item.label);
      if (view.tab === 'photos') {
        control.classList.add('shared-media-tile');
        control.setAttribute('aria-label', item.duration ? item.label + ' · ' + item.duration : item.label);
        if (item.thumb) {
          const img = make('img', 'shared-media-thumb');
          img.alt = '';
          img.hidden = true;
          control.append(img);
          thumbs.observe(control);
        }
        control.append(body);
        if (item.duration) control.append(make('bdi', 'shared-media-duration', item.duration));
      } else {
        body.dir = 'auto';
        control.append(body);
        if (item.detail) control.append(make('bdi', 'shared-media-detail', item.detail));
        control.append(make('span', 'shared-media-jump', t('Show in chat')));
      }
      group.append(control);
    }
    if (!found.length) nodes.append(make('p', 'shared-media-empty', t('No items from loaded messages.')));
    if (capped) nodes.append(make('p', 'shared-media-empty', t('Showing the newest 80 items from loaded messages.')));
    result.replaceChildren(nodes);
    result.scrollTop = previousScroll;
    if (focusedId) {
      const next = result.querySelector(`[data-media-id="${CSS.escape(focusedId)}"]`);
      (next || tabs.find(tab => tab.getAttribute('aria-selected') === 'true'))?.focus({ preventScroll: true });
    }
  }

  function select(tab, focus = false) {
    if (!current()) return;
    view.tab = tab.dataset.mediaTab;
    for (const other of tabs) {
      other.setAttribute('aria-selected', String(other === tab));
      other.tabIndex = other === tab ? 0 : -1;
    }
    result.setAttribute('aria-labelledby', tab.id);
    if (focus) tab.focus({ preventScroll: true });
    render(true);
  }

  function preserveHistory(change) {
    const bottom = history.scrollHeight - history.clientHeight - history.scrollTop < 2;
    const anchors = deps.capture(history);
    const before = history.scrollTop;
    releaseScroll?.();
    // Layout compensation is not a request to page history or mark unread
    // posts. Suppress only the matching scroll event, not reader input.
    let top;
    const suppress = event => {
      if (Math.abs(history.scrollTop - top) < 1) event.stopImmediatePropagation();
      release();
    };
    const release = () => {
      history.removeEventListener('scroll', suppress, true);
      if (releaseScroll === release) releaseScroll = null;
    };
    releaseScroll = release;
    history.addEventListener('scroll', suppress, true);
    change();
    if (bottom) history.scrollTop = history.scrollHeight;
    else deps.restore(history, anchors);
    top = history.scrollTop;
    if (top === before) release();
    else requestAnimationFrame(() => requestAnimationFrame(release));
  }

  function reflow() {
    const mode = root.clientWidth >= 800 ? 'side' : 'overlay';
    if (root.dataset.sharedMedia === mode) return;
    preserveHistory(() => { root.dataset.sharedMedia = mode; });
    if (mode === 'overlay' && !restorePane) {
      const before = pane.inert;
      const moveFocus = !before && pane.contains(document.activeElement);
      pane.inert = true;
      restorePane = () => { pane.inert = before; restorePane = null; };
      // Resizing can make the focused composer (or drawer trigger) inert.
      // Keep focus reachable without moving it when it is already in the drawer.
      if (moveFocus) closeButton.focus({ preventScroll: true });
    } else if (mode === 'side') restorePane?.();
  }

  function open() {
    const token = deps.captureContext();
    if (view || !token || !deps.current(token) || pane.hidden) return;
    view = { token, tab: 'photos' };
    box.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    reflow();
    select(tabs[0], true);
    messageChanges.observe(history, { childList: true, subtree: true });
    widthChanges.observe(root);
  }

  function close(restore = true) {
    if (!view) return;
    const live = current();
    view = null;
    lastViewerTile = null;
    messageChanges.disconnect();
    widthChanges.disconnect();
    thumbs.disconnect();
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    renderedKey = '';
    entries.clear();
    const hide = () => { box.hidden = true; delete root.dataset.sharedMedia; };
    if (live) preserveHistory(hide); else hide();
    restorePane?.();
    toggle.setAttribute('aria-expanded', 'false');
    result.replaceChildren();
    if (restore && live && !pane.hidden) toggle.focus({ preventScroll: true });
  }

  toggle.addEventListener('click', () => { if (view) close(); else open(); });
  closeButton.addEventListener('click', () => close());
  tabs.forEach(tab => tab.addEventListener('click', () => select(tab)));
  box.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
    const at = tabs.indexOf(event.target);
    if (at < 0) return;
    let index;
    const rtl = document.documentElement.dir === 'rtl' ? -1 : 1;
    if (event.key === 'ArrowRight') index = (at + tabs.length + rtl) % tabs.length;
    else if (event.key === 'ArrowLeft') index = (at + tabs.length - rtl) % tabs.length;
    else if (event.key === 'Home') index = 0;
    else if (event.key === 'End') index = tabs.length - 1;
    if (index === undefined) return;
    event.preventDefault();
    select(tabs[index], true);
  });
  result.addEventListener('click', event => {
    const button = event.target.closest('button[data-media-id]');
    if (!current() || !button) return;
    const id = Number(button.dataset.mediaId);
    const old = entries.get(id);
    const m = deps.message(id);
    if (!old || !sameItem(old, itemFor(m, view.token, view.tab))) { render(true); return; }
    if (old.kind === 'photo' || old.kind === 'video') {
      lastViewerTile = { id, view, dialog: old.kind === 'photo' ? 'viewer' : 'player' };
      if (old.kind === 'photo') deps.openPhoto(m);
      else deps.openVideo(m, button);
    } else {
      close(false);
      deps.jump(id);
    }
  });
  for (const id of ['viewer', 'player']) {
    byId(id).addEventListener('close', () => {
      if (lastViewerTile?.dialog !== id || lastViewerTile.view !== view || !current()) return;
      const button = result.querySelector(`[data-media-id="${CSS.escape(String(lastViewerTile.id))}"]`);
      (button || closeButton).focus({ preventScroll: true });
      lastViewerTile = null;
    });
  }

  return { close };
};
