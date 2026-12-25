// The tray menu, drawn by us. The host pre-creates this window hidden and shows
// it on a right-click; everything here is the menu's own behaviour - which item
// is chosen, how the keyboard moves, and what the host is told.
(() => {
  'use strict';
  const isTag = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
  const params = new URLSearchParams(location.search);
  const token = params.get('t') || '';
  if (!isTag(token) || typeof window.ipc?.postMessage !== 'function') return;

  const menu = document.getElementById('tray-menu');
  const header = document.getElementById('tray-header');
  const items = [...menu.querySelectorAll('[role^="menuitem"]')];
  const radios = items.filter(el => el.getAttribute('role') === 'menuitemradio');
  if (!menu || !items.length) return;

  const LABELS = {
    en: { open: 'Open Uno', ask: 'Ask me each time', tray: 'Keep running in the tray',
      quitOnClose: 'Quit when I close the window', streamer: 'Streamer mode', quit: 'Quit Uno' },
    ar: { open: 'فتح Uno', ask: 'اسألني في كل مرة', tray: 'الإبقاء قيد التشغيل في منطقة الإعلام',
      quitOnClose: 'الخروج عند إغلاق النافذة', streamer: 'وضع البثّ', quit: 'الخروج من Uno' },
  };

  let action = 'ask';

  function post(body) {
    try {
      window.ipc.postMessage(JSON.stringify({ token, path: '/__shell/tray-menu', method: 'POST', body }));
      return true;
    } catch { return false; }
  }

  function paint() {
    const ar = document.documentElement.lang === 'ar';
    const names = ar ? LABELS.ar : LABELS.en;
    document.getElementById('tray-open').textContent = names.open;
    document.getElementById('tray-ask').textContent = names.ask;
    document.getElementById('tray-tray').textContent = names.tray;
    document.getElementById('tray-quit-on-close').textContent = names.quitOnClose;
    document.getElementById('tray-streamer').textContent = names.streamer;
    document.getElementById('tray-quit').textContent = names.quit;
    header.textContent = names[action === 'quit-on-close' ? 'quitOnClose' : action];
    radios.forEach(el => el.setAttribute('aria-checked', String(el.dataset.action === action)));
  }

  function focusAt(index) {
    const next = items[(index + items.length) % items.length];
    items.forEach(el => delete el.dataset.focused);
    next.dataset.focused = 'true';
    next.focus();
  }

  function current() {
    const at = items.findIndex(el => el === document.activeElement);
    return at < 0 ? 0 : at;
  }

  function choose(el) {
    const id = el?.dataset.action;
    if (!id) return;
    post({ kind: 'choose', id });
  }

  // The host calls this when it shows the window: the current close behaviour
  // comes from the shell, which owns the setting.
  function open(state) {
    if (state && typeof state.action === 'string') action = state.action;
    paint();
    focusAt(0);
    // The host measures the click to here, so the number it reports is the one
    // the app produces rather than the one the shell guessed at: two frames
    // after paint is the first moment the menu is actually on the screen.
    requestAnimationFrame(() => requestAnimationFrame(() => post({ kind: 'shown' })));
  }

  function close() {
    post({ kind: 'close' });
  }

  menu.addEventListener('click', event => {
    const el = event.target.closest('[data-action]');
    if (el) choose(el);
  });
  menu.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown') { event.preventDefault(); focusAt(current() + 1); return; }
    if (event.key === 'ArrowUp') { event.preventDefault(); focusAt(current() - 1); return; }
    if (event.key === 'Home') { event.preventDefault(); focusAt(0); return; }
    if (event.key === 'End') { event.preventDefault(); focusAt(items.length - 1); return; }
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); return; }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      choose(document.activeElement?.dataset ? document.activeElement : items[current()]);
    }
  });

  Object.defineProperty(window, '__unoTrayMenu', { value: Object.freeze({ open, close, state: () => ({ action, items: items.map(el => el.dataset.action) }) }) });
  // The host waits for this before it asks for anything: a menu that is told
  // to open before its own script has run would stay blank.
  post({ kind: 'ready' });
})();
