#!/usr/bin/env bash
# Runs every interface harness. A green build should mean the interface was
# exercised, not just compiled.
set -u
cd "$(dirname "$0")/../.."
# Chrome's video decoder can spike past the runner's memory during playback,
# and the OOM killer takes the whole job mid-harness with nothing printed.
# Swap absorbs the spike; the runner user has passwordless sudo. Say what the
# setup achieved: a silently failed swapoff looks exactly like a silent kill.
sudo fallocate -l 4G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
free -h
npm install --silent --no-audit --no-fund puppeteer-core >/dev/null 2>&1 || true
fail=0
run() {
  echo "--- $*"
  # A harness whose Chrome does not exit leaves an orphan renderer holding
  # hundreds of MB; ~55 launches later the runner runs out of memory and the
  # OOM killer takes the whole job mid-harness, with no FAILED line anywhere.
  # Each harness is bounded in time and the leftovers are reaped afterwards,
  # so one wedged run costs its own verdict, not the whole report.
  # -k 10: if the harness ignores SIGTERM, SIGKILL follows ten seconds later.
  # setsid: the harness gets its own process group, so whatever kills the
  # wedged group (the evidence is a harness SIGKILLed while this script's own
  # next echo never appeared) cannot take this script down with it.
  # A single retry follows on the cleaned slate, matching the close probe's
  # answer to the same class of runner flake.
  if ! setsid timeout -k 10 180 "$@"; then
    pkill -f "chrome.*--headless" 2>/dev/null
    pkill -f "chrome-headless-shell" 2>/dev/null
    echo "retrying once: $*"
    if ! setsid timeout -k 10 180 "$@"; then fail=1; echo "FAILED: $*"; fi
  fi
  pkill -f "chrome.*--headless" 2>/dev/null
  pkill -f "chrome-headless-shell" 2>/dev/null
}
start_stub() {
  python3 test/ui/stub.py "$1" "${2:-app}" >/tmp/stub-$1.log 2>&1 &
  echo $!
}
p1=$(start_stub 8901); sleep 1
run node test/ui/test.js http://127.0.0.1:8901/#peer=user:1
run node test/ui/window-close.js http://127.0.0.1:8901/
run node test/ui/logout-cleanup.js http://127.0.0.1:8901/
run node test/ui/logout-offline.js http://127.0.0.1:8901/#peer=user:1
run node test/ui/login-blocked.js http://127.0.0.1:8901/#peer=user:1
run node test/ui/order.js http://127.0.0.1:8901/#peer=user:1
run node test/ui/chat-load.js http://127.0.0.1:8901/#peer=user:1
run node test/ui/older-history-deletion.js http://127.0.0.1:8901/
run node test/ui/draft-navigation.js http://127.0.0.1:8901/
run node test/ui/chat-empty-states.js http://127.0.0.1:8901/#peer=user:1
run node test/ui/diagnostics.js http://127.0.0.1:8901/#peer=user:1
run node test/ui/catch-up-notice.js http://127.0.0.1:8901/#peer=user:1
run node test/ui/chat-search.js http://127.0.0.1:8901/#peer=user:1
run node test/ui/search-generation.js http://127.0.0.1:8901/
run node test/ui/deleted-account.js http://127.0.0.1:8901/
run node test/ui/chat-folders.js http://127.0.0.1:8901/
run node test/ui/folder-presentation.js http://127.0.0.1:8901/
run node test/ui/folder-context-menu.js http://127.0.0.1:8901/
run node test/ui/dialog-edits.js http://127.0.0.1:8901/
run node test/ui/bot-intro.js http://127.0.0.1:8901/
run node test/ui/peer-profile.js http://127.0.0.1:8901/
run node test/ui/account-switcher.js http://127.0.0.1:8901/
run node test/ui/signout-cache-warning.js http://127.0.0.1:8901/
run node test/ui/read-time-privacy.js http://127.0.0.1:8901/#peer=user:1
run node test/ui/my-profile.js http://127.0.0.1:8901/
run node test/ui/send-scope.js http://127.0.0.1:8901/
kill $p1 2>/dev/null

pent=$(python3 test/ui/stub.py 8922 app-entities >/tmp/stub-8922.log 2>&1 & echo $!); sleep 1
run node test/ui/entity-offsets.js http://127.0.0.1:8922/
kill $pent 2>/dev/null

pentall=$(python3 test/ui/stub.py 8923 app-entities-all >/tmp/stub-8923.log 2>&1 & echo $!); sleep 1
run node test/ui/entity-types.js http://127.0.0.1:8923/
kill $pentall 2>/dev/null

pblank=$(python3 test/ui/stub.py 8919 app-blanks >/tmp/stub-8919.log 2>&1 & echo $!); sleep 1
run node test/ui/message-blanks.js http://127.0.0.1:8919/
kill $pblank 2>/dev/null

# A call arrives as a service message. The card must name the call: direction,
# whether anyone picked up, how long it ran.
pcalls=$(start_stub 8945 app-calls); sleep 1
run node test/ui/call-details.js http://127.0.0.1:8945/#peer=user:1
kill $pcalls 2>/dev/null

pmedia=$(python3 test/ui/stub.py 8920 app-media >/tmp/stub-8920.log 2>&1 & echo $!); sleep 1
run node test/ui/message-media-drawn.js http://127.0.0.1:8920/
kill $pmedia 2>/dev/null

plive=$(python3 test/ui/stub.py 8921 app-live >/tmp/stub-8921.log 2>&1 & echo $!); sleep 1
run node test/ui/live-message.js http://127.0.0.1:8921/
kill $plive 2>/dev/null

p2=$(ORDER=desc python3 test/ui/stub.py 8902 app >/tmp/stub-8902.log 2>&1 & echo $!); sleep 1
run node test/ui/order.js http://127.0.0.1:8902/#peer=user:1
run node test/ui/chat-contrast.js http://127.0.0.1:8902/#peer=user:1
run node test/ui/composer-contrast.js http://127.0.0.1:8902/#peer=user:1
run node test/ui/color-themes.js http://127.0.0.1:8902/#peer=user:1
run node test/ui/update-notice.js http://127.0.0.1:8902/#peer=user:1
run node test/ui/attachment-review.js http://127.0.0.1:8902/#peer=user:1
run node test/ui/media-deadline.js http://127.0.0.1:8902/#peer=user:1
run node test/ui/markup-entities.js http://127.0.0.1:8902/#peer=user:1
run node test/ui/attachment-progress.js http://127.0.0.1:8902/#peer=user:1
run node test/ui/attachment-preview.js http://127.0.0.1:8902/#peer=user:1
run node test/ui/audio-send.js http://127.0.0.1:8902/#peer=user:1
run node test/ui/paste-image.js http://127.0.0.1:8902/#peer=user:1
kill $p2 2>/dev/null

p3=$(SEND_MODE=settle python3 test/ui/stub.py 8903 app >/tmp/stub-8903.log 2>&1 & echo $!); sleep 1
run node test/ui/send.js http://127.0.0.1:8903/#peer=user:1 settle
kill $p3 2>/dev/null
p4=$(SEND_MODE=silent python3 test/ui/stub.py 8904 app >/tmp/stub-8904.log 2>&1 & echo $!); sleep 1
run node test/ui/send.js http://127.0.0.1:8904/#peer=user:1 silent
kill $p4 2>/dev/null
p5=$(SEND_MODE=fail python3 test/ui/stub.py 8905 app >/tmp/stub-8905.log 2>&1 & echo $!); sleep 1
run node test/ui/send.js http://127.0.0.1:8905/#peer=user:1 fail
kill $p5 2>/dev/null

p6=$(start_stub 8906); sleep 1
run node test/ui/links-safety.js http://127.0.0.1:8906/#peer=user:1
run node test/ui/link-navigation.js
run node test/ui/folder-invite-update.js
# Self-contained: it serves web/static itself, with a folder whose rules exclude
# muted and read chats, so the preview and the applied filter can be compared.
run node test/ui/folder-preview.js
kill $p6 2>/dev/null

pinline=$(start_stub 8940 app-inline); sleep 1
run node test/ui/inline-keyboard.js http://127.0.0.1:8940/#peer=user:1
kill $pinline 2>/dev/null

# Two guards that were written and then never scheduled: links inside a
# conversation, and the login screens including the two-step password step.
plinks=$(start_stub 8916); sleep 1
run node test/ui/links.js http://127.0.0.1:8916/
kill $plinks 2>/dev/null

plogin=$(start_stub 8917 2fa); sleep 1
run node test/ui/login.js http://127.0.0.1:8917/
kill $plogin 2>/dev/null

p7=$(start_stub 8907); sleep 1
run node test/ui/media.js http://127.0.0.1:8907/#peer=user:1
run node test/ui/audio-playback.js http://127.0.0.1:8907/
run node test/ui/video-save.js http://127.0.0.1:8907/
run node test/ui/inline-media-recovery.js http://127.0.0.1:8907/#peer=user:1
run node test/ui/photo-viewer-recovery.js http://127.0.0.1:8907/#peer=user:1
run node test/ui/playback-unrelated-edit.js http://127.0.0.1:8907/#peer=user:1
run node test/ui/chat-keyboard.js http://127.0.0.1:8907/#peer=user:1
run node test/ui/chat-context-menu.js http://127.0.0.1:8907/#peer=user:1
run node test/ui/chat-actions.js http://127.0.0.1:8907/#peer=user:1
run node test/ui/message-context-menu.js http://127.0.0.1:8907/#peer=user:1
run node test/ui/video-context-menu.js http://127.0.0.1:8907/
run node test/ui/site-context-menu.js http://127.0.0.1:8907/#peer=user:1
run node test/ui/message-selection.js http://127.0.0.1:8907/#peer=user:1
kill $p7 2>/dev/null

p8=$(start_stub 8908); sleep 1
run node test/ui/vault.js http://127.0.0.1:8908/#peer=user:1
run node test/ui/download-progress.js http://127.0.0.1:8908/#peer=user:1
run node test/ui/vault-tmdb.js http://127.0.0.1:8908/#peer=user:1
kill $p8 2>/dev/null

parch=$(start_stub 8942); sleep 1
run node test/ui/archive-section.js http://127.0.0.1:8942/
kill $parch 2>/dev/null

# Opening an unread chat lands on its first unread message and stays unread
# until the messages are walked through: its own fixture, with a read floor
# far below the top of the chat.
punread=$(start_stub 8945 app-unread); sleep 1
run node test/ui/unread-jump.js http://127.0.0.1:8945/#peer=user:2
kill $punread 2>/dev/null

p9=$(start_stub 8909); sleep 1
run node test/ui/rtl.js http://127.0.0.1:8909/#peer=user:1
run node test/ui/message-width.js http://127.0.0.1:8909/#peer=user:1
run node test/ui/settings-keyboard.js http://127.0.0.1:8909/#peer=user:1
run node test/ui/settings-layout.js http://127.0.0.1:8909/#peer=user:1
run node test/ui/download-preferences.js http://127.0.0.1:8909/
kill $p9 2>/dev/null

p10=$(start_stub 8910); sleep 1
run node test/ui/ghost.js http://127.0.0.1:8910/#peer=user:1
kill $p10 2>/dev/null

p11=$(start_stub 8911); sleep 1
run node test/ui/keep.js http://127.0.0.1:8911/#peer=user:1
run node test/ui/delete-scope.js http://127.0.0.1:8911/#peer=user:1
kill $p11 2>/dev/null

p12=$(start_stub 8915); sleep 1
run node test/ui/premium.js http://127.0.0.1:8915/#peer=user:1
kill $p12 2>/dev/null

# The account's own premium flag is part of the status, so this group gets its
# own stub: the harness flips it mid-run to watch the same pill both ways.
p14=$(start_stub 8918 app-reactions); sleep 1
run node test/ui/custom-reaction-gate.js http://127.0.0.1:8918/#peer=user:1
kill $p14 2>/dev/null

# A bot answer Telegram marked as a dialog, and one it did not: the alert modal
# group needs the inline-keyboard stub, so it gets its own.
p15=$(start_stub 8919 app-inline); sleep 1
run node test/ui/alert-modal.js http://127.0.0.1:8919/#peer=user:1
kill $p15 2>/dev/null

# A quote jump into history the page has never loaded: its own stub, because
# that fixture serves a long history in pages.
p16=$(start_stub 8920 app-paged); sleep 1
run node test/ui/quote-jump.js http://127.0.0.1:8920/#peer=user:1
kill $p16 2>/dev/null

# Custom emoji are documents keyed by id, with their own message list and their
# own mode so the shared fixture is untouched.
p17=$(start_stub 8921 app-emoji); sleep 1
run node test/ui/custom-emoji-entities.js http://127.0.0.1:8921/#peer=user:1
kill $p17 2>/dev/null

# More custom emoji in one row than a request carries, a document that fails
# once, and an animated emoji that is video: their own mode and message.
p19=$(start_stub 8923 app-emoji-many); sleep 1
run node test/ui/custom-emoji-batch.js http://127.0.0.1:8923/#peer=user:1
kill $p19 2>/dev/null

# A gif and a video sticker play: their own mode, with their own messages and
# real video bytes on the media route.
p18=$(start_stub 8922 app-anim); sleep 1
run node test/ui/animations.js http://127.0.0.1:8922/#peer=user:1
kill $p18 2>/dev/null

# The product site is a static page, so it needs only a file server. It is
# checked because it is the first thing anyone sees.
python3 -m http.server 8666 --bind 127.0.0.1 --directory docs >/tmp/site-8666.log 2>&1 &
p_site=$!
sleep 1
run node test/ui/site.js http://127.0.0.1:8666
kill $p_site 2>/dev/null
run node test/ui/avatar.js
p13=$(start_stub 8913); sleep 1
run node test/ui/document-card.js http://127.0.0.1:8913/
run node test/ui/media-layout.js http://127.0.0.1:8913/#peer=user:1
run node test/ui/video-playback-recovery.js http://127.0.0.1:8913/#peer=user:1
kill $p13 2>/dev/null

run node test/ui/contract.js
# Three self-contained harnesses: each serves web/static itself, so they need
# no stub and no fixed port. They hold the states a theme can break to the same
# 4.5:1 bar the chat already holds its timestamps to, keep the message action
# row reachable without a mouse, and keep Ctrl+K navigable by keyboard.
run node test/ui/theme-state-contrast.js
run node test/ui/message-actions-keyboard.js
run node test/ui/search-filters.js
# Self-contained: new messages from the chats you are not reading, checked
# against mute, against the chat already on screen, and against opening a chat.
run node test/ui/notifications.js
# Self-contained: clearing the tab you are reading, and proving an archived
# chat is out of reach until you stand in Archive.
run node test/ui/mark-all-read.js
# Self-contained: a chat row says when it was last used, not just what time
# it was, in English and in Arabic.
run node test/ui/chat-row-times.js
run node test/ui/tab-unread-counts.js
# Self-contained: an album read as one post, timed once, sized, and a mixed
# album labelled as what it actually contains.
run node test/ui/albums.js
# Dice messages: a number wearing an animation. The stub serves real dice
# values, and the card must show the game's face and the number it landed on.
pdice=$(start_stub 8943 app-dice); sleep 1
run node test/ui/dice-values.js http://127.0.0.1:8943/#peer=user:1
kill $pdice 2>/dev/null
echo "harness result: $([ $fail -eq 0 ] && echo all passed || echo failures)"
exit $fail
