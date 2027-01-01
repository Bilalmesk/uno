"""The mixed fixture is stable, complete, and served the way the page pages.

Run: python3 -m unittest test.ui.test_mixed_chat
     python3 -m unittest discover -s test/ui -p 'test_mixed_chat.py'
"""

import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import time
import unittest
import urllib.request

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from mixed_chat import composition, mixed_chat, page  # noqa: E402


class MixedChatTest(unittest.TestCase):
    def test_same_seed_same_rows(self):
        self.assertEqual(mixed_chat(2000, seed=7), mixed_chat(2000, seed=7))

    def test_different_seed_different_rows(self):
        self.assertNotEqual(mixed_chat(2000, seed=7), mixed_chat(2000, seed=8))

    def test_ids_ascend_without_duplicates_and_time_never_goes_back(self):
        rows = mixed_chat(100000, seed=1)
        ids = [m["msg_id"] for m in rows]
        self.assertEqual(len(ids), 100000)
        self.assertEqual(len(set(ids)), 100000)
        self.assertEqual(ids, sorted(ids))
        stamps = [m["ts"] for m in rows]
        self.assertEqual(stamps, sorted(stamps))

    def test_hundred_thousand_rows_hold_every_shape(self):
        counts = composition(mixed_chat(100000, seed=1))
        # Scheduled composition, so these are floors the generator owes a
        # measurement, not numbers one seed happened to produce.
        self.assertGreater(counts["text"], 50000)
        self.assertGreater(counts["arabic"], 1000)
        self.assertGreater(counts["replies"], 5000)
        self.assertGreater(counts["reactions"], 5000)
        self.assertGreater(counts["edited"], 5000)
        self.assertGreater(counts["forwarded"], 5000)
        self.assertGreater(counts["deleted_id_gaps"], 50)
        self.assertGreater(counts["partial_media_metadata"], 0)
        for kind in ("photo", "video", "gif", "round", "voice", "audio",
                     "file", "sticker"):
            self.assertGreater(counts["media"].get(kind, 0), 1000, kind)

    def test_media_rows_declare_a_shape_or_are_counted_partial(self):
        for m in mixed_chat(5000, seed=3):
            if m["media_kind"] in ("photo", "video", "gif", "round", "sticker"):
                info = json.loads(m["media_json"])
                if "w" in info:
                    self.assertGreater(info["w"], 0)
                    self.assertGreater(info["h"], 0)

    def test_paging_walks_the_whole_chat_without_gaps_or_duplicates(self):
        rows = mixed_chat(100000, seed=1)
        seen, before = [], 0
        while True:
            chunk, before = page(rows, before=before, limit=50)
            self.assertTrue(chunk)
            self.assertEqual([m["msg_id"] for m in chunk],
                             sorted(m["msg_id"] for m in chunk))
            seen = [m["msg_id"] for m in chunk] + seen
            if not before:
                break
        self.assertEqual(seen, [m["msg_id"] for m in rows])

    def test_empty_and_negative_counts(self):
        self.assertEqual(mixed_chat(0), [])
        with self.assertRaises(ValueError):
            mixed_chat(-1)
        with self.assertRaises(ValueError):
            page([], limit=0)


class MixedStubTest(unittest.TestCase):
    """The stub serves the mixed chat in pages, as the core answers."""

    def test_stub_serves_mixed_pages(self):
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            port = probe.getsockname()[1]
        env = dict(os.environ, MIXED_CHAT="100000", MIXED_CHAT_SEED="1")
        proc = subprocess.Popen(
            [sys.executable, str(HERE / "stub.py"), str(port), "app-mixed"],
            env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            base = "http://127.0.0.1:%d" % port
            deadline = time.time() + 30
            while True:
                try:
                    with urllib.request.urlopen(base + "/api/dialogs", timeout=2) as r:
                        dialogs = json.load(r)["dialogs"]
                    break
                except OSError:
                    if time.time() > deadline:
                        raise
                    time.sleep(0.1)
            self.assertEqual(len(dialogs), 1)
            newest = dialogs[0]["last"]
            self.assertGreater(newest["msg_id"], 100000)  # deleted-id gaps

            def fetch(before=0):
                url = base + "/api/messages?peer=user:1&limit=50"
                if before:
                    url += "&before=%d" % before
                with urllib.request.urlopen(url, timeout=5) as r:
                    return json.load(r)

            first = fetch()
            self.assertEqual(len(first["messages"]), 50)
            self.assertEqual(first["messages"][-1]["msg_id"], newest["msg_id"])
            self.assertTrue(first["next_before"])
            second = fetch(first["next_before"])
            self.assertEqual(len(second["messages"]), 50)
            self.assertLess(second["messages"][-1]["msg_id"],
                            first["messages"][0]["msg_id"])
            kinds = {m["media_kind"] for m in first["messages"] + second["messages"]}
            self.assertIn("", kinds)
            self.assertTrue(kinds - {""}, "a mixed page held no media row")
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()


if __name__ == "__main__":
    unittest.main()
