/* Message shot: draw one message, or a run of selected messages, as a picture
   a person can copy or save and send on.

   The adapter supplies only freshly verified allowed messages and permanently
   redacted spoiler text. Unverified quotes are generic reply indicators, never
   raw quoted text. The adapter re-proves the exact source before export.

   The window is a dialog with a live preview, so every option is seen before
   it is saved. Options belong to the signed-in account, like the other display
   settings, and are kept in the page's own storage under the profile key. */

window.createMessageShot = function createMessageShot(deps) {
  const t = deps.t;
  const toast = deps.toast;
  const profileKey = deps.profileKey;
  const storeKey = 'uno-message-shot';
  const PAD = 20;
  const WIDTH = 640;
  const GAP = 8;

  // The four rows this covers: the action, the window, the options, the theme.
  // "Background" is the page behind the bubbles, which is what a shot looks
  // like pasted into a chat: off draws the bubbles on plain white.
  const DEFAULTS = {
    background: true, date: true, reactions: true, header: true,
    colourful: true, spoilers: false, theme: 'app', accent: '#8774e1',
  };

  let model = null;
  let blob = null;
  let lastFocus = null;
  let generation = 0;
  let busy = false;
  let actionFocus = null;

  const byId = (id) => document.getElementById(id);
  const box = () => byId('message-shot');
  const canvas = () => byId('message-shot-canvas');

  function options() {
    const out = { ...DEFAULTS };
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(profileKey(storeKey)) || 'null'); } catch (err) { saved = null; }
    if (!saved || typeof saved !== 'object') return out;
    for (const key of ['background', 'date', 'reactions', 'header', 'colourful']) {
      if (typeof saved[key] === 'boolean') out[key] = saved[key];
    }
    if (['app', 'light', 'dark', 'custom'].includes(saved.theme)) out.theme = saved.theme;
    if (/^#[0-9a-f]{6}$/i.test(String(saved.accent || ''))) out.accent = saved.accent;
    return out;
  }

  function keep(next) {
    try { localStorage.setItem(profileKey(storeKey), JSON.stringify(next)); } catch (err) { /* the window still works */ }
  }

  /* ---------- colours ---------- */

  function css(name, fallback) {
    const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return value || fallback;
  }

  // rgb reads the colours this file is handed: a hex from the stylesheet, a hex
  // from the accent picker, or a colour it mixed itself a moment ago.
  function rgb(colour) {
    const text = String(colour || '').trim();
    const parts = /^rgba?\(([^)]+)\)$/i.exec(text);
    if (parts) {
      const values = parts[1].split(',').map((v) => parseFloat(v));
      if (values.length >= 3 && values.slice(0, 3).every((v) => Number.isFinite(v))) return values.slice(0, 3);
      return [0, 0, 0];
    }
    const clean = text.replace('#', '');
    const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
    if (!/^[0-9a-f]{6}$/i.test(full)) return [0, 0, 0];
    return [0, 2, 4].map((at) => parseInt(full.slice(at, at + 2), 16));
  }

  function mix(a, b, ratio) {
    const first = rgb(a);
    const second = rgb(b);
    const at = Math.max(0, Math.min(1, ratio));
    return `rgb(${first.map((v, i) => Math.round(v * at + second[i] * (1 - at))).join(',')})`;
  }

  // palette answers the colours a shot is drawn in. "App" is the window's own
  // theme at the moment the shot is made; light and dark are fixed so a shot
  // reads the same whatever the app looks like; custom swaps only the accent,
  // which is the part of a theme that colours the bubbles a person sent.
  function palette(opt) {
    const app = {
      bg: css('--bg', '#212121'), panel: css('--panel', '#212121'),
      text: css('--text', '#ffffff'), muted: css('--muted', '#717579'),
      accent: css('--accent', '#8774e1'),
    };
    const light = { bg: '#e6ebee', panel: '#ffffff', text: '#000000', muted: '#707579', accent: '#3390ec' };
    const dark = { bg: '#0e1621', panel: '#17212b', text: '#ffffff', muted: '#7d8b99', accent: '#5eb5f7' };
    let base = app;
    if (opt.theme === 'light') base = light;
    else if (opt.theme === 'dark') base = dark;
    else if (opt.theme === 'custom') base = { ...app, accent: opt.accent };
    return {
      ...base,
      // The bubble a person sent: the accent laid over the panel, so it is the
      // accent's hue and still readable against the text colour.
      // A bubble someone else sent is the panel lifted a little towards the
      // text colour: the panel on its own is the same white as the light
      // theme's background, and the first light shot had no bubble around the
      // incoming messages at all.
      out: mix(base.accent, base.panel, 0.22),
      in: mix(base.text, base.panel, 0.06),
      onOut: base.text,
      onIn: base.text,
    };
  }

  /* ---------- drawing helpers ---------- */

  function rounded(ctx, x, y, w, h, r) {
    const radius = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + w - radius, y);
    ctx.arcTo(x + w, y, x + w, y + radius, radius);
    ctx.lineTo(x + w, y + h - radius);
    ctx.arcTo(x + w, y + h, x + w - radius, y + h, radius);
    ctx.lineTo(x + radius, y + h);
    ctx.arcTo(x, y + h, x, y + h - radius, radius);
    ctx.lineTo(x, y + radius);
    ctx.arcTo(x, y, x + radius, y, radius);
    ctx.closePath();
  }

  function wrap(ctx, text, maxWidth) {
    const lines = [];
    for (const paragraph of String(text || '').split('\n')) {
      if (!paragraph) { lines.push(''); continue; }
      let line = '';
      for (const word of paragraph.split(/(\s+)/)) {
        const candidate = line + word;
        if (line && ctx.measureText(candidate).width > maxWidth) {
          lines.push(line.trimEnd());
          line = word.trimStart();
        } else {
          line = candidate;
        }
      }
      lines.push(line.trimEnd());
    }
    return lines.length ? lines : [''];
  }

  // layoutLines wraps the whole message and remembers where each line starts,
  // so a spoiler is marked inside a line rather than wrapped on its own: a block
  // laid out from a separately wrapped fragment moved the line breaks around it
  // and made the hidden and revealed pictures two different shapes.
  function layoutLines(ctx, text, maxWidth) {
    const lines = [];
    let cursor = 0;
    for (const paragraph of String(text).split('\n')) {
      const start = cursor;
      cursor += paragraph.length + 1;
      if (!paragraph) { lines.push({ text: '', start }); continue; }
      const token = /(\S+|\s+)/g;
      let line = '';
      let lineStart = start;
      let at = start;
      let match;
      while ((match = token.exec(paragraph)) !== null) {
        const piece = match[0];
        if (/^\s+$/.test(piece)) { line += piece; at += piece.length; continue; }
        const candidate = line + piece;
        if (line.trim() && ctx.measureText(candidate).width > maxWidth) {
          lines.push({ text: line.replace(/\s+$/, ''), start: lineStart });
          lineStart = at;
          line = piece;
        } else {
          line = candidate;
        }
        at += piece.length;
      }
      lines.push({ text: line.replace(/\s+$/, ''), start: lineStart });
    }
    return lines;
  }

  function reactionRows(message) {
    if (typeof message.reactions !== 'string' || !message.reactions) return [];
    let parsed = null;
    try { parsed = JSON.parse(message.reactions); } catch (err) { return []; }
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((row) => ({
        label: row && row.emoji ? String(row.emoji) : (row && row.kind ? String(row.kind) : ''),
        count: row && Number.isFinite(row.count) ? row.count : 0,
      }))
      .filter((row) => row.label && row.count > 0);
  }

  const MEDIA_LABELS = {
    photo: 'Photo', video: 'Video', round: 'Video message', voice: 'Voice message',
    audio: 'Audio', sticker: 'Sticker', gif: 'Animation', file: 'File', page: 'Link preview',
  };

  function timeText(ts, withDate) {
    const date = new Date((Number(ts) || 0) * 1000);
    if (!Number.isFinite(date.getTime())) return '';
    const locale = deps.locale ? deps.locale() : 'en';
    try {
      return new Intl.DateTimeFormat(locale, withDate
        ? { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }
        : { hour: '2-digit', minute: '2-digit' }).format(date);
    } catch (err) {
      return date.toISOString().slice(withDate ? 0 : 11, withDate ? 10 : 16);
    }
  }

  function dayText(ts) {
    const date = new Date((Number(ts) || 0) * 1000);
    if (!Number.isFinite(date.getTime())) return '';
    const locale = deps.locale ? deps.locale() : 'en';
    try {
      return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', year: 'numeric' }).format(date);
    } catch (err) {
      return date.toISOString().slice(0, 10);
    }
  }

  function font(family, size, weight) {
    return `${weight || 400} ${size}px ${family}`;
  }

  // layout measures every block before anything is drawn, so the canvas is the
  // size of the shot rather than a fixed guess with empty space under it.
  function layout(opt, pal) {
    const family = getComputedStyle(document.body).fontFamily || 'sans-serif';
    const ctx = document.createElement('canvas').getContext('2d');
    const inner = WIDTH - PAD * 2;
    const blocks = [];
    let height = PAD;

    if (opt.header && model.title) {
      const count = model.messages.length;
      const subtitle = count > 1
        ? t('{count} messages').replace('{count}', new Intl.NumberFormat(deps.locale ? deps.locale() : 'en').format(count))
        : '';
      blocks.push({
        height: 30 + (subtitle ? 18 : 0),
        draw: (target, y) => {
          target.fillStyle = pal.text;
          target.font = font(family, 17, 600);
          target.textBaseline = 'top';
          target.fillText(String(model.title), PAD, y + 2, inner);
          if (subtitle) {
            target.fillStyle = pal.muted;
            target.font = font(family, 13, 400);
            target.fillText(subtitle, PAD, y + 24, inner);
          }
        },
      });
      height += 30 + (subtitle ? 18 : 0);
    }

    // The date is its own row so it can be turned off on its own, whether or
    // not the chat title is drawn above it.
    if (opt.date && !model.masked) {
      const label = dayText(model.messages[0] && model.messages[0].ts);
      if (label) {
        blocks.push({
          height: 26,
          draw: (target, y) => {
            target.fillStyle = pal.muted;
            target.font = font(family, 12, 400);
            target.textBaseline = 'top';
            target.fillText(label, PAD, y + 4, inner);
          },
        });
        height += 26;
      }
    }

    for (const message of model.messages) {
      const outgoing = message.out === true;
      const maxText = inner - 32;
      const name = String(message.sender || '');
      const showName = !outgoing && name && !message.grouped;
      const text = String(message.text || '');
      const body = layoutLines(ctx, text, maxText)
        .map((line) => ({ parts: [{ text: line.text }] }));
      const mediaLabel = message.media && MEDIA_LABELS[message.media] ? t(MEDIA_LABELS[message.media]) : '';
      const reply = message.reply && String(message.reply.text || '').trim() ? String(message.reply.text).trim() : '';
      const reactions = opt.reactions ? reactionRows(message) : [];
      const photo = message.photo && message.photo.width ? message.photo : null;

      const lineHeight = 20;
      const bodyHeight = body.length * lineHeight;
      // The last 16px are the time's own line: drawn over the text it would sit
      // on top of the words, which is what the first drawing of this window did.
      let bubbleHeight = 12 + bodyHeight + (model.masked ? 0 : 16);
      if (showName) bubbleHeight += 0;
      if (reply) bubbleHeight += 22;
      if (mediaLabel) bubbleHeight += 26;
      if (photo) bubbleHeight += Math.round(photo.height * ((inner - 32) / photo.width)) + 6;
      if (reactions.length) bubbleHeight += 30;
      // The time stays on every bubble: a message without one has no place in a
      // conversation. The date option adds the day above the messages instead.
      const stamp = model.masked ? '' : timeText(message.ts, false);

      // The bubble is as wide as its longest line, up to the window's width, so
      // a short message does not become a full-width panel.
      ctx.font = font(family, 15, 400);
      let widest = 0;
      for (const line of body) {
        let width = 0;
        for (const part of line.parts) width += ctx.measureText(part.text).width;
        widest = Math.max(widest, width);
      }
      if (reply) widest = Math.max(widest, 160);
      if (mediaLabel) widest = Math.max(widest, ctx.measureText(mediaLabel).width + 34);
      if (photo) widest = Math.max(widest, (inner - 32));
      ctx.font = font(family, 11, 400);
      widest = Math.max(widest, ctx.measureText(stamp).width + 30);
      const bubbleWidth = Math.min(inner, Math.max(140, Math.ceil(widest) + 32));

      const height0 = bubbleHeight + (showName ? 18 : 0) + GAP;
      blocks.push({
        height: height0,
        draw: (target, y) => {
          let top = y;
          if (showName) {
            target.textBaseline = 'top';
            target.font = font(family, 13, 600);
            target.fillStyle = opt.colourful ? senderColour(name, pal) : pal.accent;
            target.fillText(name, outgoing ? WIDTH - PAD - bubbleWidth : PAD + 4, top, bubbleWidth);
            top += 18;
          }
          const x = outgoing ? WIDTH - PAD - bubbleWidth : PAD;
          rounded(target, x, top, bubbleWidth, bubbleHeight, 14);
          target.fillStyle = outgoing ? pal.out : pal.in;
          target.fill();
          let cursor = top + 12;
          if (reply) {
            target.fillStyle = pal.accent;
            rounded(target, x + 12, cursor, 3, 16, 1.5);
            target.fill();
            target.fillStyle = outgoing ? pal.onOut : pal.muted;
            target.font = font(family, 12, 400);
            target.textBaseline = 'top';
            const one = wrap(target, reply, bubbleWidth - 46)[0] || '';
            target.fillText(one, x + 22, cursor + 2, bubbleWidth - 46);
            cursor += 22;
          }
          if (photo) {
            const drawWidth = bubbleWidth - 24;
            const drawHeight = Math.round(photo.height * (drawWidth / photo.width));
            try {
              target.drawImage(photo, x + 12, cursor, drawWidth, drawHeight);
            } catch (err) { /* a bitmap that cannot be drawn is left out, not faked */ }
            cursor += drawHeight + 6;
          }
          if (mediaLabel) {
            target.fillStyle = outgoing ? pal.onOut : pal.muted;
            target.font = font(family, 12, 600);
            target.textBaseline = 'top';
            target.fillText(mediaLabel, x + 12, cursor + 6, bubbleWidth - 24);
            cursor += 26;
          }
          target.font = font(family, 15, 400);
          target.textBaseline = 'top';
          for (const line of body) {
            let at = x + 16;
            for (const part of line.parts) {
              const width = target.measureText(part.text).width;
              target.fillStyle = outgoing ? pal.onOut : pal.onIn;
              target.fillText(part.text, at, cursor);
              at += width;
            }
            cursor += lineHeight;
          }
          if (reactions.length) {
            target.font = font(family, 12, 400);
            let at = x + 14;
            for (const row of reactions) {
              const label = `${row.label} ${row.count}`;
              const width = target.measureText(label).width + 18;
              rounded(target, at, cursor + 2, width, 22, 11);
              target.fillStyle = mix(pal.accent, outgoing ? pal.out : pal.in, 0.18);
              target.fill();
              target.fillStyle = outgoing ? pal.onOut : pal.text;
              target.fillText(label, at + 9, cursor + 7);
              at += width + 6;
            }
            cursor += 30;
          }
          target.font = font(family, 11, 400);
          target.fillStyle = outgoing ? mix(pal.onOut, pal.out, 0.65) : pal.muted;
          target.textAlign = 'right';
          target.fillText(stamp, x + bubbleWidth - 12, top + bubbleHeight - 16, bubbleWidth - 24);
          target.textAlign = 'left';
        },
      });
      height += height0;
    }

    return { blocks, width: WIDTH, height: height + PAD };
  }

  // senderColour gives each sender a stable hue, so two people in one shot are
  // told apart without a palette of names being kept anywhere.
  function senderColour(name, pal) {
    let hash = 0;
    for (let i = 0; i < name.length; i += 1) hash = (hash * 31 + name.charCodeAt(i)) % 360;
    const light = rgb(pal.panel).reduce((a, b) => a + b, 0) > 380;
    return `hsl(${hash}, ${light ? 55 : 70}%, ${light ? 42 : 72}%)`;
  }

  function setActions() {
    const disabled = !blob || busy;
    for (const id of ['message-shot-copy', 'message-shot-save']) {
      const button = byId(id);
      if (!button) continue;
      // Disabling a focused HTML button drops focus to the body. Keep Escape
      // and keyboard navigation in the preview while the fresh proof runs.
      if (disabled && !box()?.hidden && document.activeElement === button) {
        actionFocus = button;
        byId('message-shot-close')?.focus({ preventScroll: true });
      }
      button.disabled = disabled;
    }
    if (!disabled && actionFocus) {
      if (!box()?.hidden && document.activeElement === byId('message-shot-close') && actionFocus.isConnected) {
        actionFocus.focus({ preventScroll: true });
      }
      actionFocus = null;
    }
  }

  function render() {
    const target = canvas();
    if (!target || !model) return false;
    if (!model.current()) { close(false); return false; }
    const drawing = model;
    const revision = ++generation;
    blob = null;
    busy = false;
    setActions();
    const opt = options();
    const pal = palette(opt);
    const plan = layout(opt, pal);
    const scale = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    // Bound canvas allocation even for a pathological line/photo selection.
    if (plan.height > 3200 || plan.width * plan.height * scale * scale > 8 * 1024 * 1024) {
      toast(t('Could not confirm these messages for a shot.'), true);
      close(false);
      return false;
    }
    target.width = Math.round(plan.width * scale);
    target.height = Math.round(plan.height * scale);
    target.style.width = `${plan.width}px`;
    target.style.height = `${plan.height}px`;
    target.setAttribute('aria-label', t('Shot preview'));
    const ctx = target.getContext('2d');
    // The picture lays itself out left to right whatever the window does. In an
    // Arabic window the canvas inherits rtl, and canvas text drawn with an
    // inherited direction lays out from the anchor backwards, off the edge of
    // the picture: the first Arabic shot came out with the chat title cut in
    // half. The words inside are still Arabic; the box around them is not
    // mirrored.
    ctx.direction = 'ltr';
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    // A shot without a background is drawn on white: a transparent PNG pasted
    // into a dark chat is unreadable, and white is what a screenshot of a chat
    // looks like anyway.
    ctx.fillStyle = opt.background ? pal.bg : '#ffffff';
    ctx.fillRect(0, 0, plan.width, plan.height);
    let y = PAD;
    for (const block of plan.blocks) {
      block.draw(ctx, y);
      y += block.height;
    }
    try {
      target.toBlob((made) => {
        if (model !== drawing || generation !== revision) return;
        if (!drawing.current() || !made || made.type !== 'image/png') { close(false); return; }
        blob = made;
        setActions();
      }, 'image/png');
    } catch {
      close(false);
      return false;
    }
    return true;
  }

  /* ---------- the window ---------- */

  function paintOptions() {
    const opt = options();
    const root = box();
    if (!root) return;
    for (const input of root.querySelectorAll('[data-shot-option]')) {
      const key = input.dataset.shotOption;
      const masked = model?.masked && ['date', 'header', 'colourful'].includes(key);
      input.disabled = key === 'spoilers' || !!masked;
      input.checked = !input.disabled && opt[key] === true;
      if (masked) input.title = t('Streamer mode hides identifying details.');
      else input.removeAttribute('title');
    }
    const theme = root.querySelector('[data-shot-theme]');
    if (theme) theme.value = opt.theme;
    const accent = root.querySelector('[data-shot-accent]');
    if (accent) {
      accent.value = opt.accent;
      accent.disabled = opt.theme !== 'custom';
    }
  }

  function open(next) {
    if (!next || !Array.isArray(next.messages) || !next.messages.length ||
        typeof next.current !== 'function' || typeof next.authorize !== 'function' || !next.current()) {
      toast(t('There is nothing to draw.'), true);
      return false;
    }
    const root = box();
    if (!root) return false;
    model = next;
    lastFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    paintOptions();
    root.hidden = false;
    root.dataset.open = '1';
    if (!render()) return false;
    // Copy is disabled until the exact PNG is ready.
    byId('message-shot-close')?.focus({ preventScroll: true });
    return true;
  }

  function close(restore) {
    const root = box();
    if (!root) return;
    const previous = model;
    ++generation;
    root.hidden = true;
    delete root.dataset.open;
    model = null;
    blob = null;
    busy = false;
    actionFocus = null;
    // Clear the actual bitmap, not just the dialog's visibility.
    const target = canvas();
    if (target) { target.width = 1; target.height = 1; }
    previous?.messages.forEach(m => m.photo?.close());
    previous?.onClose?.();
    setActions();
    if (restore && lastFocus && lastFocus.isConnected) lastFocus.focus({ preventScroll: true });
    lastFocus = null;
  }

  function bind() {
    const root = box();
    if (!root) return;
    byId('message-shot-close')?.addEventListener('click', () => close(true));
    byId('message-shot-copy')?.addEventListener('click', (event) => {
      if (!event.isTrusted || busy || !blob || !model) return;
      if (!model.current()) { close(false); return; }
      if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
        toast(t('Could not copy the image.'), true);
        return;
      }
      const drawing = model, revision = generation, png = blob;
      const current = () => model === drawing && generation === revision && blob === png && drawing.current();
      busy = true;
      setActions();
      // Initiate clipboard permission within the trusted gesture, but give it
      // no PNG bytes until the asynchronous exact-source proof succeeds.
      const authorized = (async () => {
        if (!current() || !await drawing.authorize() || !current()) {
          if (model === drawing && generation === revision) {
            const show = drawing.current();
            close(false);
            if (show) toast(t('Could not confirm these messages for a shot.'), true);
          }
          throw new Error('shot proof expired');
        }
        return png;
      })();
      authorized.catch(() => {});
      let writing;
      try { writing = navigator.clipboard.write([new ClipboardItem({ 'image/png': authorized })]); }
      catch { writing = Promise.reject(new Error('clipboard unavailable')); }
      Promise.resolve(writing).then(
        () => { if (current()) toast(t('Copied')); },
        () => { if (model === drawing && generation === revision) toast(t('Could not copy the image.'), true); },
      ).finally(() => {
        if (model === drawing && generation === revision) { busy = false; setActions(); }
      });
    });
    byId('message-shot-save')?.addEventListener('click', async (event) => {
      if (!event.isTrusted || busy || !blob || !model) return;
      const drawing = model, revision = generation, png = blob;
      const current = () => model === drawing && generation === revision && blob === png && drawing.current();
      busy = true;
      setActions();
      try {
        if (!current() || !await drawing.authorize() || !current()) {
          if (model === drawing && generation === revision) {
            close(false);
            toast(t('Could not confirm these messages for a shot.'), true);
          }
          return;
        }
        let url, link;
        try {
          url = URL.createObjectURL(png);
          link = document.createElement('a');
          link.href = url;
          link.download = `uno-shot-${drawing.messages[0].id}.png`;
          link.hidden = true;
          document.body.append(link);
          if (current()) {
            link.click();
            // The browser owns the subsequent download. A click does not
            // establish that a file was accepted or saved on disk.
            toast(t('Shot download requested.'));
          }
        } catch {
          if (current()) toast(t('Could not request the shot download.'), true);
        } finally {
          link?.remove();
          if (url) setTimeout(() => URL.revokeObjectURL(url), 10000);
        }
      } catch {
        if (model === drawing && generation === revision) {
          close(false);
          toast(t('Could not confirm these messages for a shot.'), true);
        }
      } finally {
        if (model === drawing && generation === revision) { busy = false; setActions(); }
      }
    });
    root.addEventListener('change', (event) => {
      const opt = options();
      const target = event.target;
      if (!(target instanceof HTMLElement) || !model || target.disabled ||
          target.dataset.shotOption === 'spoilers') return;
      if (!model.current()) { close(false); return; }
      if (target.dataset.shotOption) opt[target.dataset.shotOption] = target.checked === true;
      else if (target.matches('[data-shot-theme]')) opt.theme = target.value;
      else if (target.matches('[data-shot-accent]')) opt.accent = target.value;
      else return;
      keep(opt);
      paintOptions();
      render();
    });
    root.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close(true);
      }
    });
    document.addEventListener('keydown', (event) => {
      // A native permission prompt or browser focus transition can leave
      // focus outside the non-modal preview. Escape still closes the shot.
      if (!root.hidden && event.key === 'Escape') {
        event.preventDefault();
        close(true);
      }
    });
    document.addEventListener('pointerdown', (event) => {
      if (!root.hidden && !root.contains(event.target)) close(false);
    });
  }

  return { open, close, bind, render };
};
