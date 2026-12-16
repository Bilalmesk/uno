// Desktop renderer only. The reply session and watchdog are owned by the host.
(() => {
  'use strict';
  const isTag = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
  const token = new URLSearchParams(location.search).get('t') || '';
  if (window.top !== window || !isTag(token) || typeof window.ipc?.postMessage !== 'function') return;

  const panel = document.getElementById('window-close-confirm');
  if (!panel || typeof panel.showModal !== 'function') return;
  const title = document.getElementById('window-close-title');
  const body = document.getElementById('window-close-body');
  const note = document.getElementById('window-close-note');
  const keep = document.getElementById('window-close-keep');
  const quit = document.getElementById('window-close-quit');
  if (!title || !body || !note || !keep || !quit) return;

  const labels = {
    en: ['Close Uno?', 'Keep Uno in the tray to receive messages, or quit the app completely.',
      'Keep in tray is remembered. Change it later from the tray menu.', 'Keep in tray', 'Quit Uno'],
    ar: ['هل تريد إغلاق Uno؟', 'أبقِ Uno قيد التشغيل في منطقة الإعلام لتلقّي الرسائل، أو اخرج من التطبيق تمامًا.',
      'يتذكّر Uno خيار الإبقاء قيد التشغيل. يمكنك تغييره لاحقًا من قائمة أيقونة التطبيق في منطقة الإعلام.',
      'الإبقاء في منطقة الإعلام', 'الخروج من Uno'],
  };

  let active = null;
  // A session the host has dismissed is finished. A show for that id arriving
  // afterwards would draw this panel over the native dialog the host fell back
  // to, so the id is remembered rather than trusted to arrive only once. The
  // list is bounded: it only has to cover the sessions still in flight.
  const dismissed = new Set();
  const DISMISSED_LIMIT = 32;
  function remember(id) {
    dismissed.add(id);
    if (dismissed.size > DISMISSED_LIMIT) dismissed.delete(dismissed.values().next().value);
  }
  function post(detail) {
    try {
      window.ipc.postMessage(JSON.stringify({token, path: '/__shell/close-dialog', method: 'POST', body: detail}));
      return true;
    } catch { return false; }
  }

  function show(id) {
    if (!isTag(id) || active || panel.open || dismissed.has(id)) return;
    const ar = document.documentElement.lang === 'ar';
    const names = ar ? labels.ar : labels.en;
    panel.lang = ar ? 'ar' : 'en';
    panel.dir = ar ? 'rtl' : 'ltr';
    [title, body, note, keep, quit].forEach((el, i) => { el.textContent = names[i]; });
    const session = {id, focused: document.activeElement, presented: false, answered: false};
    try { panel.showModal(); } catch { return; }
    active = session;
    keep.focus();
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (active !== session || !panel.open) return;
      session.presented = post({kind: 'presented', id});
      // The host has to know this happened: until it does, a click is refused
      // here, because the answer would reach the host for a session it has not
      // recorded as presented. That handshake used to be invisible, which is
      // how a probe driving the dialog could click into the gap and see nothing
      // happen. The attribute is the handshake, made observable.
      if (session.presented) panel.dataset.presented = '1';
    }));
  }

  function dismiss(id) {
    if (!isTag(id)) return;
    remember(id);
    delete panel.dataset.presented;
    if (!active || active.id !== id) return;
    const previous = active.focused;
    active = null;
    if (panel.open) panel.close();
    if (previous?.isConnected && typeof previous.focus === 'function') previous.focus();
  }

  function probe(id, nonce) {
    if (!isTag(nonce) || active?.id !== id || !panel.open) return;
    if (!panel.contains(document.activeElement)) keep.focus();
    post({kind: 'alive', id, nonce});
  }

  function choose(event, choice) {
    const session = active;
    if (!event.isTrusted || !session?.presented || session.answered || !panel.open) return;
    session.answered = true;
    if (!post({kind: 'answer', id: session.id, choice})) session.answered = false;
  }

  keep.addEventListener('click', event => choose(event, 'tray'));
  quit.addEventListener('click', event => choose(event, 'quit'));
  // The existing Yes/No Windows dialog has no Cancel. Escape cannot quit, hide
  // or dismiss this decision screen; each effect requires a named button.
  panel.addEventListener('cancel', event => event.preventDefault());
  // A click on the native dialog's backdrop is retargeted to the dialog.
  // Do not let it drop keyboard focus from the current explicit choice.
  panel.addEventListener('pointerdown', event => {
    if (event.target === panel) event.preventDefault();
  });
  panel.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key === 'Tab' && document.activeElement === (event.shiftKey ? keep : quit)) {
      event.preventDefault();
      (event.shiftKey ? quit : keep).focus();
    }
  });

  Object.defineProperty(window, '__unoNativeClose', {value: Object.freeze({show, probe, dismiss})});
})();
