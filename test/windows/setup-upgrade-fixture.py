"""Seed and verify synthetic Windows upgrade data on a disposable runner."""

import argparse
import sqlite3
from contextlib import closing
from pathlib import Path

ACCOUNT = "ab1234567890abcdef1234567890abcd"
PROFILE = f"accounts/{ACCOUNT}"
FIXTURES = {
    "session.bin": b"synthetic legacy session\x00\xff",
    "session.json": b'{"fixture":"legacy session index"}',
    "session.bin.tmp": b"synthetic legacy staging",
    f"account-sessions/{ACCOUNT}.bin": b"synthetic account session\x00\xff",
    f"account-sessions/{ACCOUNT}.bin.tmp": b"synthetic account staging",
    f"account-sessions/{ACCOUNT}.json": b'{"fixture":"account session index"}',
    f"account-sessions/{ACCOUNT}.json.tmp": b"synthetic account index staging",
    "config.json": b'{"theme":"graphite","fixture":"legacy settings"}',
    f"{PROFILE}/config.json": b'{"theme":"default","fixture":"account settings"}',
    "downloads/keep.bin": bytes(range(256)) * 4,
}
DATABASES = ("uno.db", f"{PROFILE}/uno.db")
PEER = "user:881174"
MESSAGE = 901


def row(relative):
    return (PEER, MESSAGE, PEER, 1700000000, f"Synthetic saved message in {relative}")


def seed(root):
    for relative, expected in FIXTURES.items():
        path = root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(expected)
    for relative in DATABASES:
        with closing(sqlite3.connect(root / relative, timeout=10)) as db:
            # The already-started old core may have made this table. Match its
            # legacy columns/defaults so unopened account databases also hold
            # a real Uno message rather than a text file named uno.db.
            db.executescript("""
                CREATE TABLE IF NOT EXISTS messages (
                    peer_key TEXT NOT NULL, msg_id INTEGER NOT NULL,
                    sender_key TEXT NOT NULL DEFAULT '', ts INTEGER NOT NULL DEFAULT 0,
                    text TEXT NOT NULL DEFAULT '', media_kind TEXT NOT NULL DEFAULT '',
                    media_json TEXT NOT NULL DEFAULT '', entities TEXT NOT NULL DEFAULT '',
                    out INTEGER NOT NULL DEFAULT 0, reply_to INTEGER NOT NULL DEFAULT 0,
                    edit_ts INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (peer_key, msg_id)
                );
            """)
            db.execute(
                "INSERT INTO messages (peer_key, msg_id, sender_key, ts, text) VALUES (?, ?, ?, ?, ?)",
                row(relative),
            )
            db.commit()
            # Prove the candidate preserved committed data; the fixture does
            # not claim the helper gracefully drains live core transactions.
            if db.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()[0] != 0:
                raise SystemExit(f"Could not checkpoint synthetic database {relative}")


def verify(root):
    for relative, expected in FIXTURES.items():
        path = root / relative
        if not path.is_file() or path.read_bytes() != expected:
            raise SystemExit(f"Missing or changed synthetic fixture {relative}")
    for relative in DATABASES:
        path = root / relative
        if not path.is_file():
            raise SystemExit(f"Missing synthetic database {relative}")
        # A missing path must never pass by creating a replacement database.
        with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)) as db:
            if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
                raise SystemExit(f"SQLite integrity check failed for {relative}")
            rows = db.execute(
                "SELECT peer_key, msg_id, sender_key, ts, text FROM messages WHERE peer_key=? AND msg_id=?",
                (PEER, MESSAGE),
            ).fetchall()
            if rows != [row(relative)]:
                raise SystemExit(f"Missing or changed synthetic message in {relative}")
    print("Verified synthetic session/settings/download bytes and two intact SQLite messages.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("seed", "verify"))
    parser.add_argument("root", type=Path)
    args = parser.parse_args()
    {"seed": seed, "verify": verify}[args.action](args.root)
