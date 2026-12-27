/* Device-local desktop chat-list width. Never fetch, select, or mark a chat. */
(() => {
  const app = document.querySelector('#app');
  const divider = document.querySelector('#chat-list-divider');
  const list = document.querySelector('#chat-list-pane');
  // The rail is gone; the sidebar is the element whose width the chat list has
  // to share, so it is what the bounds are measured against and observed.
  const sidebar = app?.querySelector('.sidebar');
  if (!app || !divider || !list || !sidebar) return;

  const key = 'uno-shell-chat-list-width';
  const desktop = matchMedia('(min-width: 901px)');
  const storedMin = 240;
  const storedMax = 544;
  let preference = 320;
  let min = storedMin;
  let max = storedMax;
  let drag = null;
  let frame = 0;
  let ownsDividerFocus = document.activeElement === divider;
  let formatLocale, widthFormat;
  try {
    const saved = localStorage.getItem(key) || '';
    if (/^\d{1,3}$/u.test(saved) && Number(saved) >= storedMin && Number(saved) <= storedMax) {
      preference = Number(saved);
    }
  } catch (_) { /* A blocked preference store does not block the divider. */ }

  function clamp(width) {
    return Math.max(min, Math.min(max, Math.round(width)));
  }

  function setWidth(width) {
    preference = width;
    app.style.setProperty('--uno-chat-list-width', width + 'px');
    const effective = clamp(width);
    const locale = dateLocale();
    if (formatLocale !== locale) {
      formatLocale = locale;
      widthFormat = new Intl.NumberFormat(locale, { useGrouping: false });
    }
    divider.setAttribute('aria-valuenow', String(effective));
    divider.setAttribute('aria-valuetext', t('{width} pixels').replace('{width}', widthFormat.format(effective)));
  }

  function remember() {
    try { localStorage.setItem(key, String(preference)); } catch (_) { /* Keep this window usable. */ }
  }

  function cancelDrag() {
    if (!drag) return;
    const previous = drag;
    drag = null;
    cancelAnimationFrame(frame);
    frame = 0;
    app.removeAttribute('data-chat-divider-dragging');
    if (divider.hasPointerCapture(previous.id)) divider.releasePointerCapture(previous.id);
    setWidth(previous.preference);
  }

  // Hiding a focused separator at the one-pane breakpoint can leave BODY
  // focused before the media-query callback runs. Remember only its actual
  // focus ownership, not the last chat or the last pointer position.
  divider.addEventListener('focus', () => { ownsDividerFocus = true; });
  divider.addEventListener('blur', event => {
    const next = event.relatedTarget;
    if (desktop.matches || (next && next !== document.body && next !== document.documentElement)) {
      ownsDividerFocus = false;
    }
  });
  document.addEventListener('focusin', event => {
    if (event.target !== divider && event.target !== document.body && event.target !== document.documentElement) {
      ownsDividerFocus = false;
    }
  });

  function handOffNarrowFocus() {
    const active = document.activeElement;
    if (!ownsDividerFocus && active !== divider) return;
    ownsDividerFocus = false;
    if (app.hidden || (active !== divider && active !== document.body && active !== document.documentElement)) return;
    const candidates = app.classList.contains('reading')
      ? ['#chat-back', '#messages'] : ['#btn-notifications', '#btn-me', '#btn-settings'];
    for (const selector of candidates) {
      const target = document.querySelector(selector);
      if (target && !target.hidden && !target.disabled && target.tabIndex >= 0 && target.getClientRects().length) {
        // Do not click or reopen anything: move keyboard focus only.
        target.focus({ preventScroll: true });
        return;
      }
    }
  }

  // Only viewport/sidebar resize recalculates bounds. Drag frames and list/history
  // scrolling do not measure layout. A smaller viewport clamps the displayed
  // value but does not overwrite the user's wider preference.
  function syncBounds() {
    if (!desktop.matches || !app.clientWidth) {
      cancelDrag();
      if (!desktop.matches) handOffNarrowFocus();
      return;
    }
    const css = getComputedStyle(app);
    const nextMin = parseFloat(css.getPropertyValue('--uno-chat-list-min')) || storedMin;
    const ceiling = parseFloat(css.getPropertyValue('--uno-chat-list-max')) || storedMax;
    const room = parseFloat(css.getPropertyValue('--uno-conversation-min')) || 360;
    const nextMax = Math.max(nextMin, Math.min(ceiling, app.clientWidth - sidebar.offsetWidth - room));
    if (drag && (min !== nextMin || max !== nextMax)) cancelDrag();
    min = nextMin;
    max = nextMax;
    divider.setAttribute('aria-valuemin', String(min));
    divider.setAttribute('aria-valuemax', String(max));
    setWidth(preference);
  }

  const rtl = () => document.documentElement.dir === 'rtl';
  const draggedWidth = (active) => clamp(active.width + active.direction * (active.last - active.start));
  divider.addEventListener('pointerdown', (event) => {
    if (!desktop.matches || drag || !event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    divider.focus({ preventScroll: true });
    syncBounds();
    divider.setPointerCapture(event.pointerId);
    drag = {
      id: event.pointerId, start: event.clientX, last: event.clientX,
      width: Math.round(list.getBoundingClientRect().width), preference,
      direction: rtl() ? -1 : 1,
    };
    app.setAttribute('data-chat-divider-dragging', '');
  });
  divider.addEventListener('pointermove', (event) => {
    if (drag?.id !== event.pointerId) return;
    drag.last = event.clientX;
    if (!frame) frame = requestAnimationFrame(() => {
      frame = 0;
      if (drag) setWidth(draggedWidth(drag));
    });
  });
  divider.addEventListener('pointerup', (event) => {
    if (drag?.id !== event.pointerId) return;
    const active = drag;
    active.last = event.clientX;
    const width = draggedWidth(active);
    cancelDrag();
    if (width !== active.width) {
      setWidth(width);
      remember();
    }
  });
  divider.addEventListener('pointercancel', (event) => {
    if (drag?.id === event.pointerId) cancelDrag();
  });
  divider.addEventListener('lostpointercapture', (event) => {
    if (drag?.id === event.pointerId) cancelDrag();
  });
  divider.addEventListener('keydown', (event) => {
    if (!desktop.matches || event.altKey || event.ctrlKey || event.metaKey) return;
    if (drag) {
      if (event.key === 'Escape') {
        event.preventDefault();
        cancelDrag();
      }
      return;
    }
    let width;
    switch (event.key) {
      case 'Home': width = min; break;
      case 'End': width = max; break;
      case 'ArrowLeft':
      case 'ArrowRight':
        width = clamp(preference) + (event.key === 'ArrowRight' ? 16 : -16) * (rtl() ? -1 : 1);
        break;
      default: return;
    }
    event.preventDefault();
    const effective = clamp(width);
    if (effective !== clamp(preference)) {
      setWidth(effective);
      remember();
    }
  });

  setWidth(preference);
  const observer = new ResizeObserver(syncBounds);
  observer.observe(app);
  observer.observe(sidebar);
  desktop.addEventListener('change', syncBounds);
  syncBounds();
})();
