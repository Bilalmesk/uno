"""A deterministic mixed-content chat for conversation-screen verification.

The long fixture in stub.py (long_chat) is plain text on purpose, and its own
comment says what that cannot prove: a rule that only matters when a row holds
a photo, a quote or a reaction matches nothing there, so a measurement on it
is the floor of such a rule's cost and never its ceiling. This generator is
the other half of that pair: the same seeded, clock-free determinism, with
the row shapes a real conversation screen has to lay out.

Same seed, same rows, same order, same timestamps, every run, on every
machine. The composition is scheduled rather than drawn, so a 100,000-row
chat holds known minimum counts of each shape instead of whatever a random
draw happened to produce; the seed only picks which line of the corpus a
text row carries and which media size it declares.

What it is not: it is not the app. Generating or paging these rows proves
the fixture is stable and complete; it says nothing about cached-open time,
frame time or layout shift in the page. Those numbers come from serving
this chat through the stub and measuring the page, for example:

    MIXED_CHAT=100000 MIXED_CHAT_SEED=1 python3 test/ui/stub.py 8099 app-mixed
    node test/ui/css-recalc-cost.js --url http://127.0.0.1:8099 --peer user:1

Album grouping is not generated: the stub has no album row shape to copy,
so inventing one here would let the fixture agree with itself instead of
with the core. Deleted messages are id gaps, the way a history with
deletions actually pages.
"""

import argparse
import json
import random
import time

# Every fourth row is media, cycling this schedule; the rest are text.
# Scheduled, not drawn, so composition minimums hold at any size.
MEDIA_SCHEDULE = (
    "photo", "video", "photo", "voice", "sticker",
    "photo", "file", "gif", "audio", "round",
)

TEXT_LINES = (
    "did the login flow finally work with the two-step password?",
    "yes, history loads a page at a time and the cache keeps the rest",
    "ok",
    "send me the build when it finishes, I'll test it tonight",
    "مرحبا، الحلقة 7 جاهزة الآن",
    "شكرا، سأحمّلها الليلة إن شاء الله",
    "الملف وصل؟ check the second part please",
    "mixed اتجاه text with 1080p and a number 42 inside",
    "the queue skips files it has already converted, which is why the count looked off",
    "deploy is green: https://example.com/runs/1234567890 and the installer is on the page",
)

LONG_LINE = (
    "A long message that wraps over several lines so the window holds tall "
    "rows beside short ones, with a link https://example.com/some/long/path "
    "and enough words that grouping, quoting and selection all have to lay "
    "it out rather than take the single-line path. "
)

# Declared media sizes: portrait, panorama, ordinary, tiny, tall.
MEDIA_SIZES = ((1080, 1920), (2400, 800), (1200, 900), (320, 200), (64, 64), (800, 1200))


def _media_json(kind, rnd, partial):
    info = {"kind": kind}
    if kind in ("photo", "video", "gif", "round", "sticker"):
        w, h = MEDIA_SIZES[rnd.randrange(len(MEDIA_SIZES))]
        if kind in ("round", "sticker"):
            w = h = 512 if kind == "sticker" else 240
        if not partial:
            info["w"], info["h"] = w, h
    if kind in ("video", "gif", "round", "voice", "audio"):
        info["duration"] = 2 + rnd.randrange(120)
    if kind != "photo":
        info["size"] = 900 + rnd.randrange(200000)
        info["mime"] = {
            "video": "video/mp4", "gif": "video/mp4", "round": "video/mp4",
            "voice": "audio/ogg", "audio": "audio/mpeg",
            "sticker": "image/webp", "file": "application/pdf",
        }[kind]
    if kind in ("audio", "file"):
        info["name"] = "track.mp3" if kind == "audio" else "notes.pdf"
    return json.dumps(info)


def mixed_chat(n, seed=1, peer_key="user:1"):
    """n mixed messages, newest last, the same on every run.

    Ids ascend with occasional gaps where a deleted message would have
    been. Timestamps come from a fixed epoch, never the clock.
    """
    if n < 0:
        raise ValueError("n must not be negative")
    rnd = random.Random(seed)
    t0 = 1735000000
    rows = []
    msg_id = 0
    for i in range(1, n + 1):
        msg_id += 1
        if i % 997 == 0:
            msg_id += 1  # a deleted message: the id is simply absent
        ts = t0 + i * 47
        # Sender changes in blocks, so grouped runs exist beside singletons.
        sender = peer_key if (i // 3) % 2 == 0 else "user:2"
        kind = MEDIA_SCHEDULE[(i // 4) % len(MEDIA_SCHEDULE)] if i % 4 == 0 else ""
        text = ""
        if kind:
            if i % 5 == 0:
                text = TEXT_LINES[rnd.randrange(len(TEXT_LINES))]
        elif i % 9 == 0:
            text = LONG_LINE * 2
        else:
            text = TEXT_LINES[rnd.randrange(len(TEXT_LINES))]
        row = {
            "peer_key": peer_key,
            "msg_id": msg_id,
            "sender_key": sender,
            "ts": ts,
            "text": text,
            "media_kind": kind,
            "media_json": _media_json(kind, rnd, partial=(i % 101 == 0)) if kind else "",
            "out": i % 3 == 0,
            "reply_to": msg_id - 7 if i % 11 == 0 and msg_id > 7 else 0,
            "edit_ts": ts + 300 if i % 17 == 0 else 0,
        }
        if i % 13 == 0:
            row["reactions"] = json.dumps(
                [{"emoji": "👍", "count": 1 + i % 5, "chosen": i % 26 == 0}])
        if i % 19 == 0:
            row["forwarded"] = 1
            row["forward_name"] = "Uno Releases"
            row["forward_key"] = "channel:901"
        rows.append(row)
    return rows


def page(messages, before=0, limit=50):
    """One history page, oldest first, with the cursor the core answers.

    Mirrors the stub's app-long paging so a test can walk the whole chat
    the way the page does and prove no row is skipped or served twice.
    """
    if limit < 1:
        raise ValueError("limit must be positive")
    end = len(messages)
    if before:
        lo, hi = 0, end
        while lo < hi:
            mid = (lo + hi) // 2
            if messages[mid]["msg_id"] < before:
                lo = mid + 1
            else:
                hi = mid
        end = lo
    start = max(0, end - limit)
    chunk = messages[start:end]
    next_before = chunk[0]["msg_id"] if start > 0 else 0
    return chunk, next_before


def composition(messages):
    """Counts a report can quote beside a measurement."""
    counts = {"messages": len(messages), "text": 0, "arabic": 0,
              "replies": 0, "reactions": 0, "edited": 0, "forwarded": 0,
              "partial_media_metadata": 0, "media": {}}
    for m in messages:
        if m["media_kind"]:
            counts["media"][m["media_kind"]] = counts["media"].get(m["media_kind"], 0) + 1
            info = json.loads(m["media_json"] or "{}")
            if m["media_kind"] in ("photo", "video", "gif", "round", "sticker") \
                    and ("w" not in info or "h" not in info):
                counts["partial_media_metadata"] += 1
        else:
            counts["text"] += 1
        if any("؀" <= ch <= "ۿ" for ch in m["text"]):
            counts["arabic"] += 1
        counts["replies"] += bool(m["reply_to"])
        counts["reactions"] += bool(m.get("reactions"))
        counts["edited"] += bool(m["edit_ts"])
        counts["forwarded"] += bool(m.get("forwarded"))
    if messages:
        ids = [m["msg_id"] for m in messages]
        counts["deleted_id_gaps"] = ids[-1] - ids[0] + 1 - len(ids)
    return counts


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--count", type=int, default=100000)
    parser.add_argument("--seed", type=int, default=1)
    args = parser.parse_args()
    started = time.perf_counter()
    rows = mixed_chat(args.count, args.seed)
    generated_ms = (time.perf_counter() - started) * 1000
    started = time.perf_counter()
    payload = json.dumps(rows, ensure_ascii=False).encode("utf-8")
    encoded_ms = (time.perf_counter() - started) * 1000
    # Fixture cost only: what generating and encoding the chat costs here.
    # It is not a cached-open, frame or layout number for the app.
    print(json.dumps({
        "seed": args.seed,
        "composition": composition(rows),
        "generate_ms": round(generated_ms, 1),
        "json_encode_ms": round(encoded_ms, 1),
        "json_bytes": len(payload),
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
