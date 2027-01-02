'use strict';

const previews = {
  chats: {
    image: 'assets/demo-chat.webp',
    alt: 'The Uno chat workspace with an open sample conversation.',
    caption: 'Chat, keyboard navigation, and recent conversations in one window.',
  },
  vault: {
    image: 'assets/demo-vault.webp',
    alt: 'The Uno Vault displaying sample media series, seasons, quality choices and missing episodes.',
    caption: 'The Vault groups episodes and qualities, shows gaps, and keeps downloads in a queue.',
  },
  arabic: {
    image: 'assets/demo-arabic.webp',
    alt: 'Uno’s Arabic interface, with the chat list on the right and messages laid out right to left.',
    caption: 'The Arabic interface mirrors the window, while mixed-language messages stay readable.',
  },
  profile: {
    image: 'assets/demo-profile.webp',
    alt: 'A chat profile in Uno for a Telegram user, with Voice call and Video call buttons.',
    caption: 'A person’s profile carries the two call buttons, and so does the chat header beside search.',
  },
};

const controls = document.querySelector('.tour-controls');
const image = document.querySelector('#tour-image');
const caption = document.querySelector('#tour-caption');
controls.hidden = false;
controls.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-preview]');
  const choice = previews[button?.dataset.preview];
  if (!choice) return;
  for (const item of controls.querySelectorAll('button')) item.setAttribute('aria-pressed', String(item === button));
  image.src = choice.image;
  image.alt = choice.alt;
  caption.textContent = choice.caption;
});

async function showPublishedRelease() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4500);
  try {
    const response = await fetch('https://api.github.com/repos/Bilalmesk/uno/releases/latest', {
      headers: { Accept: 'application/vnd.github+json' },
      signal: controller.signal,
      credentials: 'omit',
    });
    if (!response.ok) return;
    const r = await response.json();
    if (r.draft || r.prerelease || !/^v\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(r.tag_name || '')) return;
    const tag = r.tag_name;
    const versionLine = document.querySelector('#release-version');
    const date = new Date(r.published_at);
    versionLine.textContent = Number.isFinite(date.getTime())
      ? tag + ' · ' + new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(date)
      : tag;
    const notes = typeof r.body === 'string' ? r.body.trim() : '';
    if (notes) {
      document.querySelector('#release-text').textContent = notes.length > 3000 ? notes.slice(0, 3000) + '…' : notes;
      document.querySelector('#release-notes').hidden = false;
    }
    for (const link of document.querySelectorAll('[data-release-link]')) {
      link.href = 'https://github.com/Bilalmesk/uno/releases/tag/' + tag;
    }
  } catch {
    // The static release link works even if GitHub's API is unavailable.
  } finally { clearTimeout(timeout); }
}
void showPublishedRelease();
