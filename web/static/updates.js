/* Uno release notices. This does not fetch or execute an installer. */
const unoUpdates = (() => {
  const keys = {
    installed: 'uno-release-seen',
    dismissed: 'uno-release-dismissed',
    checked: 'uno-release-checked',
    // The daily check is on unless it is turned off. The manual button below
    // works either way: the switch is about Uno going to GitHub on its own.
    auto: 'uno-release-auto',
  };
  let activeVersion = '';
  let notice = null;
  let detail = null;
  let detailReturn = null;
  const byID = (id) => document.getElementById(id);
  const read = (key) => { try { return localStorage.getItem(key) || ''; } catch { return ''; } };
  const write = (key, value) => { try { localStorage.setItem(key, value); } catch { /* local preference is optional */ } };
  const valid = (value) => /^(0|[1-9]\d{0,9})\.(0|[1-9]\d{0,9})\.(0|[1-9]\d{0,9})$/.test(value || '');
  const newer = (a, b) => {
    if (!valid(a) || !valid(b)) return false;
    const lhs = a.split('.').map(Number);
    const rhs = b.split('.').map(Number);
    for (let i = 0; i < 3; i++) if (lhs[i] !== rhs[i]) return lhs[i] > rhs[i];
    return false;
  };
  const text = (id, value) => { byID(id).textContent = value; };

  // Release notes are remote input: a GitHub release body, written by us but
  // fetched over the network, and it carries markdown and inline HTML both.
  // Neither is trusted. The body is parsed once and rebuilt node by node from a
  // whitelist; every attribute is dropped except an https image and an http(s)
  // link, and an element outside the list is dropped rather than printed.
  const NOTE_TAGS = new Set(['P', 'BR', 'STRONG', 'EM', 'B', 'I', 'CODE', 'A', 'IMG',
    'H1', 'H2', 'H3', 'UL', 'OL', 'LI', 'BLOCKQUOTE']);
  const SAFE_LINK = /^https?:\/\//i;

  function safeNode(node, doc, links) {
    if (node.nodeType === Node.TEXT_NODE) return doc.createTextNode(node.nodeValue);
    if (node.nodeType !== Node.ELEMENT_NODE) return null;
    const tag = node.tagName;
    // A script, a style or an embedded frame is dropped with everything inside
    // it: its text is not words anybody wrote to be read.
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'IFRAME' || tag === 'OBJECT' || tag === 'EMBED') return null;
    if (!NOTE_TAGS.has(tag)) {
      const frag = doc.createDocumentFragment();
      for (const child of node.childNodes) {
        const built = safeNode(child, doc, links);
        if (built) frag.append(built);
      }
      return frag.childNodes.length ? frag : null;
    }
    if (tag === 'IMG') {
      const src = node.getAttribute('src') || '';
      if (!/^https:\/\//i.test(src)) return null;
      const alt = (node.getAttribute('alt') || '').trim();
      // HTTPS is not a trust policy. A picture in a release note is served by
      // whoever wrote the note, and drawing it on open tells that host the
      // reader's address and that they opened this build's notes. The page's
      // own policy refuses remote pictures anyway, so the honest thing is the
      // same thing it does with every other remote address: a row that opens
      // the picture in the browser, and nothing fetched here at all.
      links.push({ href: src, label: alt ? t('Picture in the release notes') + ' · ' + alt : t('Picture in the release notes') });
      return null;
    }
    if (tag === 'A') {
      const href = node.getAttribute('href') || '';
      const label = (node.textContent || '').trim();
      // A link that wraps only a picture has no words of its own: the picture is
      // the whole of it, and it is checked before the words are.
      const picture = node.querySelector('img');
      if (picture) {
        const built = safeNode(picture, doc, links);
        if (built) return built;
      }
      if (!label) return null;
      // The sentence keeps the words and never the address: a link becomes a row
      // of its own underneath, which is the only thing that can be tapped.
      if (SAFE_LINK.test(href)) links.push({ href, label });
      return doc.createTextNode(label);
    }
    const el = doc.createElement(tag.toLowerCase());
    // Each block decides its own direction from its own first strong character:
    // an Arabic bullet sits right-to-left inside an English summary and the other
    // way round, and nothing has to be told which language it is in.
    el.dir = 'auto';
    for (const child of node.childNodes) {
      const built = safeNode(child, doc, links);
      if (built) el.append(built);
    }
    return el;
  }

  // Markdown, reduced to the shapes the notes actually use. Line by line, so a
  // run of "- " lines becomes one real list with real markers, a heading becomes
  // a heading and a line of prose becomes a paragraph - not one element per line.
  function markdownToHTML(text) {
    const inline = (value) => value
      .replace(/!\[([^\]]*)\]\((https:\/\/[^)\s]+)\)/g, '<img src="$2" alt="$1" draggable="false">')
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
      .replace(/`([^`]+)`/g, '<code>$1</code>');
    const out = [];
    let list = null;
    const close = () => {
      if (list) {
        out.push(`<ul>${list.join('')}</ul>`);
        list = null;
      }
    };
    for (const line of text.split('\n')) {
      const heading = /^\s*(#{1,6})\s+(.+)$/.exec(line);
      const item = /^\s*[-*]\s+(.+)$/.exec(line);
      if (item) {
        list = list || [];
        list.push(`<li>${inline(item[1].trim())}</li>`);
        continue;
      }
      close();
      // A section title is an h2 and a sub-section an h3, so a heading that only
      // names the ones under it is not mistaken for an empty section.
      if (heading) out.push(`<${heading[1].length <= 2 ? 'h2' : 'h3'}>${inline(heading[2].trim())}</${heading[1].length <= 2 ? 'h2' : 'h3'}>`);
      else if (line.trim()) out.push(`<p>${inline(line.trim())}</p>`);
    }
    close();
    return out.join('\n');
  }

  // The download lines are three sentences that say the same thing in three
  // ways: one installer line replaces them, and only when there is something
  // newer to install than what is running. They are matched as rows with an
  // address in them, never as words: a bullet that merely mentions the
  // installer is an improvement note, and the bullets beside it belong on the
  // page.
  const DOWNLOAD_LABEL = /^\s*(?:[-*+]\s+)?(?:\*\*)?(?:windows setup|windows msi installer|release manifest and checksums)(?:\*\*)?\s*:/i;
  const DOWNLOAD_ASSET = /\]\(\s*(?:https?:\/\/[^\s)]*\/releases\/download\/[^\s)]*|https?:\/\/[^\s)]+\.(?:exe|msi)(?:[?#][^\s)]*)?)\s*\)/i;
  const isDownloadRow = (line) => /\]\(/.test(line) && (DOWNLOAD_LABEL.test(line) || DOWNLOAD_ASSET.test(line));

  // Drop the download rows themselves, not the block they sit in: a section
  // with one download row and two real bullets keeps both bullets.
  const withoutDownloadRows = (block) => block.split('\n')
    .filter((line) => !isDownloadRow(line)).join('\n').trim();

  function renderNotes(release) {
    const target = byID('update-details-notes');
    const doc = document.implementation.createHTMLDocument('');
    const fragment = document.createDocumentFragment();
    const links = [];
    const raw = typeof release.notes === 'string' ? release.notes : '';

    // The first heading is the release's own title; the dialog already says it.
    const body = raw.replace(/^\s*#\s+Uno\s+v?[0-9.]+.*$/m, '').trim();
    const blocks = body.split(/\n{2,}/).map(withoutDownloadRows).filter((block) => block.trim());

    if (!blocks.length) {
      // Nothing to render: one sentence, and no version line pretending there is
      // something under it.
      const empty = doc.createElement('p');
      empty.textContent = t('Read the release notes on GitHub.');
      target.replaceChildren(empty);
      target.scrollTop = 0;
      return;
    }

    // Version and date first: the two facts a reader wants before the prose.
    const stamp = doc.createElement('p');
    stamp.className = 'notes-stamp';
    const when = typeof release.published === 'string' ? release.published : '';
    stamp.textContent = 'v' + release.version + (when ? ' · ' + when : '');
    fragment.append(stamp);

    const parsed = new DOMParser().parseFromString(markdownToHTML(blocks.join('\n\n')), 'text/html');
    for (const child of parsed.body.childNodes) {
      const built = safeNode(child, doc, links);
      if (built) fragment.append(built);
    }
    // A paragraph whose only content was an image that failed leaves a gap under
    // the line above it; nothing in it means nothing on the page.
    for (const block of [...fragment.querySelectorAll('p')]) {
      if (!block.textContent.trim() && !block.querySelector('img')) block.remove();
    }
    // A heading whose section rendered nothing is worse than an absent section:
    // the section here was a picture that removed itself. The heading goes with
    // its empty body.
    const level = (el) => (/^H([1-3])$/.test(el.tagName) ? Number(el.tagName[1]) : 0);
    for (const heading of [...fragment.querySelectorAll('h2, h3')]) {
      const next = heading.nextElementSibling;
      // A deeper heading under it means it has a section, even an empty one.
      if (next && level(next) > level(heading)) continue;
      if (!next || level(next) > 0) { heading.remove(); continue; }
      let body = next;
      let empty = true;
      while (body && !level(body)) {
        if (body.textContent.trim() || body.querySelector('img, a')) { empty = false; break; }
        body = body.nextElementSibling;
      }
      if (empty) heading.remove();
    }
    // A bullet whose whole content was dropped (a script, an address that is not
    // https) leaves nothing to read, so it leaves no empty dot behind either.
    for (const item of [...fragment.querySelectorAll('li')]) {
      if (!item.textContent.trim() && !item.querySelector('img')) item.remove();
    }
    for (const list of [...fragment.querySelectorAll('ul, ol')]) {
      if (!list.querySelector('li')) list.remove();
    }
    // A break at the edge of a block is a blank line with nothing to separate:
    // the block above already ends where this one starts.
    for (const child of [...fragment.childNodes]) {
      if (child.nodeName === 'BR') child.remove();
    }
    for (const block of fragment.querySelectorAll('p, h2, h3, li, blockquote')) {
      while (block.firstChild && block.firstChild.nodeName === 'BR') block.firstChild.remove();
      while (block.lastChild && block.lastChild.nodeName === 'BR') block.lastChild.remove();
    }
    // Dropping an element leaves the space that was beside it: trim the edges of
    // every block so a line does not start with a gap.
    for (const block of fragment.querySelectorAll('li, p, h2, h3')) {
      const first = block.firstChild;
      if (first && first.nodeType === Node.TEXT_NODE) first.nodeValue = first.nodeValue.replace(/^\s+/, '');
      const last = block.lastChild;
      if (last && last.nodeType === Node.TEXT_NODE) last.nodeValue = last.nodeValue.replace(/\s+$/, '');
    }

    if (links.length) {
      const list = doc.createElement('ul');
      list.className = 'notes-links';
      for (const { href, label } of links.slice(0, 20)) {
        const item = doc.createElement('li');
        const anchor = doc.createElement('a');
        anchor.href = href;
        anchor.rel = 'noopener noreferrer';
        anchor.target = '_blank';
        anchor.textContent = label;
        item.append(anchor);
        list.append(item);
      }
      fragment.append(list);
    }

    if (newer(release.version, activeVersion)) {
      const line = doc.createElement('p');
      line.className = 'notes-installer';
      // It reads as something to press, because it is: the release page is where
      // the installer lives.
      const anchor = doc.createElement('a');
      anchor.href = typeof release.url === 'string' ? release.url : '';
      anchor.rel = 'noopener noreferrer';
      anchor.target = '_blank';
      const label = doc.createElement('span');
      label.textContent = t('Installer for this version') + ' · ' + release.version;
      // Every row in this list is the same kind of row and every one of them
      // opens the browser, so none of them carries a marker: a chevron on one
      // of three promised a screen inside the app that does not exist.
      anchor.append(label);
      anchor.title = t('Opens in your browser');
      line.append(anchor);
      fragment.append(line);
    }

    if (!fragment.childNodes.length) {
      const empty = doc.createElement('p');
      empty.textContent = t('Read the release notes on GitHub.');
      fragment.append(empty);
    }
    target.replaceChildren(fragment);
    target.scrollTop = 0;
  }

  function showNotice(kind, release) {
    notice = { kind, release };
    text('update-notice-title', t(kind === 'installed' ? 'Uno was updated' : 'Uno update available') + ' · ' + release.version);
    text('update-notice-open', t(kind === 'installed' ? 'What’s new' : 'View update'));
    byID('update-notice').hidden = false;
  }

  function showDetails(kind, release, launcher) {
    if (!release || !valid(release.version)) return;
    detail = release;
    text('update-details-title', t(kind === 'installed' ? 'What’s new' : 'Uno update available') + ' · ' + release.version);
    renderNotes(release);
    const dlg = byID('update-details');
    if (!dlg.open) {
      detailReturn = { launcher, before: document.activeElement };
      dlg.showModal();
    }
  }

  function manualCheckView(launcher) {
    const settings = byID('settings');
    const panel = byID('settings-panel-updates');
    let retired = false;
    const note = records => {
      // A close or a tab change retires the request even if Settings is
      // reopened or the Updates tab is selected again before it finishes.
      retired ||= records.some(({ target, oldValue }) => target === settings ? oldValue !== null : oldValue === null);
    };
    const watcher = new MutationObserver(note);
    watcher.observe(settings, { attributeFilter: ['open'], attributeOldValue: true });
    watcher.observe(panel, { attributeFilter: ['hidden'], attributeOldValue: true });
    const moved = ({ target }) => {
      // Disabling Check can briefly leave focus on the Settings container or
      // body. A move to another control, however, retires this check's modal.
      if (target !== launcher && target !== document.body && target !== settings && target !== panel) retired = true;
    };
    document.addEventListener('focusin', moved);
    return {
      current() {
        note(watcher.takeRecords());
        return !retired && settings.open && !panel.hidden;
      },
      stop() {
        watcher.disconnect();
        document.removeEventListener('focusin', moved);
      },
    };
  }

  async function check(launcher = null) {
    const current = activeVersion;
    if (!valid(current)) return;
    const button = byID('update-check');
    const status = byID('update-check-status');
    const view = launcher ? manualCheckView(launcher) : null;
    const pending = view ? t('Checking for Uno updates…') : '';
    button.disabled = true;
    if (view) status.textContent = pending;
    try {
      const result = await api('/api/updates/latest');
      if (current !== activeVersion) return;
      if (!result || result.current !== current) throw new Error('unexpected release result');
      write(keys.checked, current + ':' + Date.now());
      const latest = result.available;
      if (view && status.textContent === pending) status.textContent = '';
      if (!latest || !newer(latest.version, current)) {
        if (view?.current()) text('update-check-status', t('Uno is up to date.'));
        return;
      }
      if (view?.current()) {
        showDetails('available', latest, launcher);
      } else if (read(keys.dismissed) !== latest.version && notice?.kind !== 'installed') {
        showNotice('available', latest);
      }
    } catch {
      if (view && current === activeVersion && status.textContent === pending) {
        status.textContent = view.current() ? t('Could not check for Uno updates.') : '';
      }
    } finally {
      view?.stop();
      if (current === activeVersion) button.disabled = false;
    }
  }

  function start(current) {
    if (!valid(current) || activeVersion === current) return;
    activeVersion = current;
    byID('update-check').disabled = false;
    const previous = read(keys.installed);
    write(keys.installed, current);
    if (newer(current, previous)) {
      showNotice('installed', { version: current, notes: '' });
      void api('/api/updates/current').then((r) => {
        if (notice?.kind === 'installed' && notice.release.version === current && r?.version === current) {
          notice.release = r;
          if (byID('update-details').open && detail?.version === current) {
            renderNotes(r);
          }
        }
      }).catch(() => { /* Keep the exact-version release link available. */ });
    }
    const auto = byID('update-auto');
    if (auto) auto.checked = read(keys.auto) !== '0';
    const [checked, millis] = read(keys.checked).split(':');
    if (auto?.checked !== false && (checked !== current || Date.now() - Number(millis) >= 86400000)) void check();
  }

  function bind() {
    byID('update-check').addEventListener('click', event => { void check(event.currentTarget); });
    const auto = byID('update-auto');
    if (auto) {
      auto.addEventListener('change', () => {
        write(keys.auto, auto.checked ? '1' : '0');
        if (!auto.checked) text('update-check-status', t('Daily check off. The button still works.'));
      });
    }
    byID('update-notice-open').addEventListener('click', event => {
      if (notice) showDetails(notice.kind, notice.release, event.currentTarget);
    });
    byID('update-dismiss').addEventListener('click', () => {
      if (notice?.kind === 'available') write(keys.dismissed, notice.release.version);
      notice = null;
      byID('update-notice').hidden = true;
    });
    byID('update-release-page').addEventListener('click', () => {
      if (!detail || !valid(detail.version)) return;
      // Construct from our repository and a numeric version, not a clickable
      // link, script, or command supplied by remote release notes.
      openExternal('https://github.com/Bilalmesk/uno/releases/tag/v' + detail.version);
    });
    const dlg = byID('update-details');
    byID('update-close').addEventListener('click', () => dlg.close());
    dlg.addEventListener('close', () => {
      if (dlg.open) return;
      const returning = detailReturn;
      detail = detailReturn = null;
      const target = returning?.launcher;
      if (!target?.isConnected || target.disabled || !target.getClientRects().length) return;
      const active = document.activeElement;
      // The manual check disabled its launcher before opening the dialog,
      // so native restoration may return to the body or Settings instead.
      // Do not steal focus if it has already moved elsewhere after closing.
      if (active === document.body || active === returning.before || dlg.contains(active)) {
        target.focus({ preventScroll: true });
      }
    });
  }

  return { bind, start };
})();
