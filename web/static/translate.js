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

  // One entry per message that is showing a translation right now, so a second
  // press restores instead of asking the service again.
  const shown = new Map();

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

  function clear(message, row) {
    const state = shown.get(message.msg_id);
    const body = bodyOf(row);
    if (!state || !body) return;
    body.innerHTML = state.original;
    state.bar.remove();
    shown.delete(message.msg_id);
  }

  function paint(message, row, text, code) {
    const body = bodyOf(row);
    if (!body) return;
    const state = shown.get(message.msg_id) || { original: body.innerHTML };
    const bar = document.createElement('div');
    bar.className = 'translate-bar';
    const note = document.createElement('span');
    note.className = 'translate-note';
    note.textContent = t('Translated into {language}').replace('{language}', languageLabel(code));
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'translate-back';
    back.textContent = t('Show original');
    back.addEventListener('click', (event) => {
      if (!event.isTrusted) return;
      clear(message, row);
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
    // No isTrusted check here, unlike the buttons: choosing a language stores a
    // preference for this chat and asks again. It changes nothing outside the
    // window, and a picker that only answers a synthetic event is a picker that
    // is hard to drive from a keyboard or a test.
    picker.addEventListener('change', () => {
      rememberTarget(message.peer_key, picker.value);
      void run(message, row, picker.value);
    });
    // The providers that are not wired are named, not hidden: a person looking
    // for Google should find out why it is not there.
    const offline = PROVIDERS.filter((provider) => !provider.available).map((provider) => t(provider.label));
    const providers = document.createElement('span');
    providers.className = 'translate-providers';
    providers.textContent = t('Needs a key: {providers}').replace('{providers}', offline.join(', '));
    bar.append(note, back, picker, providers);
    body.textContent = text;
    body.after(bar);
    shown.set(message.msg_id, { ...state, bar });
  }

  async function run(message, row, code) {
    const body = bodyOf(row);
    if (!body || typeof message.text !== 'string' || !message.text.trim()) {
      toast(t('There is no text in this message to translate.'), true);
      return;
    }
    const lang = code || targetFor(message.peer_key);
    let answer = null;
    try {
      answer = await api('/api/translate', {
        method: 'POST',
        body: JSON.stringify({ peer: message.peer_key, ids: [message.msg_id], to_lang: lang }),
      });
    } catch (err) {
      // The core's own sentence is what the person needs: offline, a language it
      // will not take, or the service refusing the account all read differently.
      toast(err && err.message ? err.message : t('Could not translate this message.'), true);
      return;
    }
    const text = answer && answer.texts ? answer.texts[String(message.msg_id)] : '';
    if (!text) {
      toast(t('Could not translate this message.'), true);
      return;
    }
    // The row can be replaced while the answer is out: painting into a detached
    // row would show the translation of a message that is no longer there.
    if (!row.isConnected) return;
    paint(message, row, text, lang);
  }

  async function toggle(message, row) {
    if (shown.has(message.msg_id)) {
      clear(message, row);
      return;
    }
    await run(message, row, targetFor(message.peer_key));
  }

  return { toggle, clear, targetFor, defaultLang, languages: LANGUAGES, providers: PROVIDERS };
};
