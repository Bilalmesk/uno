"""The inventory's three edge cases: a path the sparse checkout never fetched, a
file with no hits, and a symlink. The first must fail loudly, the second must be
listed with zero hits, the third must be skipped."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import inventory  # noqa: E402


def git(root, *args):
    subprocess.run(["git", "-C", str(root), *args], check=True,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


class InventoryCases(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root)
        reference = self.root / "reference"
        reference.mkdir()
        (reference / "hit.cpp").write_text('auto x = tr::someControlName;\n', encoding="utf-8")
        (reference / "quiet.cpp").write_text("int unrelated = 0;\n", encoding="utf-8")
        (reference / "target.cpp").write_text("int target = 0;\n", encoding="utf-8")
        os.symlink("target.cpp", reference / "link.cpp")
        git(reference, "init", "-q")
        git(reference, "add", "-A")
        git(reference, "-c", "user.email=a@b", "-c", "user.name=a", "commit", "-qm", "x")
        os.environ["PROJECT"] = "test/client"
        os.environ["REVISION"] = "0" * 40
        self.cwd = os.getcwd()
        os.chdir(self.root)
        self.addCleanup(os.chdir, self.cwd)

    def read_files(self):
        rows = (self.root / "inventory" / "files.jsonl").read_text(encoding="utf-8").splitlines()
        return {json.loads(row)[0]: json.loads(row) for row in rows}

    def test_hits_zero_hits_and_symlink(self):
        inventory.index()
        files = self.read_files()
        self.assertEqual(files["hit.cpp"][3], 1, "the one reference is counted")
        self.assertEqual(files["quiet.cpp"][3], 0, "a file with no hits is listed, not dropped")
        self.assertNotIn("link.cpp", files, "a symlink is skipped, not read through")

    def test_bytes_must_match_the_tree(self):
        (self.root / "reference" / "hit.cpp").write_text("int changed = 0;\n", encoding="utf-8")
        with self.assertRaises(ValueError):
            inventory.index()

    def test_missing_sparse_path_fails(self):
        # A tracked file the sparse checkout never fetched: the listing would be
        # of something other than the revision, so it fails instead.
        (self.root / "reference" / "hit.cpp").unlink()
        with self.assertRaises((ValueError, FileNotFoundError)):
            inventory.index()


if __name__ == "__main__":
    unittest.main()
