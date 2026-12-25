/* Translate a message in place.

   Telegram's own translation is the only provider wired here: it runs over the
   account that is already signed in, needs no key and costs nothing per
   character. Google, Yandex and Microsoft are named in the picker and disabled,
   with the reason written beside them, because each one needs an API key the
   person has not given and bills per character.

   The translation is painted over the message and never stored: switching back
   puts the original markup back exactly as the chat drew it, so a spoiler stays
   a spoiler and bold stays bold. */

window.createTranslate = function createTranslate(deps) {
  const t = deps.t;
  const toast = deps.toast;
  const profileKey = deps.profileKey;
  const api = deps.api;

  // AyuGram offers five providers. One of them is free; the other four are not.
  const PROVIDERS = [
    { id: 'telegram', label: 'Telegram', available: true },
    { id: 'google', label: 'Google', available: false },
    { id: 'yandex', label: 'Yandex', available: false },
    { id: 'microsoft', label: 'Microsoft', available: false },
  ];

  const LANGUAGES = [
    { code: 'ar', label: 'Arabic' },
    { code: 'en', label: 'English' },
    { code: 'fr', label: 'French' },
    { code: 'de', label: 'German' },
    { code: 'es', label: 'Spanish' },
    { code: 'ru', label: 'Russian' },
    { code: 'tr', label: 'Turkish' },
  ];

  // Rows and their exact rendering generation own previews, never bare IDs.
  const shown = new Map();
  const captureScope = deps.captureScope;

  function languageLabel(code) {
    const found = LANGUAGES.find((row) => row.code === code);
    return found ? t(found.label) : code;
  }

  // defaultLang is the documented default: the window's own language when it is
  // one of the offered ones, English otherwise. A chat that has never been
  // translated reads this, rather than an empty box.
  function defaultLang() {
    const base = String(navigator.language || 'en').slice(0, 2).toLowerCase();
    return LANGUAGES.some((row) => row.code === base) ? base : 'en';
  }

  function targetFor(peer) {
    let saved = '';
    try { saved = localStorage.getItem(profileKey('uno-translate:' + peer)) || ''; } catch (err) { saved = ''; }
    return LANGUAGES.some((row) => row.code === saved) ? saved : defaultLang();
  }

  function rememberTarget(peer, code) {
    try { localStorage.setItem(profileKey('uno-translate:' + peer), code); } catch (err) { /* the window still works */ }
  }

  function bodyOf(row) {
    return row ? row.querySelector('.bubble .body') : null;
  }

  function visibleEntities(text, raw) {
    if (raw === '' || raw === '[]') return true;
    if (typeof raw !== 'string' || raw.length > 8192) return false;
    let spans;
    try { spans = JSON.parse(raw); } catch { return false; }
    if (!Array.isArray(spans) || !spans.length || spans.length > 64) return false;
    const boundary = i => i === text.length || !(text.charCodeAt(i) >= 0xdc00 && text.charCodeAt(i) <= 0xdfff);
    const styles = ['bold', 'italic', 'underline', 'strike', 'code'];
    return spans.every(e => e && styles.includes(e.t) &&
      Number.isSafeInteger(e.o) && Number.isSafeInteger(e.l) && e.o >= 0 && e.l > 0 &&
      e.o <= text.length && e.l <= text.length - e.o && boundary(e.o) && boundary(e.o + e.l)) &&
      JSON.stringify(spans.map(e => ({ t: e.t, o: e.o, l: e.l }))) === raw;
  }

  function visibleCaption(message) {
    const kind = message.media_kind;
    if (kind === '') return true;
    if (!['photo', 'file', 'video', 'audio'].includes(kind) ||
        typeof message.media_json !== 'string' || message.media_json.length > 65536) return false;
    try {
      const info = JSON.parse(message.media_json);
      // This is only UI eligibility. Numeric file identity, spoiler/timer and
      // current Telegram policy are verified by the core without sending a
      // file reference or relying on rounded JS IDs.
      return info?.kind === kind && !info.missing &&
        (Boolean(info.photo_id > 0) !== Boolean(info.doc_id > 0)) &&
        (!(info.photo_id > 0) || kind === 'photo');
    } catch { return false; }
  }

  function eligible(message) {
    return Boolean(message && typeof message.peer_key === 'string' &&
      Number.isSafeInteger(message.msg_id) && message.msg_id > 0 &&
      Number.isSafeInteger(message.edit_ts) && message.edit_ts >= 0 &&
      typeof message.text === 'string' && message.text.trim() &&
      visibleEntities(message.text, message.entities) && visibleCaption(message) &&
      !message.deleted && !message.hidden && !message.ttl && !message.auto_delete &&
      !message.pending && !message.failed && !message.local && message.noforwards !== 'protected');
  }

  function sameRevision(message, original) {
    return eligible(message) && message.peer_key === original.peer_key &&
      message.msg_id === original.msg_id && message.edit_ts === original.edit_ts &&
      message.text === original.text && message.entities === original.entities &&
      message.media_kind === original.media_kind && message.media_json === original.media_json &&
      message.noforwards === original.noforwards;
  }

  function ownsPaint(state) {
    return state.painted && state.body.childNodes.length === 1 &&
      state.body.firstChild === state.painted;
  }

  function ownsOriginal(state) {
    const children = state.body.childNodes;
    return children.length === state.original.length &&
      state.original.every((node, index) => children[index] === node);
  }

  function current(state) {
    try {
      return shown.get(state.row) === state && state.row.isConnected &&
        bodyOf(state.row) === state.body && state.scope() &&
        profileKey('uno-translate-scope') === state.profile &&
        sameRevision(state.message, state.revision) &&
        (state.painted ? ownsPaint(state) : ownsOriginal(state));
    } catch { return false; }
  }

  function dispose(state) {
    // Restore only our own text node and only while the original scope still
    // owns that exact body. On retirement, stale text must not remain visible;
    // never replace a newer renderer's content with saved old markup.
    const restore = current(state);
    shown.delete(state.row);
    state.request = null;
    state.bar?.remove();
    if (ownsPaint(state)) {
      if (restore) state.body.replaceChildren(...state.original);
      else state.body.replaceChildren();
    }
  }

  function retire(row) {
    for (const state of shown.values()) {
      if (!row || state.row === row) dispose(state);
    }
  }

  function prune() {
    for (const state of shown.values()) if (!current(state)) dispose(state);
  }

  function clear(message, row) {
    const state = shown.get(row);
    if (state && sameRevision(message, state.revision)) dispose(state);
  }

  function paint(state, text, code) {
    if (!current(state)) return;
    const bar = document.createElement('div');
    bar.className = 'translate-bar';
    const note = document.createElement('span');
    note.className = 'translate-note';
    const styled = state.revision.entities !== '' && state.revision.entities !== '[]';
    note.textContent = (styled ? t('Plain translation into {language}') : t('Translated into {language}'))
      .replace('{language}', languageLabel(code));
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'translate-back';
    back.textContent = t('Show original');
    back.addEventListener('click', (event) => {
      if (!event.isTrusted || state.bar !== bar) return;
      const restoreFocus = document.activeElement === back && current(state);
      dispose(state);
      // Explicit keyboard return to the original must not lose the reader's
      // place. Generic retirement never steals focus from a new view.
      if (restoreFocus && state.row.isConnected && document.activeElement === document.body) {
        state.row.tabIndex = -1;
        state.row.focus({ preventScroll: true });
      }
    });
    const picker = document.createElement('select');
    picker.className = 'translate-target';
    picker.setAttribute('aria-label', t('Translate into'));
    for (const language of LANGUAGES) {
      const option = document.createElement('option');
      option.value = language.code;
      option.textContent = t(language.label);
      option.selected = language.code === code;
      picker.append(option);
    }
    picker.addEventListener('change', () => {
      if (state.bar !== bar || !current(state)) return;
      if (!LANGUAGES.some(row => row.code === picker.value)) return;
      rememberTarget(state.revision.peer_key, picker.value);
      void run(state, picker.value);
    });
    const offline = PROVIDERS.filter(provider => !provider.available).map(provider => t(provider.label));
    const providers = document.createElement('span');
    providers.className = 'translate-providers';
    providers.textContent = t('Needs a key: {providers}').replace('{providers}', offline.join(', '));
    bar.append(note, back, picker, providers);
    // The old toolbar is removed even when changing the target language.
    const keepPickerFocus = state.bar?.querySelector('.translate-target') === document.activeElement;
    const keepBackFocus = state.bar?.querySelector('.translate-back') === document.activeElement;
    state.bar?.remove();
    state.bar = bar;
    state.code = code;
    state.painted = document.createTextNode(text);
    state.body.replaceChildren(state.painted);
    state.body.after(bar);
    if (keepPickerFocus) picker.focus({ preventScroll: true });
    else if (keepBackFocus) back.focus({ preventScroll: true });
  }

  // Only known core sentences are user-facing. An unexpected transport or
  // provider error is not a translated message and may contain private details.
  function translationFailure(err) {
    switch (err?.message) {
      case 'not connected to Telegram yet, try again in a moment': return t('not connected to Telegram yet, try again in a moment');
      case 'there is nothing to translate': return t('there is nothing to translate');
      case 'translation needs a two-letter language code': return t('translation needs a two-letter language code');
      case 'translate up to 10 messages at a time': return t('translate up to 10 messages at a time');
      case 'Telegram did not translate every message. Try again.': return t('Telegram did not translate every message. Try again.');
      case 'Telegram will not translate for this account right now.': return t('Telegram will not translate for this account right now.');
      case 'Could not confirm the original message for translation.': return t('Could not confirm the original message for translation.');
      case 'translation needs a chat, up to 10 messages and a language': return t('translation needs a chat, up to 10 messages and a language');
      case 'translation needs real message ids': return t('translation needs real message ids');
      default: return t('Could not translate this message.');
    }
  }

  function failCurrent(state, sentence) {
    toast(sentence, true);
    if (!state.painted) dispose(state);
    else {
      const picker = state.bar?.querySelector('.translate-target');
      if (picker) picker.value = state.code;
    }
  }

  async function run(state, lang) {
    if (!current(state)) return;
    const request = state.request = Symbol();
    const applies = () => current(state) && state.request === request;
    const source = state.revision;
    let answer;
    try {
      answer = await api('/api/translate', {
        method: 'POST',
        body: JSON.stringify({
          peer: source.peer_key, ids: [source.msg_id], to_lang: lang,
          sources: { [source.msg_id]: { text: source.text, edit_ts: source.edit_ts,
            entities: source.entities, media_kind: source.media_kind } },
        }),
      });
    } catch (err) {
      if (applies()) {
        failCurrent(state, translationFailure(err));
      }
      return;
    }
    if (!applies()) return;
    const text = answer?.texts?.[String(source.msg_id)];
    if (typeof text !== 'string' || !text.trim()) {
      failCurrent(state, t('Could not translate this message.'));
      return;
    }
    paint(state, text, lang);
  }

  async function toggle(message, row) {
    prune();
    if (shown.has(row)) {
      const state = shown.get(row);
      if (sameRevision(message, state.revision)) dispose(state);
      return;
    }
    const body = bodyOf(row);
    if (!body || !eligible(message) || body.textContent !== message.text || typeof captureScope !== 'function') {
      toast(t('Could not translate this message.'), true);
      return;
    }
    let scope;
    try { scope = captureScope(message, row); if (typeof scope !== 'function' || !scope()) return; }
    catch { return; }
    const state = {
      row, body, message, scope, revision: {
        peer_key: message.peer_key, msg_id: message.msg_id, edit_ts: message.edit_ts,
        text: message.text, entities: message.entities, media_kind: message.media_kind, media_json: message.media_json,
        noforwards: message.noforwards, ttl: message.ttl, deleted: message.deleted, hidden: message.hidden,
      },
      profile: profileKey('uno-translate-scope'),
      original: Array.from(body.childNodes), painted: null, bar: null, request: null,
    };
    shown.set(row, state);
    await run(state, targetFor(message.peer_key));
  }

  return { toggle, clear, retire, eligible, targetFor, defaultLang, languages: LANGUAGES, providers: PROVIDERS };
};
