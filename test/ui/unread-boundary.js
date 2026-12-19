// Runs inside the real page. A calendar divider can share this boundary,
// but never skip another message (or an unrelated element) in the list.
function unreadBoundary() {
  const dividers = document.querySelectorAll('#messages > .divider.unread');
  if (dividers.length !== 1) return {label: null, id: null, calendar: false};
  const unread = dividers[0];
  let next = unread.nextElementSibling;
  const calendar = !!next?.matches('.divider:not(.unread)');
  if (calendar) next = next.nextElementSibling;
  return {
    label: unread.textContent.trim(),
    id: next?.matches('.msg[data-id]') ? Number(next.dataset.id) : null,
    calendar,
  };
}

// Run before the app starts. Move the stub's timestamps together so that its
// real message IDs, input ordering, and read floor stay exactly as served.
function fixFixtureDates(firstUnreadAt, firstUnreadId = 405) {
  const fetch = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const response = await fetch(...args);
    if (!response.ok || !response.url || new URL(response.url).pathname !== '/api/messages') return response;
    const data = await response.clone().json();
    const firstUnread = data.messages?.find(message => message.msg_id === firstUnreadId);
    if (!firstUnread) return response;
    const delta = firstUnreadAt - firstUnread.ts;
    return Response.json({
      ...data,
      messages: data.messages.map(message => ({ ...message, ts: message.ts + delta })),
    });
  };
}

const atMidnight = Date.UTC(2026, 11, 16, 0, 0, 30) / 1000;
const sameDay = Date.UTC(2026, 11, 16, 0, 13) / 1000;
module.exports = { unreadBoundary, fixFixtureDates, atMidnight, sameDay };
