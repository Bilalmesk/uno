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

  function showNotice(kind, release) {
    notice = { kind, release };
    text('update-notice-title', t(kind === 'installed' ? 'Uno was updated' : 'Uno update available') + ' · ' + release.version);
    text('update-notice-open', t(kind === 'installed' ? 'What’s new' : 'View update'));
    byID('update-notice').hidden = false;
  }

  function showDetails(kind, release) {
    if (!release || !valid(release.version)) return;
    detail = release;
    text('update-details-title', t(kind === 'installed' ? 'What’s new' : 'Uno update available') + ' · ' + release.version);
    text('update-details-notes', release.notes || t('Read the release notes on GitHub.'));
    const dlg = byID('update-details');
    if (!dlg.open) dlg.showModal();
  }

  async function check(manual = false) {
    const current = activeVersion;
    if (!valid(current)) return;
    const button = byID('update-check');
    const status = byID('update-check-status');
    button.disabled = true;
    if (manual) text('update-check-status', t('Checking for Uno updates…'));
    try {
      const result = await api('/api/updates/latest');
      if (current !== activeVersion) return;
      if (!result || result.current !== current) throw new Error('unexpected release result');
      write(keys.checked, current + ':' + Date.now());
      const latest = result.available;
      if (!latest || !newer(latest.version, current)) {
        if (manual) text('update-check-status', t('Uno is up to date.'));
        return;
      }
      if (manual) {
        status.textContent = '';
        showDetails('available', latest);
      } else if (read(keys.dismissed) !== latest.version && notice?.kind !== 'installed') {
        showNotice('available', latest);
      }
    } catch {
      if (manual && current === activeVersion) text('update-check-status', t('Could not check for Uno updates.'));
    } finally {
      button.disabled = false;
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
            text('update-details-notes', r.notes || t('Read the release notes on GitHub.'));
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
    byID('update-check').addEventListener('click', () => { void check(true); });
    const auto = byID('update-auto');
    if (auto) {
      auto.addEventListener('change', () => {
        write(keys.auto, auto.checked ? '1' : '0');
        if (!auto.checked) text('update-check-status', t('Daily check off. The button still works.'));
      });
    }
    byID('update-notice-open').addEventListener('click', () => {
      if (notice) showDetails(notice.kind, notice.release);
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
    byID('update-close').addEventListener('click', () => byID('update-details').close());
  }

  return { bind, start };
})();
