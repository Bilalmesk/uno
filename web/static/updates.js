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

  // Release notes are remote input. Recognize only our heading and list
  // conventions; all content remains text, never HTML or a navigation target.
  function renderNotes(release) {
    const target = byID('update-details-notes');
    const fragment = document.createDocumentFragment();
    const lines = (typeof release.notes === 'string' ? release.notes : '').trim().split(/\r?\n/);
    if (lines[0] === '# Uno ' + release.version || lines[0] === '# Uno v' + release.version) lines.shift();
    const element = (tag, value) => {
      const node = document.createElement(tag);
      node.dir = 'auto';
      if (value !== undefined) node.textContent = value;
      return node;
    };
    let paragraph = [];
    let list = null;
    const flush = () => {
      if (paragraph.length) fragment.append(element('p', paragraph.join('\n')));
      paragraph = [];
    };
    for (const line of lines) {
      const heading = /^#{2,3}\s+(.+)$/.exec(line);
      const item = /^[-*]\s+(.+)$/.exec(line);
      if (item) {
        flush();
        if (!list) {
          list = element('ul');
          fragment.append(list);
        }
        list.append(element('li', item[1]));
        continue;
      }
      list = null;
      if (!line.trim() || heading) flush();
      if (heading) fragment.append(element('h4', heading[1]));
      else if (line.trim()) paragraph.push(line);
    }
    flush();
    if (!fragment.childNodes.length) fragment.append(element('p', t('Read the release notes on GitHub.')));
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
