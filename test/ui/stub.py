import base64
import json
import os, random, re, sys, threading as _threading, time as _t, http.server, socketserver
# do_GET rebinds _t for its own timestamps, so a sleep taken inside a request
# has to come from here, where the module is still the module. Called as
# _t.sleep it raised UnboundLocalError inside the try that swallows errors,
# and the tail of a held range never arrived at all.
_sleep = _t.sleep
from functools import partial
from urllib.parse import parse_qs, urlparse
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, '..', '..', 'web', 'static')


def core_version():
    # The fixture reports the version the core actually carries, read from the
    # core itself. A release that bumps the version cannot leave the fixture a
    # version behind, and a fixture that invents one is caught by
    # test/version_test.go instead of by a person reading a report.
    path = os.path.join(HERE, '..', '..', 'internal', 'server', 'server.go')
    with open(path, encoding='utf-8') as f:
        found = re.search(r'Version = "([0-9]+\.[0-9]+\.[0-9]+)"', f.read())
    if not found:
        raise SystemExit('the core version was not found in internal/server/server.go')
    return found.group(1)


VERSION = core_version()
MODE = sys.argv[2] if len(sys.argv) > 2 else 'app'
# The stall fixture is the media fixture with a video longer than the player's
# buffer and a gate on how much of it has arrived. Everything else about the
# page is the media one, so the mode is an alias rather than a second fixture.
STALL_MODE = MODE == 'app-stall'
if STALL_MODE:
    MODE = 'app-media'
# The long chat is a size fixture, not a behaviour one: how many messages to
# generate, and the seed that makes the run repeatable. See long_chat().
LONG_CHAT_N = int(os.environ.get("LONG_CHAT", "10000"))
LONG_CHAT_SEED = int(os.environ.get("LONG_CHAT_SEED", "1"))

# premium is the account's own Telegram Premium flag, not Uno's local look.
# /test/self-premium flips it so a harness can watch the same page both ways.
SELF = {"id": 5012345678, "first_name": "Bilal", "last_name": "", "username": "Bilalmesk", "phone": "+212 6 37 92 27 33", "photo_id": 0, "premium": False}
STATE_READY = {"state": "ready", "self": SELF, "has_api_id": True, "configured": True, "device_name": "Uno Desktop"}
STATE_PHONE = {"state": "need_phone", "has_api_id": True, "configured": True, "device_name": "Uno Desktop"}
STATE_2FA = {"state": "need_password", "has_api_id": True, "configured": True, "device_name": "Uno Desktop"}
STATE_SETUP = {"state": "unconfigured", "has_api_id": False, "configured": False, "device_name": "Uno Desktop"}
STATE_CODE = {"state": "need_code", "has_api_id": True, "configured": True, "device_name": "Uno Desktop",
              "code_channel": "sms", "code_length": 5, "can_call": True, "phone": "+212 600 000000"}
STATE_CODE_APP = dict(STATE_CODE, code_channel="app", can_call=False)
STATE_SIGNUP = {"state": "need_signup", "has_api_id": True, "configured": True, "device_name": "Uno Desktop",
                "phone": "+212 600 000000"}
STATE_2FA_HINT = dict(STATE_2FA, password_hint="the one with the cat")

# What a core that has just refused an upload and lost a thumbnail reports.
# The paste has to open with these, not with the message sample below them.
DIAGNOSTICS = {
    "failures": [
        {"op": "upload", "peer": "user:1", "size": 4194304, "mime": "image/png",
         "request_id": "up-1750000000", "error": "FILE_PART_INVALID: part 2 of 4 was refused at https://cdn.example/file/AQAD1234567890abcdefg/photo.png",
         "at": "2026-12-15T09:58:11Z"},
        {"op": "thumbnail", "peer": "user:2", "size": 0, "mime": "",
         "request_id": "thumb-user:2-411", "error": "FILE_REFERENCE_EXPIRED",
         "at": "2026-12-15T09:59:02Z"},
    ],
    "errors": [
        {"at": "2026-12-15T09:58:11Z", "level": "error", "op": "upload", "peer": "user:1",
         "msg": "refused: FILE_PART_INVALID: part 2 of 4 was refused"},
        {"at": "2026-12-15T09:59:02Z", "level": "error", "op": "thumbnail", "peer": "user:2",
         "msg": "message 411: FILE_REFERENCE_EXPIRED"},
    ],
    "log_level": "warn",
    "version": VERSION, "commit": "dev", "transport": "ipc", "data_dir": "/tmp/uno",
    "dialogs": 2, "peers": 2, "status": STATE_READY,
}

def peer(kind, i, title, username="", verified=False, bot=False):
    return {"key": f"{kind}:{i}", "kind": kind, "id": i, "access_hash": 0, "title": title,
            "username": username, "photo_id": 0, "photo_dc": 0, "bot": bot, "self": False,
            "verified": verified, "updated_at": 0}

P = {
  # The demo conversations the site shows are about real work: the main chat is
  # Uno itself, and every other row is one of Bilal's own projects.
  "user:1": {**peer("user", 1, "Bilal Meskine", "bilalmesk"), "status": "online", "status_at": 0},
  # Saved Messages is the account's own peer. It has to exist in the fixture:
  # without it the chat that shows the account's own scheduled queue is only
  # ever asserted, never opened.
  "user:5012345678": {**peer("user", 5012345678, "Saved Messages", ""), "self": True},
  "chat:3": peer("chat", 3, "Bilal, Karim & Hamza"),
  "user:2": peer("user", 2, "Karim El Yaagoubi", "karimel"),
  "user:6": peer("user", 6, "Hamza Amrani", "hamzaamrani"),
  "user:4": peer("user", 4, "Youssef Bouziani", "youssefb"),
  # Channels for the composer test. Telegram sends a channel object with no
  # rights at all in a dialog list, so the fixture carries one of each answer:
  # a broadcast channel this account cannot post in, a megagroup it can, and a
  # channel that never said - which must keep its composer.
  "channel:901": {**peer("channel", 901, "Uno Releases", "unoreleases"), "broadcast_post": False, "members": 128400},
  "channel:902": {**peer("channel", 902, "Uno Testers", "unotesters"), "group": True, "broadcast_post": True, "members": 47},
  # Telegram Tips has not said how many subscribers it has in the dialog list;
  # its profile does. Opening the profile is what fills the header in.
  "channel:903": peer("channel", 903, "Telegram Tips", "telegramtips"),
  # The discussion group under a channel post. A comment count opens this chat
  # at the post's own copy of itself, so the fixture has to be a chat the page
  # can actually open.
  "channel:904": {**peer("channel", 904, "Uno Releases Chat", "unoreleaseschat"), "group": True},
}

# What a live profile answers that the dialog list did not, by peer.
PROFILE_COUNTS = {"channel:903": 50000}
import time
now = int(time.time())
# A forum is a group Telegram runs as topics: one chat in this fixture is one, so
# the bar above its history has a topic to name. The flag lives on the peer, so
# every copy of that peer in an answer carries it.
if MODE == 'app-forum':
    P["channel:901"] = dict(P["channel:901"], group=True, forum=True)

DIALOGS = [
  {"peer": P["user:1"], "dialog": {"peer_key": "user:1", "pinned": True, "unread": 0, "top_message": 412, "folder": 0, "order_ts": now-60},
   "last": {"peer_key": "user:1", "msg_id": 412, "sender_key": "user:1", "ts": now-60, "text": "0.1.46 is on the releases page tonight, with the hashes", "media_kind": "", "media_json": "", "out": True, "reply_to": 0, "edit_ts": 0}},
  {"peer": P["chat:3"], "dialog": {"peer_key": "chat:3", "pinned": False, "unread": 4, "top_message": 88, "folder": 0, "order_ts": now-540},
   "last": {"peer_key": "chat:3", "msg_id": 88, "sender_key": "user:2", "ts": now-540, "text": "streamcue: the queue skips files it has already converted", "media_kind": "", "media_json": "", "out": False, "reply_to": 0, "edit_ts": 0}},
  {"peer": P["user:2"], "dialog": {"peer_key": "user:2", "pinned": False, "unread": 0, "top_message": 61, "folder": 0, "order_ts": now-1500},
   "last": {"peer_key": "user:2", "msg_id": 61, "sender_key": "user:2", "ts": now-1500, "text": "mihon-extensions: the source list loads again after the update", "media_kind": "", "media_json": "", "out": False, "reply_to": 0, "edit_ts": 0}},
  {"peer": P["user:6"], "dialog": {"peer_key": "user:6", "pinned": False, "unread": 0, "top_message": 51, "folder": 0, "order_ts": now-3600},
   "last": {"peer_key": "user:6", "msg_id": 51, "sender_key": "user:6", "ts": now-3600, "text": "ffmpeg-batch-convert: hardware encoding is the default now", "media_kind": "", "media_json": "", "out": False, "reply_to": 0, "edit_ts": 0}},
  {"peer": P["channel:901"], "dialog": {"peer_key": "channel:901", "pinned": False, "unread": 0, "top_message": 12, "folder": 0, "order_ts": now-700},
   "last": {"peer_key": "channel:901", "msg_id": 12, "sender_key": "channel:901", "ts": now-700, "text": "0.1.77 is on the releases page", "media_kind": "", "media_json": "", "out": False, "reply_to": 0, "edit_ts": 0}},
  {"peer": P["channel:902"], "dialog": {"peer_key": "channel:902", "pinned": False, "unread": 0, "top_message": 7, "folder": 0, "order_ts": now-800},
   "last": {"peer_key": "channel:902", "msg_id": 7, "sender_key": "user:2", "ts": now-800, "text": "the microphone works on my laptop too", "media_kind": "", "media_json": "", "out": False, "reply_to": 0, "edit_ts": 0}},
  {"peer": P["channel:903"], "dialog": {"peer_key": "channel:903", "pinned": False, "unread": 0, "top_message": 5, "folder": 0, "order_ts": now-1000},
   "last": {"peer_key": "channel:903", "msg_id": 5, "sender_key": "channel:903", "ts": now-1000, "text": "tip: hold the send button to schedule", "media_kind": "", "media_json": "", "out": False, "reply_to": 0, "edit_ts": 0}},
  {"peer": P["user:4"], "dialog": {"peer_key": "user:4", "pinned": False, "unread": 0, "top_message": 41, "folder": 0, "order_ts": now-9000},
   "last": {"peer_key": "user:4", "msg_id": 41, "sender_key": "user:4", "ts": now-9000, "text": "opencode-usage-tracker: the daily total was an hour off, fixed", "media_kind": "", "media_json": "", "out": False, "reply_to": 0, "edit_ts": 0}},
]
SAVED_MESSAGE = {"peer_key": "user:%d" % SELF["id"], "msg_id": 31, "sender_key": "user:%d" % SELF["id"],
                 "ts": now - 12000, "text": "note to self: the installer hash goes in the release",
                 "media_kind": "", "media_json": "", "out": True, "reply_to": 0, "edit_ts": 0}


def msg(i, ts, text, out=False, sender="user:1", kind="", mj="", reply=0):
    return {"peer_key": "user:1", "msg_id": i, "sender_key": sender, "ts": ts, "text": text,
            "media_kind": kind, "media_json": mj, "out": out, "reply_to": reply, "edit_ts": 0}
# The message the app-pinned fixture pins: it sits in the cached window, so the
# banner has something to preview and the jump has somewhere to land.
# Events an action hands back to the page over the event stream. The real core
# publishes Telegram's own update after it accepts a request, so a test that
# wants the authoritative path has to deliver it the same way rather than let
# the interface guess.
PENDING_EVENTS = []
# One queue per open event stream. An event is published to every stream that
# is open at that moment, the way the core publishes to every client of the
# account. A single shared queue looked equivalent and was not: when the page
# reconnects, the old stream's thread is still reading, so whichever thread pops
# an event first wins, and the one that lost is a stream nobody is listening to.
# That is how an unpin publish went missing and a banner harness timed out on
# one runner and passed on another.
SUBSCRIBERS = []
SUBSCRIBERS_LOCK = _threading.Lock()

# The stream can be taken down and brought back. That is the only way to produce
# a real gap: the page has to MISS events, not be handed a synthetic one. While
# it is down, /api/events closes as soon as it opens and every stream already
# open stops writing, the way a core that restarted would.
STREAM = {"down": False, "kills": 0}
STREAM_LOCK = _threading.Lock()

# A send that has not been answered yet. The page draws its own row the moment
# the reader presses send, and that row is the one a resync must never remove:
# it is a message they wrote, not one the server told the page about.
SEND_HELD = _threading.Event()
SEND_HELD.set()   # set means "the server answers": a send is only held on request

# The world as it is only inside the gap window. While this is armed, the added
# messages are withheld from every request that is not the window the page is
# showing, and the deleted ones are still served to those requests. So a row
# appearing (or leaving) IS the proof that the page re-read that window - the
# assertion does not depend on counting requests, which an unrelated read of the
# same endpoint would satisfy.
GAP_WORLD = {"armed": False, "added": [], "deleted": []}
# The cached unread answer as the core can produce it on a timeout: the exact
# first-unread anchor and the newest rows, with the rows between them missing.
CACHED_SPARSE = {"armed": False, "anchor": 601, "suffix": 632}
RELOAD_HOLD_LOCK = _threading.Lock()
RELOAD_HOLD = {"armed": False, "peer": "", "entered": 0, "pending": []}


def publish(name, payload):
    with SUBSCRIBERS_LOCK:
        for queue in SUBSCRIBERS:
            queue.append((name, payload))

# A window read that can be held open at a point the harness controls. Finding 1
# of the resync journal - a reply that lands after an event it predates - only
# bites when an event arrives while the read is in flight, so the interval has to
# be deterministic: hold the read, deliver the event, release. A sleep would make
# the case pass whenever the timing fell the wrong way.
WINDOW_HOLD = _threading.Event()
WINDOW_HOLD.set()
WINDOW_HOLD_LOCK = _threading.Lock()
WINDOW_HOLD_NEXT = {"armed": False}
WINDOW_HOLD_STATE = {"waiting": 0}

PINNED_MESSAGE_ID = 305

MESSAGES = [
  msg(401, now-7200, "did the login flow finally work with the two-step password?"),
  # A custom emoji reaction is a document, not an emoji, and its id is wider
  # than a JS number can hold: these keep the digits that would round away.
  {**msg(402, now-7180, "yes. code came through the app, then it asked for the password, then straight in", out=True),
   "reactions": '[{"doc_id": "5361600000000000002", "count": 1, "chosen": true}]'},
  {**msg(403, now-7100, "nice. and the history?"),
   "reactions": '[{"doc_id": "5361600000000000001", "count": 3, "chosen": false}]'},
  msg(404, now-7080, "loads 50 at a time when I scroll up, cached after that", out=True),
  {**msg(405, now-7020, "what about media", out=False), "reactions": '[{"emoji": "\ud83d\udc4d", "count": 2, "chosen": false}]'},
  msg(406, now-7000, "photos come down as thumbnails first, full size when you open one", out=True),
  msg(407, now-120, "send me the build when it finishes, I'll test it tonight", reply=404),
  # A message the other side deleted and Uno kept, with the text an edit replaced.
  {**msg(415, now-90, "forget I said that, wrong chat", sender="user:1"), "deleted": True, "deleted_at": now-30},
  {**msg(416, now-80, "the build is up, hashes on the release page", out=True), "prev_text": "the build is up, no hashes yet"},
  {**msg(408, now-60, 'Deploy is green and the build link is https://example.com/run, run make ship when ready', sender="user:1"), "entities": '[{"t": "bold", "o": 10, "l": 5}, {"t": "url", "o": 38, "l": 23}, {"t": "code", "o": 67, "l": 9}]'},
  # A hostile message: a url entity pointing at a javascript: scheme, and a
  # text-url entity doing the same. Neither may become a clickable link.
  {**msg(409, now-30, 'click javascript:alert(1) now', sender="user:1"), "entities": '[{"t": "url", "o": 6, "l": 22}, {"t": "texturl", "o": 6, "l": 22, "u": "javascript:alert(1)"}]'},
  {**msg(410, now-20, 'and file:///C:/Windows/System32/calc.exe here', sender="user:1"), "entities": '[{"t": "url", "o": 4, "l": 37}]'},
  # A photo, so the image path and the viewer are exercised rather than assumed.
  msg(411, now-10, "", kind="photo", mj='{"w": 320, "h": 200}'),
  # A video and a voice note, so playback is exercised: the card has to turn
  # into a real player, and the player has to load the URL the core hands out.
  msg(412, now-8, "", kind="video", mj='{"mime": "video/mp4", "size": 18754, "duration": 2, "name": "clip.mp4", "thumb_type": "m"}'),
  # A voice note arrives with the envelope its sender measured, so this one
  # carries one: the shape on the bubble is these bytes, not a drawing.
  # A message with a run of stacking marks: 30 of them on one letter, which is
  # what the stacked-mark filter is for. The stored text keeps all 30.
  msg(414, now-5, "zalgo" + "\u0301" * 30 + " end", sender="user:1"),
  msg(413, now-6, "", kind="voice", mj='{"mime": "audio/ogg", "size": 18754, "duration": 2, "waveform": "AQYMEhYaHR8fHhwZFRAKBAIIDhMXGx0fHx4bGBQOCQMECg8UGRweHx8dGhcSDQcBBQsRFhodHh8eHBoVEQsF"}'),
]

# A long chat for measurement, and the reason it is a mode rather than a fixture
# written out: every other chat here is about behaviour and the longest is 405
# messages, which puts 17 rows in the DOM. Anything that costs per row - a
# selector the engine checks against every loaded row, a layout pass over the
# window - needs hundreds of rows before it shows up at all, and a number quoted
# from a chat of that size is only useful to the next person if they can rebuild
# the same chat. Same seed, same rows, same order, same timestamps, every run.
#
# What it is not: these messages are plain text. A rule that only matters when a
# row holds a photo, a quote, a document, a poll or a kept deletion matches
# nothing here, so a measurement taken on this chat is the floor of such a
# rule's cost and never its ceiling. It is also not a throughput fixture: the
# point is rows in the DOM, not bytes on the wire.
LONG_CHAT_LINES = (
    "did the login flow finally work with the two-step password?",
    "yes. code came through the app, then it asked for the password, then straight in",
    "nice. and the history? loads 50 at a time when I scroll up, cached after that",
    "send me the build when it finishes, I'll test it tonight",
    "the queue skips files it has already converted, which is why the count looked off",
    "Deploy is green and the build link is in the run summary, ship it when ready",
    "ok",
    "one more thing: the window keeps its size between launches now",
)


def long_chat(n, seed=1, peer_key="user:1"):
    """n plain-text messages, newest last, the same on every run.

    The text is drawn from a fixed corpus with a seeded generator, and the
    timestamps come from a fixed epoch rather than from the clock, so two
    machines produce the same list and a comparison between two trees is not
    also a comparison between two fixtures.
    """
    rnd = random.Random(seed)
    t0 = 1735000000
    rows = []
    for i in range(1, n + 1):
        text = LONG_CHAT_LINES[rnd.randrange(len(LONG_CHAT_LINES))]
        # Every ninth message is a longer one, so the window holds a mix of row
        # heights rather than one uniform bubble.
        if i % 9 == 0:
            text = text + " " + LONG_CHAT_LINES[(i // 9) % len(LONG_CHAT_LINES)]
        rows.append(msg(i, t0 + i * 60, text, out=(i % 3 == 0), sender=peer_key))
    return rows


LONG = long_chat(LONG_CHAT_N, LONG_CHAT_SEED) if MODE == 'app-long' else []

# The quote jump's fixture: a long history served in pages, a reply whose
# original sits two pages back, and a reply whose original does not exist at all.
# The photo placeholder: one channel photo that carries Telegram's stripped
# preview and one that does not, so a test can show the placeholder is the photo
# when there is one and an honest empty box when there is not. The bytes are a
# real 16 by 10 JPEG, which is the shape a stripped preview has: enough for a
# browser to decode and blur, nothing anyone would look at directly.
MINI_JPEG = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABsSFBcUERsXFhceHBsgKEIrKCUlKFE6PTBCYFVlZF9VXVtqeJmBanGQc1tdhbWGkJ6jq62rZ4C8ybqmx5moq6T/2wBDARweHigjKE4rK06kbl1upKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKT/wAARCAAKABADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwCokPtUyQ+1SJUyVomRTmz/2Q=="
PLACEHOLDER_MESSAGES = MESSAGES[:2] + [
  {**msg(511, now-40, "", kind="photo",
         mj='{"w": 320, "h": 200, "minithumb": "%s"}' % MINI_JPEG)},
  msg(512, now-30, "", kind="photo", mj='{"w": 320, "h": 200}'),
]

PAGED = [msg(i, now - (500 - i) * 60, "history line %d" % i, out=(i % 3 == 0)) for i in range(300, 421)]
PAGED.append({**msg(421, now - 5, "that quote is old", sender="user:1"), "reply_to": 305})
PAGED.append({**msg(422, now - 4, "that quote is gone", sender="user:1"), "reply_to": 999})

# A message with two custom emoji entities. Its own list, in its own mode, so
# the shared fixture the other harnesses read keeps exactly what they assert.
EMOJI_TEXT = "premium \U0001F600 and a plain one \U0001F44D"
EMOJI_MESSAGES = MESSAGES + [
  {**msg(430, now - 3, EMOJI_TEXT, sender="user:1"),
   "entities": json.dumps([
       {"t": "custom", "o": 8, "l": 2, "doc": "5361600000000000001"},
       {"t": "custom", "o": 26, "l": 2, "doc": "5361600000000000002"},
   ])},
]

# A gif and a video sticker, in their own list and their own mode.
ANIM_MESSAGES = MESSAGES + [
  {**msg(431, now - 3, "look at this", sender="user:1"), "media_kind": "gif",
   "media_json": json.dumps({"mime": "video/mp4", "size": 18754, "w": 320, "h": 200, "duration": 2})},
  {**msg(432, now - 2, "", sender="user:1"), "media_kind": "sticker",
   "media_json": json.dumps({"mime": "video/webm", "size": 18754, "w": 512, "h": 512})},
  {**msg(433, now - 1, "", sender="user:1"), "media_kind": "sticker",
   "media_json": json.dumps({"mime": "image/webp", "size": 900, "w": 512, "h": 512})},
]

# Content protection, the way Telegram reports it on the message itself. Two
# messages of each kind, one protected and one not, so a test can show that the
# clipboard actions follow the flag rather than the message kind.
# A message this device holds but does not return in the page, and a reply that
# quotes it. The quote has to print its name and first line from the core's
# answer, because the message itself is not in the window.
HIDDEN_REPLY_TARGET = {"peer_key": "user:1", "msg_id": 900001, "sender_key": "user:2", "ts": now - 7200,
                       "text": "the message the reply quotes", "media_kind": "", "media_json": "",
                       "out": False, "reply_to": 0, "edit_ts": 0}
REPLY_TO_HIDDEN = {"peer_key": "user:1", "msg_id": 900, "sender_key": "user:1", "ts": now - 5,
                   "text": "a reply to something older", "media_kind": "", "media_json": "",
                   "out": True, "reply_to": 900001, "edit_ts": 0}
MESSAGES = [m for m in MESSAGES if m["msg_id"] != 900] + [REPLY_TO_HIDDEN]
# Messages this device has hidden, the way the core keeps them: the row stays in
# the cache and every page carries it flagged, so the choice survives a reload.
HIDDEN_MESSAGES = set()

PROTECTED_MESSAGES = MESSAGES[:3] + [
  msg(501, now-60, "an ordinary line anyone may copy"),
  {**msg(502, now-50, "this one must not be copied out"), "noforwards": "protected"},
  msg(503, now-40, "", kind="photo", mj='{"w": 320, "h": 200}'),
  {**msg(504, now-30, "", kind="photo", mj='{"w": 320, "h": 200}'), "noforwards": "protected"},
  # An ordinary photo whose original is a JPEG. Copy image has to work for the
  # format Telegram actually sends, and the clipboard here takes PNG.
  msg(506, now-25, "", kind="photo", mj='{"w": 320, "h": 200}'),
  # Never answered: the core says unknown once and allowed afterwards, so a test
  # can show that the action waits for the answer rather than guessing.
  {**msg(505, now-20, "the app has not checked this one yet"), "noforwards": "unknown"},
  # A photo whose answer never resolves: the save paths have to say what they
  # could not check, in both languages, and save nothing either way.
  {**msg(507, now-15, "", kind="photo", mj='{"w": 320, "h": 200}'), "noforwards": "unknown"},
]

# Entity offsets are UTF-16 code units, and the page slices JS strings with
# them. These messages put an emoji before a span, inside a span, an Arabic word
# with combining marks inside a link, and a custom emoji next to both, so a
# naive byte or code-point count lands on the wrong letters.
def _u16(text):
  return len(text.encode('utf-16-le')) // 2

def _span(text, sub, start=0):
  index = text.index(sub, start)
  return _u16(text[:index]), _u16(sub)

ENTITY_BEFORE = "\U0001F600 bold word here"
ENTITY_INSIDE = "start \U0001F600 end"
ENTITY_ARABIC = "انظر مَرْحَبًا هنا"
ENTITY_CUSTOM = "\U0001F600\U0001F600 done"
ENTITY_MESSAGES = [
  {**msg(490, now - 40, ENTITY_BEFORE, sender="user:1"),
   "entities": json.dumps([{"t": "bold", "o": _span(ENTITY_BEFORE, "bold word here")[0],
                            "l": _span(ENTITY_BEFORE, "bold word here")[1]}])},
  {**msg(491, now - 30, ENTITY_INSIDE, sender="user:1"),
   "entities": json.dumps([{"t": "bold", "o": _span(ENTITY_INSIDE, "\U0001F600 end")[0],
                            "l": _span(ENTITY_INSIDE, "\U0001F600 end")[1]}])},
  {**msg(492, now - 20, ENTITY_ARABIC, sender="user:1"),
   "entities": json.dumps([{"t": "texturl", "o": _span(ENTITY_ARABIC, "مَرْحَبًا")[0],
                            "l": _span(ENTITY_ARABIC, "مَرْحَبًا")[1],
                            "u": "https://example.com/greet"}])},
  {**msg(493, now - 10, ENTITY_CUSTOM, sender="user:1"),
   "entities": json.dumps([
     {"t": "custom", "o": 0, "l": 2, "doc": "5361600000000000001"},
     {"t": "custom", "o": 2, "l": 2, "doc": "5361600000000000002"},
     {"t": "bold", "o": _span(ENTITY_CUSTOM, "done")[0], "l": _span(ENTITY_CUSTOM, "done")[1]},
   ])},
]

# Every way a message can arrive and draw nothing, one message per class. This
# mode exists so a harness can assert that none of them renders as an empty
# bubble; it is not a fixture any other harness reads.
BLANK_MESSAGES = [
  # A link preview with an address and nothing else: no site name, no title and
  # no text of its own. It used to draw an empty bubble.
  {**msg(460, now - 60, "", sender="user:1"), "media_kind": "page",
   "media_json": json.dumps({"kind": "page", "url": "https://example.com/a/b?c=d"})},
  # A link preview with nothing at all, not even an address.
  {**msg(461, now - 50, "", sender="user:1"), "media_kind": "page",
   "media_json": json.dumps({"kind": "page"})},
  # A media kind this page has never heard of, the way a newer Telegram feature
  # would arrive.
  {**msg(462, now - 40, "", sender="user:1"), "media_kind": "giveaway",
   "media_json": json.dumps({"kind": "giveaway", "name": "Giveaway", "size": 0})},
  # A poll: known, and deliberately drawn as a card rather than a poll.
  {**msg(463, now - 30, "", sender="user:1"), "media_kind": "poll",
   "media_json": json.dumps({"kind": "poll"})},
  # An entity type the page does not know ("paidmedia" is not in its table; a
  # real future type rather than a garbage string), next to one it does.
  {**msg(464, now - 20, "bold and future", sender="user:1"),
   "entities": json.dumps([{"t": "bold", "o": 0, "l": 4}, {"t": "paidmedia", "o": 9, "l": 6}])},
  # A service message whose action the core did not map.
  {**msg(465, now - 10, "", sender="user:1"), "media_kind": "service",
   "media_json": json.dumps({"kind": "service", "name": "other"})},
  # Text that is only zero-width characters, which is no text at all.
  msg(466, now - 5, "\u200b\u200d\ufeff"),
]

# A phone call rides in as a service message. One message per shape the core
# can report, so a harness can assert each card says what happened to that
# call: which way it went, whether anyone picked up, why it ended, whether it
# was video and how long it ran. The shapes follow MessageActionPhoneCall and
# the PhoneCallDiscardReason variants, not the words the page happens to use.
def _call(i, info, out=False):
  return {**msg(i, now - 60 + i, "", sender="user:1", out=out), "media_kind": "service",
          "media_json": json.dumps(dict({"kind": "service"}, **info))}


CALL_MESSAGES = [
  # No discard reason or duration: direction is the only verified fact.
  _call(470, {"name": "callstarted", "call_direction": "in"}),
  # Answered, then ended after 75 seconds.
  _call(471, {"name": "callended", "call_direction": "out", "call_reason": "ended", "duration": 75}, out=True),
  # Nobody picked up, in each direction: missed is the incoming word, and the
  # caller's side is a call that went unanswered.
  _call(472, {"name": "callstarted", "call_direction": "in", "call_reason": "missed"}),
  _call(473, {"name": "callended", "call_direction": "out", "call_reason": "missed"}, out=True),
  # The line was engaged.
  _call(474, {"name": "callstarted", "call_direction": "in", "call_reason": "busy"}),
  # A normal hangup without a known duration, incoming voice and outgoing video.
  _call(475, {"name": "callended", "call_direction": "in", "call_reason": "ended"}),
  _call(476, {"name": "callended", "call_direction": "out", "call_reason": "ended", "video": True}, out=True),
  # The connection dropped, and the same in video.
  _call(477, {"name": "callended", "call_direction": "in", "call_reason": "disconnected"}),
  # Video, answered, one minute and a half.
  _call(478, {"name": "callended", "call_direction": "out", "duration": 90, "video": True}, out=True),
  # Video, missed.
  _call(479, {"name": "callstarted", "call_direction": "in", "video": True, "call_reason": "missed"}),
  # Answered and ended after five seconds: a real call with a short length.
  _call(480, {"name": "callended", "call_direction": "in", "duration": 5}),
  # Moved into a group call by Telegram.
  _call(481, {"name": "callended", "call_direction": "in", "call_reason": "migrated"}),
  # A service message that is not a call, so the call card cannot swallow
  # every service line it sees.
  {**msg(482, now + 1, "", sender="user:1"), "media_kind": "service",
   "media_json": json.dumps({"kind": "service", "name": "pinnedmessage"})},
]

# One message per media class, so a harness can assert that each draws
# something with a box rather than an empty bubble. A photo with no caption is
# legitimately text-free, which is why text alone cannot be the assertion.
def _media(i, kind, info):
  return {**msg(i, now - 100 + i, "", sender="user:1"), "media_kind": kind,
          "media_json": json.dumps({"kind": kind, **info})}

# The awkward shapes a message box has to derive itself from, rather than a
# frame the content is cropped into: a tall portrait, a wide panorama, an
# ordinary photo, a photo whose file is gone, and a forward that carries a photo
# wider than the bubble. The picture served for each one is generated at the
# declared size, so a crop is visible as a crop and not as a wrong aspect.
SHAPE_MESSAGES = [
  _media(470, "photo", {"w": 1080, "h": 1920}),
  _media(471, "photo", {"w": 2400, "h": 800}),
  _media(472, "photo", {"w": 1200, "h": 900}),
  _media(473, "photo", {"w": 1200, "h": 900, "missing": True}),
  {**_media(474, "photo", {"w": 1200, "h": 900}), "forwarded": 1,
   "forward_name": "MOON X Spider", "forward_key": ""},
  {**msg(475, now - 90, "A forward whose text is longer than the window is tall, " * 6 + "and it ends here.", sender="user:1"),
   "forwarded": 1, "forward_name": "LINK Moon XMAN", "forward_key": ""},
  {**_media(476, "photo", {"w": 1600, "h": 600}), "forwarded": 1,
   "forward_name": "Fresh Daily Updates", "forward_key": ""},
  # A forward whose caption carries a link no space can break, which is what
  # makes a bubble wider than the column unless the text is allowed to wrap.
  {**_media(477, "photo", {"w": 1280, "h": 1000}), "forwarded": 1,
   "forward_name": "MOON X Spider", "forward_key": "",
   "text": "Free File Downloads (Daily Updates!)\nDownload Here:\n"
           "https://telegra.ph/106K-Switzerland---46K-Latvia---46K-United-States---50.1K-South-Africa---54.7K-Sweden-12-21"},
  # The header is long enough to wrap, which is the state a card sized from its
  # header's max-content width gets wrong: the picture is laid out against one
  # width and the card settles on another.
  {**_media(478, "photo", {"w": 1280, "h": 1000}), "forwarded": 1,
   "forward_name": "MOON X Spider LINK Private Group VIP Official Mirror Channel Updates",
   "forward_key": ""},
]

MEDIA_MESSAGES = [
  _media(470, "photo", {"w": 320, "h": 240}),
  _media(471, "sticker", {"mime": "image/webp", "size": 900, "w": 512, "h": 512}),
  _media(472, "video", {"mime": "video/mp4", "size": 18754, "w": 320, "h": 200, "duration": 2}),
  _media(473, "gif", {"mime": "video/mp4", "size": 18754, "w": 320, "h": 200, "duration": 2}),
  _media(474, "round", {"mime": "video/mp4", "size": 9000, "w": 240, "h": 240, "duration": 3}),
  _media(475, "voice", {"mime": "audio/ogg", "size": 4000, "duration": 7}),
  _media(476, "audio", {"mime": "audio/mpeg", "size": 9000, "duration": 120, "name": "track.mp3"}),
  _media(477, "file", {"mime": "application/pdf", "size": 20000, "name": "lease.pdf"}),
  _media(478, "geo", {}),
  _media(479, "contact", {}),
  _media(480, "dice", {}),
  _media(481, "page", {"pending": True}),
]

# Dice messages carry the number they landed on, which is the whole point of
# the message: a die, a dart, a basketball and a slot machine, each with its
# result, plus one still rolling (value 0) and one with no game info at all.
# MessageMediaDice.Emoticon is the emoji character itself, as TDLib documents it.
# The fixture serves what Telegram sends, not a name the page happens to accept:
# a stub that agrees with the code proves nothing about the real payload.
def _poll(i, poll):
  return {**msg(i, now - 100 + i, "", sender="user:1"), "media_kind": "poll",
          "media_json": json.dumps({"kind": "poll", "poll": poll})}


def _option(n):
  return base64.b64encode(bytes([n, 0x40 + n])).decode()


POLL_OPEN = {
  "id": 9001,
  "question": "Where do we eat?",
  "answers": [{"text": "Café", "option": _option(1)},
              {"text": "Home", "option": _option(2)},
              {"text": "Street food", "option": _option(3)},
              {"text": "Skip lunch", "option": _option(4)}],
  "results": {"total": 4, "answers": [{"option": _option(1), "voters": 1},
                                      {"option": _option(2), "voters": 1},
                                      {"option": _option(3), "voters": 1},
                                      {"option": _option(4), "voters": 1}]},
  "public_voters": False,
}
POLL_CHOSEN = {
  "id": 9003,
  "question": "Tea or coffee?",
  "answers": [{"text": "Tea", "option": _option(5)}, {"text": "Coffee", "option": _option(6)}],
  "results": {"total": 5, "answers": [{"option": _option(5), "voters": 4, "chosen": True},
                                      {"option": _option(6), "voters": 1}]},
  "public_voters": True,
}
POLL_CLOSED = {
  "id": 9002,
  "question": "Where did we eat?",
  "answers": [{"text": "Café", "option": _option(7)}, {"text": "Home", "option": _option(8)}],
  "results": {"total": 9, "answers": [{"option": _option(7), "voters": 6}, {"option": _option(8), "voters": 3}]},
  "closed": True,
}
# Three equal answers are where rounding shows: floor alone gives 33/33/33 and
# loses a point, so the bars have to be handed the missing point back.
POLL_THIRDS = {
  "id": 9004,
  "question": "Which day?",
  "answers": [{"text": "Friday", "option": _option(9)},
              {"text": "Saturday", "option": _option(10)},
              {"text": "Sunday", "option": _option(11)}],
  "results": {"total": 3, "answers": [{"option": _option(9), "voters": 1},
                                      {"option": _option(10), "voters": 1},
                                      {"option": _option(11), "voters": 1}]},
}
POLL_QUIZ = {
  "id": 9005,
  "question": "Which one is a colour?",
  "quiz": True,
  "answers": [{"text": "Tuesday", "option": _option(12)}, {"text": "Green", "option": _option(13)}],
  "results": {"total": 2, "answers": [{"option": _option(12), "voters": 1}, {"option": _option(13), "voters": 1}]},
}
POLL_MULTI = {
  "id": 9006,
  "question": "Pick any you like",
  "multiple_choice": True,
  "answers": [{"text": "One", "option": _option(14)}, {"text": "Two", "option": _option(15)}],
  "results": {"total": 4, "answers": [{"option": _option(14), "voters": 2}, {"option": _option(15), "voters": 2}]},
}
# A partial result omits the account's own answer, so nothing may be marked
# chosen and the card must not claim the account has not voted.
POLL_PARTIAL = {
  "id": 9007,
  "question": "Lunch?",
  "answers": [{"text": "Soup", "option": _option(16)}, {"text": "Salad", "option": _option(17)}],
  "results": {"total": 6, "min": True, "answers": [{"option": _option(16), "voters": 4}, {"option": _option(17), "voters": 2}]},
}
# An answer whose text carries a link: clicking the link must navigate, not vote.
POLL_LINK = {
  "id": 9008,
  "question": "Read more?",
  "answers": [{"text": "https://core.telegram.org/api/poll", "option": _option(18),
               "entities": json.dumps([{"t": "url", "o": 0, "l": 31}])},
              {"text": "No", "option": _option(19)}],
  "results": {"total": 1, "answers": [{"option": _option(18), "voters": 1}, {"option": _option(19), "voters": 0}]},
}
# One answer and no changes. A full, empty result knows there is no vote yet, so
# the first answer is allowed; the same poll with a partial result is not.
POLL_NOREVOTE_EMPTY = {
  "id": 9009,
  "question": "One answer only",
  "revoting_disabled": True,
  "answers": [{"text": "Yes", "option": _option(20)}, {"text": "No", "option": _option(21)}],
  "results": {"total": 2, "answers": [{"option": _option(20), "voters": 1}, {"option": _option(21), "voters": 1}]},
}
POLL_NOREVOTE_PARTIAL = {
  "id": 9010,
  "question": "One answer, unknown state",
  "revoting_disabled": True,
  "answers": [{"text": "Yes", "option": _option(22)}, {"text": "No", "option": _option(23)}],
  "results": {"total": 4, "min": True, "answers": [{"option": _option(22), "voters": 2}, {"option": _option(23), "voters": 2}]},
}
# A subscribers-only poll is drawn and left alone.
POLL_RESTRICTED = {
  "id": 9011,
  "question": "Members only",
  "subscribers_only": True,
  "answers": [{"text": "In", "option": _option(24)}, {"text": "Out", "option": _option(25)}],
  "results": {"total": 2, "answers": [{"option": _option(24), "voters": 1}, {"option": _option(25), "voters": 1}]},
}
# A partial result that does carry the account's own answer: the mark is
# evidence even though the counts are not final, so the vote must be drawn.
POLL_PARTIAL_CHOSEN = {
  "id": 9012,
  "question": "Soup or salad?",
  "answers": [{"text": "Soup", "option": _option(26)}, {"text": "Salad", "option": _option(27)}],
  "results": {"total": 5, "min": True, "answers": [{"option": _option(26), "voters": 3, "chosen": True},
                                                   {"option": _option(27), "voters": 2}]},
}
# A quiz the account has already answered: Telegram says which answer is right
# and which one this account picked. The card has to show both marks, and the
# wrong one has to look wrong rather than merely unchosen.
POLL_QUIZ_ANSWERED = {
  "id": 9012,
  "question": "Which one is a colour?",
  "quiz": True,
  "answers": [{"text": "Tuesday", "option": _option(28)}, {"text": "Green", "option": _option(29)}],
  "results": {"total": 2, "answers": [{"option": _option(28), "voters": 1, "chosen": True},
                                      {"option": _option(29), "voters": 1, "correct": True}]},
}
POLL_HIDDEN_OPEN = {
  "id": 9013,
  "question": "Hidden until close?",
  "hide_results_until_close": True,
  "answers": [{"text": "Yes", "option": _option(30)}, {"text": "No", "option": _option(31)}],
  "results": {"total": 0, "answers": [{"option": _option(30), "voters": 0}, {"option": _option(31), "voters": 0}]},
}
POLL_HIDDEN_CLOSED = {
  "id": 9014,
  "question": "What was hidden?",
  "hide_results_until_close": True,
  "closed": True,
  "answers": [{"text": "Alpha", "option": _option(32)}, {"text": "Beta", "option": _option(33)}],
  "results": {"total": 7, "answers": [{"option": _option(32), "voters": 5}, {"option": _option(33), "voters": 2}]},
}
POLL_MESSAGES = [_poll(810, POLL_OPEN), _poll(811, POLL_CHOSEN), _poll(812, POLL_CLOSED), _poll(813, POLL_THIRDS),
                 _poll(814, POLL_QUIZ), _poll(815, POLL_MULTI), _poll(816, POLL_PARTIAL), _poll(817, POLL_LINK),
                 _poll(818, POLL_NOREVOTE_EMPTY), _poll(819, POLL_NOREVOTE_PARTIAL), _poll(820, POLL_RESTRICTED),
                 _poll(821, POLL_PARTIAL_CHOSEN), _poll(822, POLL_QUIZ_ANSWERED),
                 # Telegram named a poll and never sent its body. The card must say what it
                 # was rather than draw an empty one built out of nothing.
                 {**msg(823, now - 100 + 23, "", sender="user:1"), "media_kind": "poll",
                  "media_json": json.dumps({"kind": "poll"})},
                 _poll(824, POLL_HIDDEN_OPEN), _poll(825, POLL_HIDDEN_CLOSED)]
VOTES = []

DICE_MESSAGES = [
  {**_media(490, "dice", {"emoticon": "\U0001F3B2", "value": 4}), "text": ""},
  {**_media(491, "dice", {"emoticon": "\U0001F3AF", "value": 3}), "text": ""},
  {**_media(492, "dice", {"emoticon": "\U0001F3C0", "value": 5}), "text": ""},
  {**_media(493, "dice", {"emoticon": "\U0001F3B0", "value": 31}), "text": ""},
  {**_media(498, "dice", {"emoticon": "\U0001F3B0", "value": 64}), "text": ""},
  {**_media(494, "dice", {"emoticon": "\u26BD", "value": 2}), "text": ""},
  {**_media(495, "dice", {"emoticon": "\U0001F3B3", "value": 6}), "text": ""},
  {**_media(496, "dice", {"emoticon": "\U0001F3B2", "pending": True}), "text": ""},
  _media(497, "dice", {"kind": "dice"}),
]


# The live-arrival fixture: a long chat so the DOM window is exercised, and a
# chat that does not exist until a message arrives for it, which is the case a
# message with no dialog row used to disappear into.
LIVE_FILLER = [msg(1000 + i, now - (500 - i), "history line %d" % i, sender="user:1") for i in range(405)]
LIVE_NEW_PEER = "user:77"
LIVE_NEW_MESSAGE = {**msg(900, now, "arrived while you were elsewhere", sender=LIVE_NEW_PEER), "peer_key": LIVE_NEW_PEER}
LIVE_LATE_MESSAGE = msg(5000, now, "arrived while you were scrolled up", sender="user:1")

# The unread-jump fixture: a chat whose dialog carries a read floor far below
# its top message, so opening it must land on the first unseen message and the
# messages past the floor stay on the badge until they are scrolled into view.
# The unread fixture is the one that asserts a boundary - the divider sits on
# the first unseen message - so its clock is pinned rather than relative. Built
# from the wall clock, its 45-minute window straddled midnight for part of every
# hour, and a day divider then took the place the harness looks for: the same
# code passed at 00:04 and failed at 00:29. 2023-11-14 22:13:20 UTC keeps the
# whole window inside one day, whenever the suite runs.
# There are rows on both sides of the bounded around window (radius 20 around
# 601: 581..621), so the paging checks walk up through loadOlder and down
# through loadNewer (after=) against the same fixture.
UNREAD_NOW = 1700000000
UNREAD_DIALOG = {
  "peer": P["user:2"],
  "dialog": {"peer_key": "user:2", "pinned": False, "unread": 6, "unread_mark": False,
             "top_message": 640, "read_inbox": 600, "folder": 0, "order_ts": UNREAD_NOW-30},
  "last": {"peer_key": "user:2", "msg_id": 640, "sender_key": "user:2", "ts": UNREAD_NOW-30,
           "text": "the last of the unread ones", "media_kind": "", "media_json": "",
           "out": False, "reply_to": 0, "edit_ts": 0},
}
UNREAD_MESSAGES = [
  {**msg(i, UNREAD_NOW - (640 - i) * 60, "seen history %d" % i, out=(i % 4 == 0), sender="user:1"), "peer_key": "user:2"}
  for i in range(561, 601)
] + [
  {**msg(i, UNREAD_NOW - (640 - i) * 30, "unread message %d" % i, sender="user:2"), "peer_key": "user:2"}
  for i in range(601, 641)
]

# One message per entity type the vendored package carries, so the harness can
# assert the exact span each one renders as. Offsets are UTF-16 code units, the
# unit the page slices with.
def _ent_text(token):
  return "x " + token + " y"

def _ent(token, spec):
  text = _ent_text(token)
  start = len("x ".encode('utf-16-le')) // 2
  length = len(token.encode('utf-16-le')) // 2
  return text, dict(spec, o=start, l=length)

ENTITY_ALL = []
def _add(i, token, spec):
  text, ent = _ent(token, spec)
  ENTITY_ALL.append({**msg(i, now - 300 + i, text, sender="user:1"), "entities": json.dumps([ent])})

_add(500, "bold", {"t": "bold"})
_add(501, "italic", {"t": "italic"})
_add(502, "underline", {"t": "underline"})
_add(503, "strike", {"t": "strike"})
_add(504, "code", {"t": "code"})
_add(505, "pre", {"t": "pre", "lang": "go"})
_add(506, "quote", {"t": "quote"})
_add(507, "folded", {"t": "quote", "collapsed": True})
_add(508, "spoiler", {"t": "spoiler"})
_add(509, "https://example.com/a", {"t": "url"})
_add(510, "texturl", {"t": "texturl", "u": "https://example.com/t"})
_add(511, "someone@example.com", {"t": "email"})
_add(512, "+212637922733", {"t": "phone"})
_add(513, "@bilal", {"t": "mention"})
_add(514, "Bilal", {"t": "mention", "name": True})
_add(515, "#tag", {"t": "hashtag"})
_add(516, "$USD", {"t": "cashtag"})
_add(517, "/start", {"t": "command"})
_add(518, "4111111111111111", {"t": "bankcard"})
_add(519, "UQBxyz", {"t": "tonaddress"})
_add(520, "16 Dec 2026", {"t": "date", "date": 1765900000})
_add(521, "\U0001F600", {"t": "custom", "doc": "5361600000000000001"})
_add(522, "added", {"t": "diffadd"})
_add(523, "removed", {"t": "diffdel"})
_add(524, "changed", {"t": "diffreplace"})
_add(525, "future", {"t": "paidmedia"})

# Thirty distinct custom emoji in one message, one document that fails the
# first time it is asked for, and one animated emoji whose bytes only a video
# element can play. The batch used to stop at 24 and the failure used to be
# cached forever, so this fixture is what proves both.
MANY_TEXT = " ".join(["\U0001F600"] * 32)
# Each emoji is two UTF-16 units and a space separates them, so number i starts
# at 3i. The last two are the failing document and the animated one.
MANY_ENTITIES = [{"t": "custom", "o": 3 * i, "l": 2, "doc": str(5361600000000000101 + i)} for i in range(30)]
MANY_ENTITIES.append({"t": "custom", "o": 90, "l": 2, "doc": "5361600000000000201"})
MANY_ENTITIES.append({"t": "custom", "o": 93, "l": 2, "doc": "5361600000000000202"})
EMOJI_MANY_MESSAGES = MESSAGES + [
  {**msg(440, now - 3, MANY_TEXT, sender="user:1"), "entities": json.dumps(MANY_ENTITIES)},
]

# A paid star reaction: a count and no emoji and no document, which is the row
# the guard in reactionsToJSON used to drop. Its own mode, so the shared
# fixture keeps exactly what the other harnesses assert.
REACTION_MESSAGES = MESSAGES + [
  {**msg(441, now - 4, "that one deserves a paid star", sender="user:2"),
   "reactions": '[{"kind": "paid", "count": 5, "chosen": false}]'},
]

# A channel post's comment count is a door; a forum topic's reply count is the
# same number and is not. One of each here, plus a post with no counter at all,
# so the harness can tell the three apart in the DOM rather than by reading the
# code that decides.
COMMENT_MESSAGES = [
  {**msg(470, now - 300, "0.1.78 is on the releases page, with the hashes"),
   "peer_key": "channel:901", "sender_key": "channel:901", "replies": 42, "comments": True},
  {**msg(471, now - 240, "the forum thread about 0.1.78"),
   "peer_key": "channel:901", "sender_key": "channel:901", "replies": 12},
  {**msg(472, now - 180, "a post nobody has commented on yet"),
   "peer_key": "channel:901", "sender_key": "channel:901"},
  # A post whose comments are closed: the count is a door and pressing it is
  # answered with a sentence rather than a failure.
  {**msg(473, now - 120, "comments were closed on this one"),
   "peer_key": "channel:901", "sender_key": "channel:901", "replies": 3, "comments": True},
  # The discussion's own copy of post 470, which is what the landing reads.
  {**msg(7001, now - 290, "0.1.78 is on the releases page, with the hashes"),
   "peer_key": "channel:904", "sender_key": "channel:901"},
]

# A chat that pins more than one message: the bar names a position and steps
# through them, and every step lands on that pin's message.
PIN_MESSAGES = [
  {**msg(400, now - 900, "the first thing we pinned"), "peer_key": "channel:901", "sender_key": "channel:901"},
  {**msg(700, now - 600, "the second thing we pinned"), "peer_key": "channel:901", "sender_key": "channel:901"},
  {**msg(900, now - 300, "the newest thing we pinned"), "peer_key": "channel:901", "sender_key": "channel:901"},
]

STATS = {"typing": 0, "emoji_asked": {}}

# The series view's fixtures: one series with two seasons, a hole at episode 3,
# two qualities of one episode, and one film.
GHOST = {"hide_online": False, "hide_read": False, "hide_typing": False}
# The client string and the connection proxy, with the same shape the core
# serves them in. A proxy save is refused exactly where the core refuses one, so
# a harness can see the switch go back rather than only the happy path.
CLIENT_IDENTITY = {"as_android": False, "in_use_as_android": False}
PROXY = {"enabled": False, "kind": "mtproxy", "address": "", "secret": "", "username": "", "password": ""}
# The send route already keeps every body it was asked to send; the debug route
# below serves the last one, so a harness can prove the effect reached the wire
# instead of only that a chip disappeared.
EFFECTS = [
    {"id": 5104841245755180586, "emoticon": "🔥", "premium_required": False},
    {"id": 5107584321108051014, "emoticon": "🎉", "premium_required": False},
    {"id": 5046509860389126442, "emoticon": "🎉", "premium_required": True},
]
KEEP = {"keep_deleted": False, "keep_edits": False}
PREMIUM = {"enabled": False}
# The media the core fetched. Clearing it answers with what it freed and leaves
# nothing behind, so a harness can prove the readout follows the real state.
# What the client fetches without being asked, as it starts: photos, videos and
# voice notes arrive, files wait for a click, nothing above ten megabytes.
AUTO_DOWNLOAD = {"photos": True, "videos": True, "files": False, "voice": True, "limit_mb": 10}
# What a test can do to the panel's answers: hold a read, fail it, or make one
# save answer slower than the next.
AUTO_DOWNLOAD_DEBUG = {"hold_get_ms": 0, "fail_get": False, "post_delays": []}
CACHED_MEDIA = {"bytes": 48234496, "files": 37}
# What /api/bot-button answers. alert is Telegram's own flag, not a guess from
# the text.
BOT_ANSWER = {"message": "Choice saved <b>details</b>", "alert": False}
# App states queued by /test/state and delivered on the events stream.
PENDING_STATES = []
VAULT = {
    "scan": {"peer_key": "user:1", "watermark_id": 900, "scanned_rows": 6, "complete": True},
    # A subtitle file posted beside one episode, in the language its name says.
    # The page marks that episode and counts it; a series without one says
    # nothing rather than "0".
    "subtitles": [
        {"peer_key": "user:1", "msg_id": 902, "series_key": "the-sniffer", "title": "The Sniffer",
         "season": 1, "episode": 2, "episode_end": 0, "language": "ar",
         "name": "The.Sniffer.S01E02.ar.srt", "size": 1200, "file_id": 7701},
        {"peer_key": "user:1", "msg_id": 903, "series_key": "the-sniffer", "title": "The Sniffer",
         "season": 1, "episode": 2, "episode_end": 0, "language": "en",
         "name": "The.Sniffer.S01E02.en.srt", "size": 1300, "file_id": 7702},
        # A second Arabic file for the same episode: one language, said once.
        {"peer_key": "user:1", "msg_id": 904, "series_key": "the-sniffer", "title": "The Sniffer",
         "season": 1, "episode": 2, "episode_end": 0, "language": "ar",
         "name": "The.Sniffer.S01E02.arabic.ass", "size": 1400, "file_id": 7703},
        {"peer_key": "user:1", "msg_id": 906, "series_key": "the-gift", "title": "The Gift",
         "season": 1, "episode": 2, "episode_end": 0, "language": "ar",
         "name": "The.Gift.S01E02.ar.srt", "size": 1600, "file_id": 7705},
        {"peer_key": "user:1", "msg_id": 907, "series_key": "the-gift", "title": "The Gift",
         "season": 2, "episode": 4, "episode_end": 0, "language": "ar",
         "name": "The.Gift.S02E04.ar.srt", "size": 1700, "file_id": 7706},
        {"peer_key": "user:1", "msg_id": 908, "series_key": "the-gift", "title": "The Gift",
         "season": 2, "episode": 5, "episode_end": 0, "language": "en",
         "name": "The.Gift.S02E05.en.srt", "size": 1800, "file_id": 7707},
        # A subtitle for an episode the Vault does not hold: it is not an episode
        # with a subtitle, and counting it would promise a file nobody can watch.
        {"peer_key": "user:1", "msg_id": 905, "series_key": "the-sniffer", "title": "The Sniffer",
         "season": 1, "episode": 9, "episode_end": 0, "language": "ar",
         "name": "The.Sniffer.S01E09.ar.srt", "size": 1500, "file_id": 7704},
    ],
    "series": [
        {"key": "the-sniffer", "title": "The Sniffer", "year": 2013,
         # The Arabic name TMDB carries for this title, so the page read in
         # Arabic reads in Arabic while the English name stays available.
         "match": {"confirmed": True, "title": "The Sniffer", "local_title": "الشمّام", "year": 2013},
         "seasons": [
            {"season": 1, "qualities": ["1080p", "720p"], "missing": [3], "episodes": [
                {"episode": 1, "episode_end": 0, "msg_id": 501, "file_id": 9001, "quality": "1080p", "size": 700},
                {"episode": 1, "episode_end": 0, "msg_id": 501, "file_id": 9001, "quality": "720p", "size": 400},
                {"episode": 2, "episode_end": 0, "msg_id": 502, "file_id": 9002, "quality": "1080p", "size": 700},
                # The same episode posted again at the same quality: one episode
                # with two messages behind it, not two episodes.
                {"episode": 2, "episode_end": 0, "msg_id": 512, "file_id": 9012, "quality": "1080p", "size": 700},
                {"episode": 4, "episode_end": 0, "msg_id": 504, "file_id": 9004, "quality": "1080p", "size": 700},
            ]},
            {"season": 2, "qualities": ["1080p"], "missing": [], "episodes": [
                {"episode": 1, "episode_end": 0, "msg_id": 601, "file_id": 9101, "quality": "1080p", "size": 700},
            ]},
        ]},
        # One post carrying two episodes, with a subtitle that names only the
        # first of them: the chip has to say which episode it covers.
        {"key": "the-gift", "title": "The Gift", "year": 2024, "seasons": [
            {"season": 1, "qualities": ["1080p"], "missing": [], "episodes": [
                {"episode": 2, "episode_end": 3, "msg_id": 801, "file_id": 9301, "quality": "1080p", "size": 1400},
            ]},
            # A post carrying E4-E6 with Arabic on E4 and English on E5: the chip
            # has to say which language belongs to which episode.
            {"season": 2, "qualities": ["1080p"], "missing": [], "episodes": [
                {"episode": 4, "episode_end": 6, "msg_id": 802, "file_id": 9302, "quality": "1080p", "size": 2100},
            ]},
        ]},
        {"key": "dune", "title": "Dune", "year": 2021, "seasons": [
            {"season": 0, "qualities": ["2160p"], "missing": [], "episodes": [
                {"episode": 0, "episode_end": 0, "msg_id": 701, "file_id": 9201, "quality": "2160p", "size": 9000},
            ]},
        ]},
    ],
}

DOWNLOADS = []
CLIP = os.environ.get("CLIP_FILE") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "clip.mp4")
# The stall fixture needs a clip the player cannot hold in one go: clip.mp4 is
# two seconds and is buffered end to end before the first frame, so there is
# nothing to run out of. run-all.sh generates this one; without it the stall
# check says so instead of passing on a fixture that cannot fail.
CLIP_LONG = os.path.join(os.path.dirname(os.path.abspath(__file__)), "clip-long.mp4")
if STALL_MODE and os.path.exists(CLIP_LONG):
    CLIP = CLIP_LONG
CLIP_SIZE = os.path.getsize(CLIP)
# A fraction of the file rather than a byte offset: the encoder's output size
# moves a little between ffmpeg builds, and the stall has to land in the same
# place in the video, not at the same byte.
CLIP_PRESENT_DEFAULT = int(CLIP_SIZE * 0.2) if STALL_MODE else 0
CLIP_HOLD_DEFAULT = 12000



def _make_png(w=320, h=200, detail=False):
    """A real image, generated here, so <img> loads something and the viewer
    has a photo to open.

    `detail` adds hard edges on a coarse grid. A smooth gradient cannot show
    whether a picture is drawn soft or sharp: the two look the same. With the
    grid, a blurred preview and the sharp file are different pictures, which is
    what the loading state has to be held to.
    """
    import struct, zlib
    rows = bytearray()
    for y in range(h):
        rows.append(0)  # filter: none
        for x in range(w):
            r, g, b = (x * 255) // w, (y * 255) // h, 180
            if detail and ((x * 8) // w + (y * 8) // h) % 2 == 0:
                r, g, b = r // 5, g // 5, b // 5
            rows.extend((r, g, b))
    rows = bytes(rows)
    def chunk(tag, data):
        return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xffffffff)
    return (b'\x89PNG\r\n\x1a\n'
            + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(rows))
            + chunk(b'IEND', b''))


class H(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=ROOT, **k)
    def log_message(self, *a): pass
    def _json(self, obj):
        body = json.dumps(obj).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)
    def _json_error(self, status, message):
        body = json.dumps({"error": message}).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)
    def do_GET(self):
        p = self.path.split('?')[0]
        if p in ('/', '/index.html'):
            # Loading the page is a new session for this fixture. What one
            # harness hid must not be hidden in the next one that shares the
            # port, and a page load is the only boundary they all cross.
            HIDDEN_MESSAGES.clear()
        if p == '/test/votes':
            return self._json({'votes': list(VOTES)})
        if p == '/api/state':
            delay = STATS.get('state_delay_ms', 0)
            if delay:
                # A status that is slow to answer, so a newer identity can arrive
                # while it is in flight - the case where a reply that left before
                # the change must not be adopted after it.
                time.sleep(float(delay) / 1000.0)
            if STATS.get('state_fail_until', 0) > time.time():
                # A resync that cannot read the status is the case where the page
                # has to end up suspect and say so, rather than half-reconciled.
                # Held for a span rather than a count: a count is consumed by
                # whatever reads the status first, and then the resync under test
                # is the one read that succeeds.
                return self._json_error(503, "The core is restarting.")
            if MODE == 'app-protection-probe':
                # The build's protection probe: the core tells the page this
                # launch is one, and the page is expected to ask once.
                return self._json({'state': STATE_READY, 'protection_probe': True})
            return self._json({'caps': {'voice': True},
             'app': STATE_READY, 'app-inline': STATE_READY, 'app-paged': STATE_READY,
             'app-emoji': STATE_READY, 'app-anim': STATE_READY, 'app-protected': STATE_READY, 'app-entities': STATE_READY,
             'app-entities-all': STATE_READY, 'app-blanks': STATE_READY, 'app-placeholder': STATE_READY, 'app-media': STATE_READY, 'app-calls': STATE_READY,
             'app-protection-probe': STATE_READY,
             'app-dice': STATE_READY, 'app-polls': STATE_READY,
             'app-live': STATE_READY,
             'app-emoji-many': STATE_READY, 'app-reactions': STATE_READY,
             'app-unread': STATE_READY, 'app-pinned': STATE_READY, 'app-saved': STATE_READY,
             'app-comments': STATE_READY, 'app-pins': STATE_READY, 'app-pins-paged': STATE_READY,
             'app-forum': STATE_READY,
             'app-long': STATE_READY,
             'app-shape': STATE_READY,
             'login': STATE_PHONE, '2fa': STATE_2FA, 'setup': STATE_SETUP,
             'code': STATE_CODE, 'codeapp': STATE_CODE_APP, 'signup': STATE_SIGNUP,
             '2fahint': STATE_2FA_HINT}.get(MODE, STATE_PHONE))
        if p == '/test/capture-arabic.ttf':
            # The capture harness pins an Arabic family, and the page's own CSP
            # is font-src 'self' - so the font has to come from this origin, not
            # from a data: URL, which the policy refuses before it is used.
            with open(os.path.join(HERE, 'fixtures', 'noto-naskh-arabic.ttf'), 'rb') as f:
                font = f.read()
            self.send_response(200)
            self.send_header('Content-Type', 'font/ttf')
            self.send_header('Content-Length', str(len(font)))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            self.wfile.write(font)
            return
        if p == '/__probe/clip':
            total = CLIP_SIZE
            present = int(os.environ.get('CLIP_PRESENT', '0')) or CLIP_PRESENT_DEFAULT or total
            return self._json({'total': total, 'present': present,
                               'hold_ms': int(os.environ.get('CLIP_HOLD_MS', '0')) or CLIP_HOLD_DEFAULT})
        if p == '/__probe/asked':
            return self._json({'asked': len(STATS.get('protection_requests', [])),
                               'details': STATS.get('protection_requests', [])})
        if p == '/api/peer-profile':
            asked = (parse_qs(urlparse(self.path).query).get('peer') or [''])[0]
            row = P.get(asked)
            if not row:
                return self._json({"error": "no such peer"})
            kind = 'channel' if row.get('kind') == 'channel' else ('supergroup' if row.get('group') else 'user')
            profile = {"peer": asked, "kind": kind, "live": True,
                       "name": row.get("title", ""), "username": row.get("username", "")}
            if kind in ('channel', 'supergroup'):
                count = PROFILE_COUNTS.get(asked, row.get("members", 0))
                if count:
                    profile["member_count"] = count
            return self._json(profile)
        if p == '/api/dialogs':
            if MODE == 'app-long':
                # One chat, its newest message on top, and the count the long
                # fixture was asked for. The last row is built from the newest
                # generated message so the preview and the window agree.
                newest = LONG[-1]
                dialog = {"peer_key": "user:1", "pinned": False, "unread": 0,
                          "top_message": newest["msg_id"], "folder": 0,
                          "order_ts": newest["ts"]}
                return self._json({"dialogs": [{"peer": P["user:1"], "dialog": dialog,
                                                "last": newest}]})
            if MODE == 'app-calls':
                # The chat's newest message is a call the user placed that
                # went unanswered, so the preview is checked against an
                # outgoing call sentence: it must not read "You: You called".
                dialogs = [dict(DIALOGS[0])]
                dialogs[0]["dialog"] = dict(dialogs[0]["dialog"], top_message=473, order_ts=now - 27)
                dialogs[0]["last"] = CALL_MESSAGES[3]
                return self._json({"dialogs": dialogs})
            if MODE == 'app-dice':
                # The last message in the dice chat is a bowling throw, so the
                # list preview is checked against a roll, not plain text. The
                # message is looked up by its id rather than its position, so
                # adding a shape to the fixture cannot silently change which
                # message the preview is checked against.
                dialogs = [dict(DIALOGS[0])]
                dialogs[0]["dialog"] = dict(dialogs[0]["dialog"], top_message=495, order_ts=now-60)
                dialogs[0]["last"] = next(m for m in DICE_MESSAGES if m["msg_id"] == 495)
                for sample, msg_id in [(2, 496), (3, 497)]:
                    entry = DIALOGS[sample]
                    result = next(m for m in DICE_MESSAGES if m["msg_id"] == msg_id)
                    key = entry["peer"]["key"]
                    dialogs.append(dict(entry, dialog=dict(entry["dialog"], top_message=msg_id),
                                        last=dict(result, peer_key=key, sender_key=key)))
                return self._json({"dialogs": dialogs})
            if MODE == 'app-pinned':
                # The chat pins an old message that the first page does not
                # contain, so the banner starts with a fallback label and the
                # jump has to page back to reach it - the shape a real pinned
                # message usually has.
                dialogs = [dict(DIALOGS[0])]
                dialogs[0]["dialog"] = dict(dialogs[0]["dialog"], top_message=422,
                                            order_ts=now - 5, pinned_message=PINNED_MESSAGE_ID)
                return self._json({"dialogs": dialogs})
            if MODE == 'app-pins-paged':
                # Three pins, all of them older than the newest page, so every
                # step has to walk back through the history to land.
                dialogs = []
                for row in DIALOGS:
                    row = dict(row)
                    if row["peer"]["key"] == "channel:901":
                        row["dialog"] = dict(row["dialog"], pinned_message=700, top_message=422, order_ts=now - 5)
                    dialogs.append(row)
                return self._json({"dialogs": dialogs})
            if MODE == 'app-forum':
                # channel:901 is a forum: its history belongs to one of its
                # topics, so the bar above it has a topic to name. Every other
                # chat here is not a forum and keeps drawing as it always did.
                dialogs = []
                for row in DIALOGS:
                    row = dict(row)
                    if row["peer"]["key"] == "channel:901":
                        row["peer"] = dict(row["peer"], group=True, forum=True)
                    dialogs.append(row)
                return self._json({"dialogs": dialogs})
            if MODE == 'app-pins':
                # channel:901 pins three messages; user:1 pins one, so the
                # single-pin bar keeps its old shape beside the steppable one.
                dialogs = []
                for row in DIALOGS:
                    row = dict(row)
                    key = row["peer"]["key"]
                    if key == "channel:901":
                        row["dialog"] = dict(row["dialog"], pinned_message=900, top_message=900, order_ts=now - 100)
                    if key == "channel:902":
                        row["dialog"] = dict(row["dialog"], pinned_message=900, top_message=900, order_ts=now - 200)
                    if key == "user:1":
                        row["dialog"] = dict(row["dialog"], pinned_message=412)
                    dialogs.append(row)
                return self._json({"dialogs": dialogs})
            if MODE == 'app-unread':
                # user:2 with a read floor at 600 and the top at 640: opening
                # it must land on 601, not the bottom.
                return self._json({"dialogs": [UNREAD_DIALOG] + DIALOGS})
            if MODE == 'app-saved':
                # A signed-in account that has never saved anything: no self
                # dialog, so the list has to draw the Saved Messages row from the
                # account's own self peer. /test/saved-dialog then delivers the
                # real dialog, the way the core would after the first save.
                key = "user:%d" % SELF["id"]
                dialogs = list(DIALOGS)
                if STATS.get("saved_dialog"):
                    dialogs.insert(0, {
                        "peer": {"key": key, "kind": "user", "id": SELF["id"], "title": "Saved Messages",
                                 "self": True, "verified": False, "photo_id": 0},
                        "dialog": {"peer_key": key, "pinned": False, "unread": 0,
                                   "top_message": SAVED_MESSAGE["msg_id"], "folder": 0, "order_ts": now},
                        "last": dict(SAVED_MESSAGE),
                    })
                return self._json({"dialogs": dialogs})
            if MODE != 'app-live':
                return self._json({"dialogs": DIALOGS})
            # The first list is what the app loads with. After that the chat a
            # live message created is there, the way the core would report it.
            # The chat a live message creates appears only once the harness has
            # said the message is on its way. Adding it on the second list made
            # the "starts out absent" assertion a race: on a fast runner the
            # second reply landed before the check ran.
            STATS["live_lists"] = STATS.get("live_lists", 0) + 1
            dialogs = list(DIALOGS)
            if STATS.get("live_dialog"):
                dialogs.insert(0, {
                    "peer": {"key": LIVE_NEW_PEER, "kind": "user", "id": 77, "title": "New chat"},
                    "dialog": {"peer_key": LIVE_NEW_PEER, "unread": 1, "folder": 0, "pinned": False,
                               "order_ts": now, "top_message": 900},
                })
            return self._json({"dialogs": dialogs})
        if p == '/api/messages':
            with WINDOW_HOLD_LOCK:
                hold = WINDOW_HOLD_NEXT["armed"]
                WINDOW_HOLD_NEXT["armed"] = False
            if hold:
                # Held until the harness releases it. The timeout is a guard so a
                # broken case cannot wedge the fixture, not a delay the case uses.
                with WINDOW_HOLD_LOCK:
                    WINDOW_HOLD_STATE["waiting"] += 1
                try:
                    WINDOW_HOLD.wait(timeout=30)
                finally:
                    with WINDOW_HOLD_LOCK:
                        WINDOW_HOLD_STATE["waiting"] -= 1
            if STATS.get('window_fail_until', 0) > time.time():
                # A window read that fails. The page must not call itself caught
                # up on the strength of a read that never returned.
                return self._json_error(503, "The core is restarting.")
            # The real core answers newest-first. ORDER=desc makes the stub do
            # the same, so the interface is tested against the shape it will
            # actually receive rather than the convenient one.
            msgs = list(reversed(MESSAGES)) if os.environ.get("ORDER") == "desc" else MESSAGES
            if GAP_WORLD["armed"]:
                # Only the window the page is showing carries the gap world: a
                # request with a `before` cursor is a page further back, and it
                # answers as the world was before the gap. That is what makes the
                # row's presence evidence of the right read rather than of any
                # read.
                query_now = parse_qs(urlparse(self.path).query)
                before_now = (query_now.get('before') or ['0'])[0] or '0'
                peer_now = (query_now.get('peer') or [''])[0]
                gap_window = before_now == '0' and peer_now == GAP_WORLD.get('peer', 'user:1')
                if not gap_window:
                    added_ids = set(GAP_WORLD["added"])
                    msgs = [m for m in msgs if m.get("msg_id") not in added_ids]
                    have = {m.get("msg_id") for m in msgs}
                    restored = [m for m in GAP_WORLD["deleted_rows"] if m.get("msg_id") not in have]
                    msgs = sorted(msgs + restored, key=lambda m: m.get("msg_id", 0))
            # Saved Messages is its own chat with its own peer key. A request
            # for it gets a message that belongs to it, the way the core would
            # answer, rather than the other chat's history under a new key.
            asked = (parse_qs(urlparse(self.path).query).get('peer') or [''])[0]
            if asked == 'user:%d' % SELF["id"]:
                msgs = [dict(SAVED_MESSAGE)]
            if MODE == 'app-long':
                # Pages of 50 walked backwards by id, oldest first in the reply
                # and a cursor, exactly as the core answers, so the page's own
                # paging is exercised rather than a single dump.
                query = parse_qs(urlparse(self.path).query)
                before = int((query.get('before') or ['0'])[0] or 0)
                limit = int((query.get('limit') or ['50'])[0] or 50)
                rows = [m for m in LONG if not before or m["msg_id"] < before]
                page = rows[-limit:]
                next_before = page[0]["msg_id"] if len(rows) > len(page) else 0
                return self._json({"messages": page, "peers": P, "next_before": next_before,
                                   "read_outbox": LONG[-1]["msg_id"],
                                   "read_inbox": LONG[-1]["msg_id"]})
            if MODE == 'app-emoji':
                msgs = list(EMOJI_MESSAGES)
            if MODE == 'app-reactions':
                msgs = list(REACTION_MESSAGES)
            if MODE == 'app-emoji-many':
                msgs = list(EMOJI_MANY_MESSAGES)
            if MODE == 'app-anim':
                msgs = list(ANIM_MESSAGES)
            if MODE == 'app-protected':
                msgs = list(PROTECTED_MESSAGES)
            if MODE == 'app-protection-probe':
                msgs = list(PROTECTED_MESSAGES)
            if MODE == 'app-placeholder':
                msgs = list(PLACEHOLDER_MESSAGES)
            if MODE == 'app-pins-paged':
                # Pages of 50, oldest first in the reply, the shape the core
                # answers with, so reaching a pin means walking back.
                query = parse_qs(urlparse(self.path).query)
                before = int((query.get('before') or ['0'])[0] or 0)
                limit = int((query.get('limit') or ['50'])[0] or 50)
                asked = (query.get('peer') or [''])[0] or 'user:1'
                # The shared paged fixture belongs to user:1; this mode serves it
                # for the chat that was asked, so a channel can hold the pins.
                rows = [{**m, "peer_key": asked} for m in PAGED
                        if not before or m["msg_id"] < before]
                STATS.setdefault("history_asks", []).append({
                    "peer": asked,
                    "around": int((query.get('around') or ['0'])[0] or 0),
                    "before": before,
                })
                return self._json({"messages": sorted(rows, key=lambda m: m["msg_id"])[-limit:],
                                   "peers": P, "read_outbox": 422, "read_inbox": 422})
            if MODE == 'app-pins':
                msgs = list(PIN_MESSAGES)
                query = parse_qs(urlparse(self.path).query)
                STATS.setdefault("history_asks", []).append({
                    "peer": (query.get('peer') or [''])[0],
                    "around": int((query.get('around') or ['0'])[0] or 0),
                })
            if MODE == 'app-forum' and asked == 'channel:901':
                # The forum's history: the messages of the topic it opens on, so
                # the bar above them has something to sit above. Every other
                # chat answers with the ordinary history.
                msgs = list(COMMENT_MESSAGES)
            if MODE == 'app-comments':
                msgs = list(COMMENT_MESSAGES)
                query = parse_qs(urlparse(self.path).query)
                STATS.setdefault("history_asks", []).append({
                    "peer": (query.get('peer') or [''])[0],
                    "around": int((query.get('around') or ['0'])[0] or 0),
                })
            if MODE == 'app-entities':
                msgs = list(ENTITY_MESSAGES)

            if MODE == 'app-entities-all':
                msgs = list(ENTITY_ALL)

            if MODE == 'app-blanks':
                msgs = list(BLANK_MESSAGES)
            if MODE == 'app-calls':
                msgs = list(CALL_MESSAGES)
            if MODE == 'app-unread':
                msgs = list(UNREAD_MESSAGES)
                query = parse_qs(urlparse(self.path).query)
                around = int((query.get('around') or ['0'])[0] or 0)
                before = int((query.get('before') or ['0'])[0] or 0)
                after = int((query.get('after') or ['0'])[0] or 0)
                limit = int((query.get('limit') or ['50'])[0] or 50)
                STATS.setdefault("message_requests", []).append(
                    {"around": around, "before": before, "after": after, "limit": limit})
                if around:
                    # The production shape: a bounded window (radius 20, so at
                    # most 41 rows), newest-first over the wire like the core.
                    earlier = [m for m in UNREAD_MESSAGES if m["msg_id"] < around][-20:]
                    later = [m for m in UNREAD_MESSAGES if m["msg_id"] >= around][:21]
                    window = earlier + later
                    if not any(m["msg_id"] == around for m in UNREAD_MESSAGES):
                        # Missing anchor: the core answers 404 for a jump whose
                        # boundary is gone.
                        return self._json_error(404, "that message is no longer in the cache")
                    if CACHED_SPARSE["armed"] and around == CACHED_SPARSE["anchor"]:
                        # The cached fallback the core sends when the live refill
                        # times out: the anchor row, the newest rows, and nothing
                        # between them. `unread_cached` says the window is not a
                        # verified cursor, and no anchor is claimed.
                        sparse = [m for m in UNREAD_MESSAGES
                                  if m["msg_id"] == around or m["msg_id"] >= CACHED_SPARSE["suffix"]]
                        return self._json({"messages": list(reversed(sparse)), "peers": P,
                                           "read_outbox": 404, "read_inbox": 600,
                                           "unread_cached": True})
                    return self._json({"messages": list(reversed(window)), "peers": P,
                                       "read_outbox": 404, "read_inbox": 600})
                if after:
                    rows = [m for m in UNREAD_MESSAGES if m["msg_id"] > after][:limit]
                    return self._json({"messages": list(reversed(rows)), "peers": P,
                                       "read_outbox": 404, "read_inbox": 600})
                if before:
                    rows = [m for m in UNREAD_MESSAGES if m["msg_id"] < before][-limit:]
                    return self._json({"messages": list(reversed(rows)), "peers": P,
                                       "read_outbox": 404, "read_inbox": 600})
                return self._json({"messages": list(reversed(UNREAD_MESSAGES[-limit:])), "peers": P,
                                   "read_outbox": 404, "read_inbox": 600})
            if MODE == 'app-media':
                msgs = list(MEDIA_MESSAGES)
            if MODE == 'app-shape':
                msgs = list(SHAPE_MESSAGES)
            if MODE == 'app-dice':
                msgs = list(DICE_MESSAGES)
            if MODE == 'app-polls':
                msgs = list(POLL_MESSAGES)
            if MODE == 'app-live':
                query = parse_qs(urlparse(self.path).query)
                peer = (query.get('peer') or ['user:1'])[0]
                msgs = [LIVE_NEW_MESSAGE] if peer == LIVE_NEW_PEER else list(LIVE_FILLER)
            if MODE == 'app-pinned':
                # Pages of 50, oldest first in the reply, exactly as the core
                # answers, so reaching the pinned message means walking back.
                query = parse_qs(urlparse(self.path).query)
                before = int((query.get('before') or ['0'])[0] or 0)
                limit = int((query.get('limit') or ['50'])[0] or 50)
                rows = [m for m in PAGED if not before or m["msg_id"] < before]
                return self._json({"messages": sorted(rows, key=lambda m: m["msg_id"])[-limit:],
                                   "peers": P, "read_outbox": 422, "read_inbox": 422})
            if MODE == 'app-paged':
                # Pages of 50, oldest first in the reply, so a jump has to walk
                # back the way it would against the real core.
                query = parse_qs(urlparse(self.path).query)
                before = int((query.get('before') or ['0'])[0] or 0)
                limit = int((query.get('limit') or ['50'])[0] or 50)
                rows = [m for m in PAGED if not before or m["msg_id"] < before]
                return self._json({"messages": sorted(rows, key=lambda m: m["msg_id"])[-limit:],
                                   "peers": P, "read_outbox": 404, "read_inbox": 404})
            if MODE == 'app-inline':
                keyboard = json.dumps([
                    [{"text": "Choose <A>", "row": 0, "col": 1, "proof": "a" * 64},
                     {"text": "Open reference", "url": "https://t.me/reference/12"},
                     {"text": "Unsafe URL", "url": "javascript:alert(1)"}],
                    [{"text": "الرجوع إلى القائمة الرئيسية ومتابعة تصفّح الأقسام", "row": 2, "col": 1, "proof": "b" * 64}],
                ])
                msgs = [{**m, "inline_buttons": keyboard} if m["msg_id"] == 408 else m for m in msgs]
            # app-forum reads the chat as caught up to 470, so the topic switch
            # that lands on 471 has an unread line to draw above it.
            # A forum's chat marker sits past the newest message here (472), while
            # its topic's own floor is 470: the two sources give different lines,
            # so a check can only pass on the right one.
            read_inbox = 600 if MODE == 'app-unread' else 472 if MODE == 'app-forum' else 404
            # The core answers every quote in the page from its own rows, so the
            # stub does too: a reply to a message that is not in this page comes
            # back with the name and first line, and the page never asks.
            replies = {}
            present = {m["msg_id"] for m in msgs}
            for m in msgs:
                target = m.get("reply_to") or 0
                if target and target not in present:
                    quoted = next((row for row in MESSAGES + [HIDDEN_REPLY_TARGET] if row["msg_id"] == target), None)
                    if quoted:
                        replies[target] = {"name": (P.get(quoted.get("sender_key"), {}) or {}).get("title", ""),
                                           "text": quoted.get("text") or quoted.get("media_kind") or "",
                                           "kind": quoted.get("media_kind") or "",
                                           "out": bool(quoted.get("out"))}
            # Hidden rows travel in the page flagged, and the count says how many
            # this chat is holding back.
            flagged = [{**m, "hidden": True} if (m["peer_key"], m["msg_id"]) in HIDDEN_MESSAGES else m
                       for m in msgs]
            body = {"messages": flagged, "peers": P, "replies": replies, "hidden_count":
                    sum(1 for peer, _ in HIDDEN_MESSAGES if peer == asked),
                    "read_outbox": 404, "read_inbox": read_inbox}
            if STATS.get('refresh_failed_until', 0) > time.time():
                # The core served the cache and the live page was not fetched. It
                # answers 200, so only this field says the read is not current:
                # server.go writes it the same way.
                body["refresh_failed"] = True
                body["refresh_reason"] = "deadline"
            return self._json(body)
        if p == '/api/stickers':
            # The packs the account has installed. Two of them, in Telegram's
            # order, so the strip has something to switch between.
            return self._json({"packs": [
                {"id": "5361600000000000001", "title": "Course cats", "count": 4},
                {"id": "5361600000000000002", "title": "Long pack name for the strip", "count": 2},
            ]})
        if p == '/api/sticker-set':
            query = parse_qs(urlparse(self.path).query)
            want = (query.get('set') or [''])[0]
            collection = (query.get('collection') or [''])[0]
            if collection in ('recent', 'favorites', 'gifs'):
                doc = {'recent': '6361600000000000001', 'favorites': '6361600000000000002',
                       'gifs': '7361600000000000002'}[collection]
                return self._json({"stickers": [{"doc": doc, "alt": "" if collection == 'gifs' else "⭐"}]})
            STATS.setdefault("sticker_sets", []).append(want)
            if want == '5361600000000000001':
                docs = [
                    {"doc": "6361600000000000001", "w": 512, "h": 512, "mime": "image/webp", "alt": "\U0001F600"},
                    {"doc": "6361600000000000002", "w": 512, "h": 512, "mime": "image/webp", "alt": "\U0001F44D"},
                    {"doc": "6361600000000000004", "alt": "Missing"},
                    {"doc": "6361600000000000003", "w": 512, "h": 512, "mime": "application/x-tgsticker", "alt": "\U0001F525"},
                ]
            elif want == '5361600000000000002':
                docs = [
                    {"doc": "7361600000000000001", "w": 512, "h": 512, "mime": "image/webp", "alt": "\U0001F600"},
                    {"doc": "7361600000000000002", "w": 512, "h": 512, "mime": "image/webp", "alt": "\U0001F600"},
                ]
            else:
                self.send_response(404); self.end_headers()
                self.wfile.write(b'{"error":"that sticker pack is not installed"}')
                return
            return self._json({"stickers": docs})
        if p == '/api/sticker':
            # Pictures by document id, in the batch the page is meant to ask in.
            query = parse_qs(urlparse(self.path).query)
            ids = [i for i in (query.get('doc') or [''])[0].split(',') if i]
            STATS.setdefault("sticker_requests", []).append(ids)
            png = base64.b64encode(_make_png(96, 96)).decode()
            out = {}
            deferred = []
            for doc in ids:
                if doc == '6361600000000000002' and len(ids) > 1:
                    deferred.append(doc)
                    continue
                if doc == '6361600000000000004':
                    continue
                if doc == '6361600000000000003':
                    # An animated sticker with no thumbnail: the core refuses
                    # it and the cell stays empty rather than drawing a lottie
                    # file as a picture.
                    out[doc] = {"error": "this sticker has no preview"}
                    continue
                out[doc] = {"mime": "image/png", "size": 0, "data": png}
            return self._json({"stickers": out, "deferred": deferred})
        if p == '/api/emoji':
            # The core answers by document id; two ids in one request is the
            # batch the page is supposed to make.
            query = parse_qs(urlparse(self.path).query)
            ids = [i for i in (query.get('doc') or [''])[0].split(',') if i]
            STATS.setdefault("emoji_requests", []).append(ids)
            png = base64.b64encode(_make_png()).decode()
            out = {}
            for doc in ids:
                asked = STATS["emoji_asked"]
                asked[doc] = asked.get(doc, 0) + 1
                if doc == "5361600000000000001":
                    out[doc] = {"mime": "image/png", "size": 0, "data": png}
                elif doc == "5361600000000000002":
                    # A .tgs is gzipped Lottie: nothing an img can draw.
                    out[doc] = {"mime": "application/x-tgsticker", "size": 0, "data": png}
                elif doc.startswith("53616000000000001") and doc[-3:].isdigit():
                    # The batch fixture: thirty drawable documents.
                    out[doc] = {"mime": "image/png", "size": 0, "data": png}
                elif doc == "5361600000000000201":
                    # Fails the first time it is asked for, then works: a stale
                    # file reference, which is what the core has to refresh.
                    if asked[doc] == 1:
                        out[doc] = {"error": "FILE_REFERENCE_EXPIRED"}
                    else:
                        out[doc] = {"mime": "image/png", "size": 0, "data": png}
                elif doc == "5361600000000000202":
                    # An animated emoji: webm, which only a video can play.
                    with open(os.path.join(HERE, 'clip.webm'), 'rb') as f:
                        webm = f.read()
                    out[doc] = {"mime": "video/webm", "size": len(webm), "data": base64.b64encode(webm).decode()}
                else:
                    out[doc] = {"error": "that custom emoji is not available"}
            return self._json({"emoji": out})
        if p == '/api/ghost': return self._json(GHOST)
        if p == '/api/client-identity': return self._json(CLIENT_IDENTITY)
        if p == '/api/proxy': return self._json(PROXY)
        if p == '/api/effects': return self._json({"effects": EFFECTS})
        if p == '/api/debug/last-send':
            bodies = STATS.get("sent_bodies") or []
            return self._json(bodies[-1] if bodies else {})
        if p == '/api/keep': return self._json(KEEP)
        if p == '/api/premium': return self._json(PREMIUM)
        if p == '/api/storage/media': return self._json(CACHED_MEDIA)
        if p == '/api/auto-download':
            STATS.setdefault("auto_download_reads", 0)
            STATS["auto_download_reads"] += 1
            hold = AUTO_DOWNLOAD_DEBUG.get("hold_get_ms") or 0
            if hold:
                time.sleep(max(0, hold) / 1000.0)
            if AUTO_DOWNLOAD_DEBUG.get("fail_get"):
                return self._json_error(500, "the rules are not readable")
            return self._json(AUTO_DOWNLOAD)
        if p == '/api/pins':
            # Three pins in the channel, one in the private chat, and a chat
            # with none at all - the three shapes the bar has to draw.
            peer = (parse_qs(urlparse(self.path).query).get('peer') or [''])[0]
            STATS.setdefault("pin_asks", []).append(peer)
            if MODE == 'app-pins' and peer == 'channel:901':
                if STATS.get('pins_changed'):
                    # The chat pinned one more message: the newest is now 950.
                    return self._json({"ids": [950, 900, 700, 400], "total": 4, "complete": True})
                return self._json({"ids": [900, 700, 400], "total": 3, "complete": True})
            if MODE == 'app-pins-paged' and peer == 'channel:901':
                return self._json({"ids": [700, 400, 305], "total": 3, "complete": True})
            if MODE == 'app-pins' and peer == 'channel:902':
                # A chat with more pins than the guard read: the bar may step
                # through what came back and must not call it the whole list.
                return self._json({"ids": [900, 700], "total": 7, "complete": False})
            # Every other chat answers with the one pin its dialog reports, so a
            # mode that pins a single message keeps the banner it always had.
            pinned = 0
            for row in DIALOGS:
                if row["peer"]["key"] == peer:
                    pinned = row["dialog"].get("pinned_message", 0)
            ids = [pinned] if pinned else []
            return self._json({"ids": ids, "total": len(ids), "complete": True})
        if p == '/api/topics':
            # The core's topic list: a forum answers its topics, and a chat that
            # is not a forum is a 409 rather than an empty list.
            query = parse_qs(urlparse(self.path).query)
            peer = (query.get('peer') or [''])[0]
            STATS.setdefault("topic_asks", []).append(peer)
            if MODE == 'app-forum' and peer == 'channel:901':
                # General carries unread, so a switch to it lands on the topic's
                # own first unread instead of the newest message: the landing is
                # the behaviour this fixture exists to exercise.
                return self._json({"topics": [
                    {"id": 1, "title": "General", "top": 472, "unread": 2},
                    {"id": 7, "title": "Off topic", "closed": True, "top": 471, "read_inbox": 470},
                ], "total": 2, "complete": True})
            return self._json_error(409, "This chat is not a forum.")
        if p == '/api/reply-source':
            # The core answers a quote whose original is not on the page. A
            # known id answers with the name and line; anything else is gone.
            query = parse_qs(urlparse(self.path).query)
            peer = (query.get('peer') or [''])[0]
            msg_id = (query.get('id') or ['0'])[0]
            STATS.setdefault("reply_source_asks", []).append({"peer": peer, "id": msg_id})
            if msg_id in ('900', '900001', '910001', '910002'):
                return self._json({"name": "Karim", "text": "the line from the message that was quoted"})
            return self._json_error(404, "That message is no longer available.")
        if p == '/api/discussion':
            # The core answers where a post's comments live, or says in words
            # why there is nothing to open. Both are what the page has to show,
            # so the fixture carries a post that opens and two that do not.
            query = parse_qs(urlparse(self.path).query)
            peer = (query.get('peer') or [''])[0]
            msg_id = (query.get('id') or ['0'])[0]
            STATS.setdefault("discussion_asks", []).append({"peer": peer, "id": msg_id})
            if peer == 'channel:901' and msg_id == '470':
                return self._json({"peer": "channel:904", "id": 7001})
            if peer == 'channel:901' and msg_id == '473':
                return self._json_error(404, "Comments are closed on this post.")
            if peer == 'channel:901' and msg_id == '471':
                return self._json_error(404, "This post has no discussion.")
            return self._json_error(404, "This post has no discussion.")
        if p == '/api/stats': return self._json(STATS)
        if p == '/api/diagnostics': return self._json(DIAGNOSTICS)
        if p == '/api/log': return self._json({"lines": ["2026-12-15T09:57:00Z uno: starting, data in /tmp/uno", "2026-12-15T09:58:11Z upload: refused"]})
        if p == '/test/version': return self._json({"version": VERSION})
        if p == '/test/stream-state':
            with SUBSCRIBERS_LOCK:
                return self._json({"down": STREAM["down"], "kills": STREAM["kills"],
                                   "subscribers": len(SUBSCRIBERS)})

        if p == '/api/about': return self._json({"name": "Uno", "version": VERSION, "author": "Bilal", "license": "GPL-3.0", "telegram": "This app uses the Telegram API and is part of the Telegram ecosystem."})
        if p == '/api/events':
            if STREAM["down"]:
                # Down means the connection is refused, the way a core that
                # restarted refuses it: the socket closes with no response at all.
                # Neither alternative models it. A 200 followed by a close counts
                # as opened-then-dropped, so a page that resyncs on "opened" would
                # resync into the gap. An HTTP error is worse: the spec says the
                # page must FAIL the connection on a non-200 and stop retrying, so
                # the stream would never come back.
                self.close_connection = True
                try:
                    self.connection.close()
                except OSError:
                    pass
                return
            self.send_response(200)
            self.send_header('Content-Type', 'text/event-stream')
            self.send_header('Cache-Control', 'no-cache')
            self.end_headers()
            import time as _t
            _t.sleep(0.2)
            st = json.dumps({"peer_key": "user:1", "status": "online", "status_at": 0})
            self.wfile.write(("event: status\ndata: " + st + "\n\n").encode())
            self.wfile.flush()
            _t.sleep(0.4)
            # The dice and calls fixtures assert the last message preview.
            # A synthetic typing event temporarily replaces that exact row.
            if MODE not in ('app-dice', 'app-calls'):
                payload = json.dumps({"user_key": "user:1", "action": "typing"})
                self.wfile.write(("event: typing\ndata: " + payload + "\n\n").encode())
                self.wfile.flush()
            # Anything the harness queued through /test/state is delivered here,
            # so a page can be taken out of the ready state and back as another
            # account without a reload.
            # The stream stays open for as long as the page is up, the way the
            # core's own stream does. It used to stop after thirty seconds, and
            # every event queued after that was never delivered: a harness that
            # waited for one of them was timing the clock, not the app, and
            # failed on a slow runner and passed on a fast one.
            idle = 0
            queue = []
            with SUBSCRIBERS_LOCK:
                SUBSCRIBERS.append(queue)
            try:
                while True:
                    if STREAM["down"]:
                        return
                    while queue:
                        name, payload = queue.pop(0)
                        self.wfile.write(("event: " + name + "\ndata: " + json.dumps(payload) + "\n\n").encode())
                        self.wfile.flush()
                    _t.sleep(0.05)
                    idle += 1
                    if idle % 20 == 0:
                        # Every second, not every ten: a page that reloaded or
                        # navigated away leaves this thread writing to a socket
                        # nobody reads, and a browser only allows six connections
                        # to one host. A slow keep-alive parks a dead stream in
                        # the pool and the next page's stream never opens.
                        self.wfile.write(b": keep-alive\n\n")
                        self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError):
                return
            finally:
                with SUBSCRIBERS_LOCK:
                    if queue in SUBSCRIBERS:
                        SUBSCRIBERS.remove(queue)
            return
        if p == '/api/_stats': return self._json({"sent_bodies": STATS.get("sent_bodies", []),
            "typing_posts": STATS["typing"],
            "partial_reads": STATS.get("partial_reads", []), "full_reads": STATS.get("full_reads", []),
            "message_requests": STATS.get("message_requests", []), "drafts": STATS.get("drafts", []),
            "discussion_asks": STATS.get("discussion_asks", []), "history_asks": STATS.get("history_asks", []),
            "pin_asks": STATS.get("pin_asks", []), "reply_source_asks": STATS.get("reply_source_asks", []),
            "topic_asks": STATS.get("topic_asks", [])})
        if p == '/api/media':
            # A real image, generated here, so <img> loads something and the
            # viewer has a photo to open.
            png = _make_png()
            self.send_response(200)
            self.send_header('Content-Type', 'image/png')
            self.send_header('Content-Length', str(len(png)))
            self.end_headers()
            self.wfile.write(png)
            return
        if p == '/api/media-b64':
            # The window's pipe carries JSON, so the real core serves pictures
            # encoded too, and the harness has to answer the same route or it
            # tests a page the app never loads. The picture is the same one the
            # plain route serves, at the same size, so a click lands on it.
            query = parse_qs(urlparse(self.path).query)
            msg_id = (query.get('id') or [''])[0]
            if MODE == 'app-anim' and msg_id in ('431', '432'):
                # A gif and a video sticker are videos, so they get real bytes
                # the page can play rather than a picture it cannot.
                with open(os.path.join(HERE, 'clip.mp4'), 'rb') as f:
                    clip = f.read()
                self._json({"mime": "video/mp4", "size": len(clip), "data": base64.b64encode(clip).decode()})
                return
            w, h = 320, 200
            if MODE == 'app-protected':
                # The row draws a 320x200 preview; the message's own picture is
                # larger. A copy that hands the preview back is then a wrong
                # size rather than merely a small file, which is what the
                # harness asserts against.
                thumb = (query.get('thumb') or [''])[0] == '1'
                # A full-size request for a message that has no photo is not a
                # photo: answering it with the default picture would let a copy
                # or a save of nothing pass by getting bytes anyway.
                if not thumb and msg_id not in {'503', '504', '506', '507'}:
                    self.send_error(404, 'no such photo')
                    return
                mime = 'image/png'
                if not thumb:
                    # Two different originals, so a copy of the wrong one is a
                    # wrong size and not merely a wrong file.
                    w, h = 1600, 1000
                    if msg_id == '506':
                        w, h, mime = 1200, 800, 'image/jpeg'
                png = _make_png(w, h)
                self._json({"mime": mime, "size": len(png), "data": base64.b64encode(png).decode()})
                return
            if MODE == 'app-shape':
                # The picture is generated at the size the message declares, so a
                # box that crops it shows up as a crop rather than as a wrong
                # aspect ratio, and a box that fits it shows the whole picture.
                for row in SHAPE_MESSAGES:
                    if str(row["msg_id"]) == msg_id:
                        info = json.loads(row["media_json"] or "{}")
                        w = int(info.get("w") or 320)
                        h = int(info.get("h") or 200)
                        break
            png = _make_png(w, h, detail=MODE == 'app-shape')
            self._json({"mime": "image/png", "size": len(png), "data": base64.b64encode(png).decode()})
            return
        if p == '/api/vault':
            return self._json(VAULT)
        if p == '/api/downloads':
            return self._json({"downloads": DOWNLOADS})
        if p == '/api/play':
            # The core answers with a URL on its loopback media server. Here the
            # stub is that server, so the page gets a real URL to play from and
            # the harness proves the card turns into a working player.
            port = self.server.server_address[1]
            # Every play carries a token of its own, and a close names it, so a
            # close that arrives after the same video was reopened is not
            # mistaken for a stop of the newer fetch.
            play = f"play-{int(time.time() * 1000)}-{port}"
            return self._json({"url": f"http://127.0.0.1:{port}/clip.mp4", "mime": "video/mp4", "size": CLIP_SIZE, "play": play})
        if p == '/clip.mp4':
            clip = open(CLIP, 'rb').read()
            total = len(clip)
            # How much of the file the media server has on disk so far. The real
            # server reads the file as it arrives and answers ranges out of what
            # is there; a range past that waits for the rest instead of lying.
            present = int(os.environ.get('CLIP_PRESENT', '0')) or CLIP_PRESENT_DEFAULT or total
            present = max(0, min(total, present))
            hold_ms = int(os.environ.get('CLIP_HOLD_MS', '0')) or CLIP_HOLD_DEFAULT
            rng = (self.headers.get('Range') or '').strip()
            if os.environ.get('CLIP_DEBUG'):
                print('clip request range=%r' % rng, file=sys.stderr)
            start, end = 0, present - 1
            ranged = False
            if rng.startswith('bytes='):
                spec = rng[len('bytes='):].split(',')[0].strip()
                a, _, b = spec.partition('-')
                try:
                    if a == '' and b:
                        start, end = max(0, total - int(b)), total - 1
                    else:
                        start = int(a)
                        end = int(b) if b else total - 1
                    ranged = True
                except ValueError:
                    ranged = False
            if not ranged:
                # No range asked for: hand back what is here, and say the file is
                # longer than that so the element asks again rather than
                # believing it has the whole thing.
                if present >= total:
                    self.send_response(200)
                    self.send_header('Content-Type', 'video/mp4')
                    self.send_header('Accept-Ranges', 'bytes')
                    self.send_header('Content-Length', str(total))
                    self.end_headers()
                    self.wfile.write(clip)
                    return
                start, end = 0, present - 1
            end = min(end, total - 1)
            if start >= present:
                # The bytes are not here yet. The headers are honest - the range
                # exists in the file - and the body simply does not arrive, which
                # is what a player waiting on an unfinished download sees.
                length = end - start + 1
                self.send_response(206)
                self.send_header('Content-Type', 'video/mp4')
                self.send_header('Accept-Ranges', 'bytes')
                self.send_header('Content-Range', 'bytes %d-%d/%d' % (start, end, total))
                self.send_header('Content-Length', str(length))
                self.end_headers()
                try:
                    self.wfile.flush()
                    _sleep(hold_ms / 1000.0)
                    # The rest of the file lands: the player that was waiting on
                    # these bytes gets them, which is the other half of the
                    # check - a stall that clears because the bytes arrived.
                    self.wfile.write(clip[start:end + 1])
                except Exception:
                    pass
                return
            end = min(end, present - 1)
            body = clip[start:end + 1]
            self.send_response(206)
            self.send_header('Content-Type', 'video/mp4')
            self.send_header('Accept-Ranges', 'bytes')
            self.send_header('Content-Range', 'bytes %d-%d/%d' % (start, end, total))
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if p == '/api/avatar':
            self.send_response(404); self.end_headers(); return
        if p == '/api/avatar-b64':
            self._json({"error": "no profile photo"})
            return
        return super().do_GET()
    def do_POST(self):
        if self.path.split('?')[0] == '/test/pin-change':
            # A fixture affordance: the chat gains a pin, the way Telegram would
            # report it, so a harness can prove the banner re-reads the list.
            # ?reset=1 puts the fixture back for the next case.
            if (parse_qs(urlparse(self.path).query).get('reset') or [''])[0] == '1':
                STATS.pop('pins_changed', None)
            else:
                STATS['pins_changed'] = True
            return self._json({"ok": True})
        global DOWNLOADS
        length = int(self.headers.get('Content-Length', 0))
        raw = self.rfile.read(length) if length else b''
        route = self.path.split('?')[0]
        if route == '/test/state-delay':
            body = json.loads(raw or b'{}')
            STATS['state_delay_ms'] = int(body.get('ms') or 0)
            return self._json({"ms": STATS['state_delay_ms']})
        if route == '/test/fail-window':
            body = json.loads(raw or b'{}')
            STATS['window_fail_until'] = time.time() + float(body.get('seconds') or 0)
            return self._json({"until": STATS['window_fail_until']})
        if route == '/test/seed-window':
            # Rows for a peer the fixture does not otherwise serve, so a window
            # read for it answers with something and the merge actually runs. A
            # case whose reply is empty never reaches the journal at all.
            body = json.loads(raw or b'{}')
            peer_key = body.get('peer') or 'channel:901'
            ids = body.get('ids') or []
            # Only the ids being seeded are replaced: clearing the whole peer would
            # take the window the page already holds away from it.
            MESSAGES[:] = [m for m in MESSAGES
                           if not (m.get('peer_key') == peer_key and m.get('msg_id') in ids)]
            for one in ids:
                row = msg(int(one), int(time.time()) - 60, body.get('text') or ('row ' + str(one)),
                          sender=peer_key)
                row["peer_key"] = peer_key
                MESSAGES.append(row)
            return self._json({"ok": True, "peer": peer_key, "ids": ids})
        if route == '/test/drop-row':
            # A row the reply will not contain, while its id stays inside the
            # reply's range: that is the only way a "new row" can be undone by the
            # merge, because a server row inside the range that the reply does not
            # carry is dropped as deleted.
            body = json.loads(raw or b'{}')
            want = int(body.get('msg_id') or 0)
            keep = [m for m in MESSAGES if m.get("msg_id") != want]
            dropped = len(MESSAGES) - len(keep)
            MESSAGES[:] = keep
            return self._json({"dropped": dropped, "msg_id": want})
        if route == '/test/refresh-failed':
            body = json.loads(raw or b'{}')
            STATS['refresh_failed_until'] = time.time() + float(body.get('seconds') or 0)
            return self._json({"until": STATS['refresh_failed_until']})
        if route == '/test/stream-kill':
            with STREAM_LOCK:
                STREAM["down"] = True
                STREAM["kills"] += 1
            return self._json({"ok": True, "kills": STREAM["kills"]})
        if route == '/test/fail-state':
            # A resync that cannot read the status is the case where the page has
            # to end up suspect and say so, rather than half-reconciled and quiet.
            body = json.loads(raw or b'{}')
            STATS['state_fail_until'] = time.time() + float(body.get('seconds') or 0)
            return self._json({"until": STATS['state_fail_until']})
        if route == '/test/window-hold':
            # The next window read blocks until /test/window-release.
            WINDOW_HOLD.clear()
            with WINDOW_HOLD_LOCK:
                WINDOW_HOLD_NEXT["armed"] = True
            return self._json({"ok": True, "held": True})
        if route == '/test/stream-state':
            with SUBSCRIBERS_LOCK:
                return self._json({"subscribers": len(SUBSCRIBERS), "down": STREAM["down"]})
        if route == '/test/window-state':
            with WINDOW_HOLD_LOCK:
                return self._json({"waiting": WINDOW_HOLD_STATE["waiting"],
                                   "armed": WINDOW_HOLD_NEXT["armed"]})
        if route == '/test/window-release':
            WINDOW_HOLD.set()
            return self._json({"ok": True, "held": False})
        if route == '/test/publish':
            # Deliver a stream event while the page is mid-resync, the way the
            # core does: to every open stream, at that moment.
            body = json.loads(raw or b'{}')
            publish(body.get('name') or 'message', body.get('payload') or {})
            return self._json({"ok": True, "name": body.get('name') or 'message'})
        if route == '/test/resync-list':
            # The list changes while the stream is down, in a chat the reader is
            # not in: channel:904 has a peer but no dialog, so the answer is a
            # row the page has never held. Nothing publishes it - the stream is
            # down - so only the resync's dialog read can find it. This is the
            # change the no-chat case measures: with no window open, the list is
            # the page, and a gap while browsing the list is exactly when it is
            # stale.
            body = json.loads(raw or b'{}')
            text = body.get('text') or 'posted while the stream was down'
            if not any(d["dialog"]["peer_key"] == "channel:904" for d in DIALOGS):
                DIALOGS.append({
                    "peer": P["channel:904"],
                    "dialog": {"peer_key": "channel:904", "pinned": False, "unread": 1,
                               "top_message": 9040, "folder": 0, "order_ts": int(time.time())},
                    "last": {"peer_key": "channel:904", "msg_id": 9040, "sender_key": "channel:904",
                             "ts": int(time.time()), "text": text, "media_kind": "",
                             "media_json": "", "out": False, "reply_to": 0, "edit_ts": 0},
                })
            return self._json({"ok": True, "text": text, "peer": "channel:904"})
        if route == '/test/resync-list-clear':
            DIALOGS[:] = [d for d in DIALOGS if d["dialog"]["peer_key"] != "channel:904"]
            return self._json({"ok": True})
        if route == '/test/cached-sparse':
            body = json.loads(raw or b'{}')
            CACHED_SPARSE.update({"armed": bool(body.get('armed')),
                                  "anchor": int(body.get('anchor') or 601),
                                  "suffix": int(body.get('suffix') or 632)})
            return self._json({"ok": True, "armed": CACHED_SPARSE["armed"]})
        if route == '/test/cached-sparse-calls':
            return self._json({"full_reads": STATS.get("full_reads", []),
                               "partial_reads": STATS.get("partial_reads", []),
                               "message_requests": STATS.get("message_requests", [])})
        if route == '/test/resync-world-clear':
            GAP_WORLD.update({"armed": False, "added": [], "deleted": [], "deleted_rows": []})
            return self._json({"ok": True})
        if route == '/test/stream-restore':
            with STREAM_LOCK:
                STREAM["down"] = False
            return self._json({"ok": True})
        if route == '/test/resync-world':
            # The world changes while the stream is down: a message arrives in
            # the open chat, or one already on screen is deleted. Neither is
            # published, which is the point - only a resync can find either.
            body = json.loads(raw or b'{}')
            changed = {"added": 0, "deleted": []}
            GAP_WORLD.update({"armed": True, "peer": body.get('peer') or 'user:1', "added": [],
                              "deleted": [], "deleted_rows": []})
            if body.get('edit'):
                want = int(body['edit'].get('id') or 0)
                for m in MESSAGES:
                    if m.get('msg_id') == want and m.get('peer_key', 'user:1') == (body.get('peer') or 'user:1'):
                        m['text'] = body['edit'].get('text') or m.get('text')
                        # An explicit edit_ts lets a case send an edit OLDER than
                        # what the page holds, which must not win.
                        # `0 or time.time()` is time.time(): an explicit zero is
                        # a real value here, so it is tested for presence.
                        given = body['edit'].get('edit_ts')
                        m['edit_ts'] = int(given) if given is not None else int(time.time())
                        changed['edited'] = want
                        break
            if body.get('add'):
                new_id = max(m["msg_id"] for m in MESSAGES) + 1
                MESSAGES.append(msg(new_id, int(time.time()), body.get('text') or 'while you were away'))
                changed["added"] = new_id
                GAP_WORLD["added"].append(new_id)
            for one in body.get('delete') or []:
                keep, drop = [], []
                for m in MESSAGES:
                    (drop if (m.get('msg_id') == int(one) and m.get('peer_key', 'user:1') == 'user:1') else keep).append(m)
                if drop:
                    MESSAGES[:] = keep
                    GAP_WORLD["deleted"].append(int(one))
                    GAP_WORLD["deleted_rows"].extend(drop)
                    changed["deleted"].append(int(one))
            return self._json({"ok": True, **changed})
        if route == '/api/message-protection':
            # The core answers whether a message may leave the app. Here it
            # answers from the fixture's own state, and it answers twice for the
            # unknown one so a test can show that unknown withholds and that the
            # same request succeeds once the answer has been refreshed.
            body = json.loads(raw or b'{}')
            protected = {'502', '504'}

            def answer(one):
                if MODE != 'app-protected':
                    return {"state": "allowed"}
                if one == '505':
                    seen = STATS.setdefault("protection_asked", [])
                    seen.append(one)
                    if seen.count(one) == 1:
                        return {"state": "unknown",
                                "reason": "The app has not checked this message yet."}
                    return {"state": "allowed"}
                if one == '507':
                    return {"state": "unknown",
                            "reason": "The app has not checked this message yet."}
                if one in protected:
                    return {"state": "protected",
                            "reason": "This message is protected and cannot be copied."}
                return {"state": "allowed"}

            # A selection is copied as one action, so it is asked about as one
            # request and answered per message.
            STATS.setdefault("protection_requests", []).append(body)
            if body.get('ids'):
                return self._json({"states": {str(i): answer(str(i))["state"] for i in body['ids']}})
            msg_id = str(body.get('msg_id', ''))
            if MODE != 'app-protected':
                return self._json({"state": "allowed"})
            if msg_id == '505':
                seen = STATS.setdefault("protection_asked", [])
                seen.append(msg_id)
                if seen.count(msg_id) == 1:
                    return self._json({"state": "unknown",
                                       "reason": "The app has not checked this message yet."})
                return self._json({"state": "allowed"})
            if msg_id == '507':
                return self._json({"state": "unknown",
                                   "reason": "The app has not checked this message yet."})
            if msg_id in protected:
                return self._json({"state": "protected",
                                   "reason": "This message is protected and cannot be copied."})
            return self._json({"state": "allowed"})
        if route == '/test/reload-hold':
            # Hold every reload for this peer until the harness releases that one
            # request, so a superseded request and a live one overlap on purpose.
            body = json.loads(raw or b'{}')
            with RELOAD_HOLD_LOCK:
                RELOAD_HOLD["peer"] = body.get('peer') or ''
                RELOAD_HOLD["armed"] = bool(body.get('armed'))
                if not body.get('armed'):
                    for gate in RELOAD_HOLD["pending"]:
                        gate.set()
                    RELOAD_HOLD["pending"] = []
            return self._json({"ok": True})
        if route == '/test/reload-release':
            # Release the oldest held request, one at a time: the order is the
            # point, since the first one settling is what must not settle the
            # second one's button.
            with RELOAD_HOLD_LOCK:
                gate = RELOAD_HOLD["pending"].pop(0) if RELOAD_HOLD["pending"] else None
            if gate is not None:
                gate.set()
            return self._json({"ok": True, "released": gate is not None})
        if route == '/test/reload-pending':
            with RELOAD_HOLD_LOCK:
                return self._json({"pending": len(RELOAD_HOLD["pending"]), "entered": RELOAD_HOLD["entered"]})
        if route == '/test/reload-state':
            with RELOAD_HOLD_LOCK:
                return self._json({"armed": RELOAD_HOLD["armed"], "entered": RELOAD_HOLD["entered"],
                                   "peer": RELOAD_HOLD["peer"]})
        if route == '/api/history/reload' and MODE == 'app-unread':
            body = json.loads(raw or b'{}')
            gate = None
            with RELOAD_HOLD_LOCK:
                if RELOAD_HOLD["armed"] and RELOAD_HOLD["peer"] in ('', body.get('peer')):
                    gate = _threading.Event()
                    RELOAD_HOLD["pending"].append(gate)
                    RELOAD_HOLD["entered"] += 1
            if gate is not None:
                gate.wait(timeout=30)
            # The walk that re-establishes what the chat is missing. The page
            # opens its window afterwards, which is where a live answer comes
            # from; this only has to answer as the core does.
            STATS.setdefault("history_reloads", []).append(json.loads(raw or b'{}'))
            return self._json({"ran": True, "recovered": 0, "reached": True})
        if route == '/api/read-partial' and MODE == 'app-unread':
            body = json.loads(raw or b'{}')
            STATS.setdefault("partial_reads", []).append(body)
            # Production keeps provisional viewport progress separate from the
            # confirmed cursor and the badge: this only records how far the
            # reader looked and leaves the unread count for Telegram's own read
            # update (delivered in the harness as a dialog_meta event).
            return self._json({"ok": True})
        if route == '/api/read' and MODE == 'app-unread':
            body = json.loads(raw or b'{}')
            STATS.setdefault("full_reads", []).append(body)
            return self._json({"ok": True})
        if route == '/api/message/hide':
            # Nothing goes to Telegram: the core marks the row and answers with
            # the new count, and the next page carries the mark.
            body = json.loads(raw or b'{}')
            peer, mid = body.get('peer'), int(body.get('id') or 0)
            if not peer or mid <= 0:
                return self._json({"error": "That hide request was not valid."}, 400)
            STATS.setdefault("hides", []).append(body)
            if body.get('hidden'):
                HIDDEN_MESSAGES.add((peer, mid))
            else:
                HIDDEN_MESSAGES.discard((peer, mid))
            return self._json({"ok": True, "hidden_count": sum(1 for p, _ in HIDDEN_MESSAGES if p == peer)})
        if route == '/api/pin':
            # The real core sends messages.updatePinnedMessage and lets
            # Telegram's own update carry the result back. Here the request is
            # recorded and the dialog is moved directly, so the harness can
            # check both what the interface asked for and what it then shows.
            body = json.loads(raw or b'{}')
            STATS.setdefault("pins", []).append(body)
            # Telegram decides: the core answers the request, then publishes the
            # pin update, and only that changes what the page shows.
            pinned = body.get("id") if body.get("pin") else 0
            publish("dialog_meta", {"peer_key": body.get("peer"), "pinned_message": pinned})
            return self._json({"ok": True})
        if route == '/api/edit':
            body = json.loads(raw or b'{}')
            for row in MESSAGES:
                if row.get('peer_key') == body.get('peer') and row.get('msg_id') == body.get('id') and row.get('out'):
                    return self._json({'message': dict(row, text=body['text'], edit_ts=row['ts'] + 1)})
            return self._json({'error': 'Unknown message'})
        if route == '/api/vote':
            body = json.loads(raw or b'{}')
            VOTES.append(body)
            time.sleep(0.25)
            return self._json({'ok': True, 'votes': len(VOTES)})
        if route == '/test/bot-answer':
            # Test-only: what the next bot answer says, and whether Telegram
            # marked it as a dialog. Set per press so the shared keyboard
            # fixture keeps the exact buttons the other harnesses assert.
            BOT_ANSWER.update({k: v for k, v in json.loads(raw or b'{}').items() if k in BOT_ANSWER})
            return self._json(BOT_ANSWER)
        if route == '/test/state':
            # Test-only: queue an app state for the events stream. Used to take
            # the page out of the ready state and back as a different account.
            body = json.loads(raw or b'{}')
            state = dict(STATE_READY if body.get("state") == "ready" else STATE_PHONE)
            if body.get("self_id"):
                state = dict(state, self=dict(SELF, id=body["self_id"]))
            PENDING_STATES.append(state)
            publish("state", state)
            return self._json({"queued": len(PENDING_STATES)})
        if route == '/test/live-dialog-reset' and MODE == 'app-live':
            # The runner retries a harness against the same fixture process.
            # Reset only this mode's synthetic live dialog between attempts.
            STATS.pop("live_dialog", None)
            STATS.pop("live_lists", None)
            return self._json({"reset": True})
        if route == '/test/live-dialog':
            # Test-only: the chat the live message will land in. The harness
            # asks for it after it has asserted the chat is not there yet.
            STATS["live_dialog"] = True
            return self._json({"ok": True})
        if route == '/test/saved-dialog':
            # Test-only: the real Saved Messages dialog arrives, as it does after
            # the first thing is saved into it.
            STATS["saved_dialog"] = True
            return self._json({"ok": True})
        if route == '/test/self-premium':
            # Test-only: flip the account's own premium flag, which is what the
            # page gates custom reactions on.
            SELF["premium"] = bool(json.loads(raw or b'{}').get("premium"))
            return self._json({"premium": SELF["premium"]})
        if route == '/api/premium':
            PREMIUM.update({k: bool(v) for k, v in json.loads(raw or b'{}').items() if k in PREMIUM})
            return self._json(PREMIUM)
        if route == '/api/debug/auto-download':
            # The panel's ownership rules are about answers that arrive late,
            # fail, or overtake each other; a fixture that can only answer fast
            # and correctly cannot show any of them.
            AUTO_DOWNLOAD_DEBUG.update(json.loads(raw or b'{}'))
            return self._json(AUTO_DOWNLOAD_DEBUG)
        if route == '/api/auto-download':
            posted = json.loads(raw or b'{}')
            STATS.setdefault("auto_download_posts", []).append(posted)
            delays = AUTO_DOWNLOAD_DEBUG.get("post_delays") or []
            if delays:
                time.sleep(max(0, delays.pop(0)) / 1000.0)
            AUTO_DOWNLOAD.update({
                "photos": bool(posted.get("photos")),
                "videos": bool(posted.get("videos")),
                "files": bool(posted.get("files")),
                "voice": bool(posted.get("voice")),
                "limit_mb": int(posted.get("limit_mb") or AUTO_DOWNLOAD["limit_mb"]),
            })
            return self._json(AUTO_DOWNLOAD)
        if route == '/api/storage/media/clear':
            freed = dict(CACHED_MEDIA)
            CACHED_MEDIA.update({"bytes": 0, "files": 0})
            return self._json(freed)
        if route == '/api/keep':
            KEEP.update({k: bool(v) for k, v in json.loads(raw or b'{}').items() if k in KEEP})
            return self._json(KEEP)
        if route == '/api/client-identity':
            CLIENT_IDENTITY["as_android"] = bool(json.loads(raw or b'{}').get("as_android"))
            return self._json(CLIENT_IDENTITY)
        if route == '/api/debug/identity-in-use':
            # Test-only: the connect that would apply a pending choice.
            CLIENT_IDENTITY["in_use_as_android"] = bool(json.loads(raw or b'{}').get("as_android"))
            return self._json(CLIENT_IDENTITY)
        if route == '/api/proxy':
            body = json.loads(raw or b'{}')
            if body.get("enabled"):
                addr = str(body.get("address") or "")
                if ":" not in addr or not addr.rsplit(":", 1)[-1].isdigit():
                    return self._json_error(400, "that proxy is not valid: write the address as host:port")
                if body.get("kind", "mtproxy") == "mtproxy" and not str(body.get("secret") or ""):
                    return self._json_error(400, "that proxy is not valid: an MTProxy needs its secret")
            for k in PROXY:
                if k in body:
                    PROXY[k] = body[k]
            PROXY["enabled"] = bool(body.get("enabled"))
            return self._json(PROXY)
        if route == '/api/proxy/test':
            return self._json({"ok": True})
        if route == '/api/ghost':
            GHOST.update({k: bool(v) for k, v in json.loads(raw or b'{}').items() if k in GHOST})
            return self._json(GHOST)
        if route == '/api/vault/scan':
            return self._json({"scanned": 6, "scan": VAULT["scan"]})
        if route == '/api/vault/download':
            body = json.loads(raw or b'{}')
            row = {"id": len(DOWNLOADS) + 1, "media_id": f"{body.get('peer')}|{body.get('msg_id')}",
                   "variant": body.get("variant", ""), "file_id": body.get("file_id", 0),
                   "file_name": body.get("name", ""), "state": "queued", "offset": 0,
                   "size": body.get("size", 0), "priority": 0}
            DOWNLOADS.append(row)
            return self._json({"download": row})
        if route == '/api/downloads/action':
            body = json.loads(raw or b'{}')
            for row in DOWNLOADS:
                if row["id"] == body.get("id"):
                    row["state"] = {"pause": "paused", "resume": "queued", "remove": "removed"}.get(body.get("action"), row["state"])
            return self._json({"ok": True})
        if route == '/api/typing':
            STATS["typing"] += 1
        if route == '/api/draft':
            # The composer's server-side draft sync: record what was sent so a
            # harness can see the text, the clear (empty text) and the peer.
            try:
                STATS.setdefault("drafts", []).append(json.loads(raw or b'{}'))
            except Exception:
                pass
            return self._json({"ok": True})
        if route == '/api/sticker-search':
            return self._json({'stickers': [{'doc': '6361600000000000003', 'alt': 'Match'}]})
        if route == '/api/sticker-collection':
            return self._json({'ok': True})
        if route == '/api/send-sticker':
            body = {}
            try:
                body = json.loads(raw or b'{}')
            except Exception:
                pass
            STATS.setdefault("stickers_sent", []).append(body)
            if os.environ.get("STICKER_MODE") == "fail":
                self.send_response(502); self.end_headers()
                self.wfile.write(b'{"error":"Telegram refused the sticker."}')
                return
            peer = body.get("peer") or ""
            doc = int(body.get("doc") or 0)
            n = STATS.setdefault("sent", 0) + 1
            STATS["sent"] = n
            return self._json({"message": {
                "msg_id": 70000 + n, "peer_key": peer, "sender_key": "user:5012345678",
                "text": "", "ts": int(_t.time()), "out": True, "silent": bool(body.get("silent")),
                "media_kind": "sticker", "media_json": '{"sticker_id":%d}' % doc,
            }})
        if route == '/test/hold-send':
            body = json.loads(raw or b'{}')
            if body.get('hold'):
                SEND_HELD.clear()
            else:
                SEND_HELD.set()
            return self._json({"held": not SEND_HELD.is_set()})
        if route == '/api/send':
            # A held send is one the server has not answered: the page keeps its
            # own row, which is what a resync has to leave alone.
            if not SEND_HELD.is_set():
                SEND_HELD.wait(30)
            # SEND_MODE: "settle" answers after a pause with the message the
            # server stored; "silent" answers with no message at all, the case
            # that used to tell the user to reopen the chat; "fail" is a real
            # failure the bubble has to own.
            body = {}
            try:
                body = json.loads(raw or b'{}')
            except Exception:
                pass
            mode = os.environ.get("SEND_MODE", "settle")
            if mode == "fail":
                self.send_response(500); self.end_headers()
                self.wfile.write(b'{"error":"Telegram refused the message."}')
                return
            _t.sleep(1.2)
            if mode == "silent":
                self._json({"ok": True})
                return
            n = STATS.setdefault("sent", 0) + 1
            STATS["sent"] = n
            # What the page asked to send, kept so a harness can check the
            # entities that went out rather than only what came back.
            STATS.setdefault("sent_bodies", []).append(body)
            self._json({"ok": True, "message": {
                "peer_key": body.get("peer", "user:1"), "msg_id": 9000 + n,
                "sender_key": "user:1", "ts": int(_t.time()), "text": body.get("text", ""),
                "media_kind": "", "media_json": "",
                "entities": json.dumps(body.get("entities") or []), "out": True,
                "reply_to": body.get("reply_to", 0), "edit_ts": 0, "reactions": ""}})
            return
        if route == '/api/bot-button' and MODE == 'app-inline':
            body = json.loads(raw or b'{}')
            STATS.setdefault("bot_buttons", []).append(body)
            # Telegram says which answers are dialogs. One button here answers
            # with the alert flag and one without, so a harness can see both
            # shapes from the same page.
            return self._json(dict(BOT_ANSWER, url="https://example.invalid/ignored"))
        if route == '/api/open-link':
            try:
                STATS.setdefault("links", []).append(json.loads(raw or b'{}').get("url", ""))
            except Exception:
                pass
            return self._json({"kind": "telegram", "peer": "user:1"})
        self._json({"ok": True})

socketserver.TCPServer.allow_reuse_address = True
port = int(sys.argv[1])
handler = H
if MODE == 'site':
    handler = partial(http.server.SimpleHTTPRequestHandler, directory=os.path.join(HERE, '..', '..', 'docs'))
with socketserver.ThreadingTCPServer(("127.0.0.1", port), handler) as httpd:
    ready = os.environ.get("UNO_UI_FIXTURE_READY")
    if ready:
        # Construction already bound and activated this process's loopback socket.
        # The receipt is exclusive to this invocation; standalone use needs none.
        with open(ready, "x", encoding="ascii") as receipt:
            print(os.getpid(), httpd.server_address[1], file=receipt)
    httpd.serve_forever()
