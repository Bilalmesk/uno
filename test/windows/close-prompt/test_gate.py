import subprocess
import tempfile
import unittest
from pathlib import Path

from gate import close_paths, gate


class CloseGate(unittest.TestCase):
    def setUp(self):
        tmp = self.enterContext(tempfile.TemporaryDirectory())
        self.repo = Path(tmp)
        self.git("init", "-q", "--initial-branch=main")
        self.git("config", "user.name", "Test")
        self.git("config", "user.email", "test@example.invalid")
        self.first = self.commit("README.md", "initial")
        self.git("switch", "-q", "-c", "topic")
        self.head = self.commit("web/static/app.css", "changed titlebar CSS")
        self.git("switch", "-q", "main")
        self.base = self.commit("README.md", "main advanced")
        self.git("merge", "-q", "--no-ff", "topic", "-m", "proposed merge")
        self.candidate = self.git("rev-parse", "HEAD")
        self.tree = self.git("rev-parse", "HEAD^{tree}")

    def git(self, *args):
        return subprocess.run(
            ["git", *args], cwd=self.repo, check=True, capture_output=True, text=True,
        ).stdout.strip()

    def commit(self, path, text):
        out = self.repo / path
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(text + "\n", encoding="utf-8")
        self.git("add", "--", path)
        self.git("commit", "-q", "-m", text)
        return self.git("rev-parse", "HEAD")

    def test_close_path_filter_does_not_miss_css_or_js(self):
        relevant = [
            "shell/src/main.rs", "web/static/app.css", "web/static/app.js",
            "web/static/window-close.js", "web/static/window-close.css",
            "web/static/index.html", "test/windows/close-prompt/gate.py",
            ".github/workflows/build.yml",
            # Both are frozen by audit.py, so a push touching either has to
            # reach the job that runs the audit.
            "test/windows/setup-upgrade.ps1", "test/pipe/stub/main.go",
        ]
        self.assertEqual(close_paths(["README.md", "web/static/app.css.bak", "other/shell/test"] + relevant), relevant)

    def test_pr_tests_the_merge_tree_and_filters_from_its_base(self):
        self.assertEqual(
            gate("pull_request", self.candidate, pr_base=self.base, pr_head=self.head, cwd=self.repo),
            (self.base, self.candidate, self.tree, ["web/static/app.css"]),
        )

    def test_pr_rejects_wrong_checkout(self):
        with self.assertRaisesRegex(ValueError, "checkout is not"):
            gate("pull_request", self.head, pr_base=self.base, pr_head=self.head, cwd=self.repo)

    def test_pr_rejects_stale_or_swapped_parents(self):
        for base, head in ((self.base, self.first), (self.head, self.base)):
            with self.subTest(base=base, head=head), self.assertRaisesRegex(ValueError, "not the proposed merge"):
                gate("pull_request", self.candidate, pr_base=base, pr_head=head, cwd=self.repo)

    def test_pr_accepts_a_merge_cut_against_a_newer_base_that_descends_from_the_events(self):
        # The race that left the probe with no result file: the event carried
        # the older base, GitHub cut the merge against the newer main. Same
        # question, newer base, and the tree that was tested is the first parent.
        self.assertEqual(
            gate("pull_request", self.candidate, pr_base=self.first, pr_head=self.head, cwd=self.repo),
            (self.base, self.candidate, self.tree, ["web/static/app.css"]),
        )

    def test_pr_rejects_a_base_that_does_not_descend_from_the_events(self):
        # The head is not an ancestor of the merge's first parent, so this is
        # not a newer base at all: it is a different one.
        with self.assertRaisesRegex(ValueError, "does not descend"):
            gate("pull_request", self.candidate, pr_base=self.head, pr_head=self.head, cwd=self.repo)

    def test_push_filters_from_previous_tip_even_across_multiple_commits(self):
        self.commit("docs/readme.md", "unrelated push tail")
        candidate = self.git("rev-parse", "HEAD")
        base, tested, tree, paths = gate("push", candidate, before=self.base, cwd=self.repo)
        self.assertEqual((base, tested, tree, paths), (
            self.base, candidate, self.git("rev-parse", "HEAD^{tree}"), ["web/static/app.css"],
        ))
        self.assertEqual(gate("push", candidate, before=self.candidate, cwd=self.repo)[3], [])

    def test_push_rejects_unknown_or_non_ancestor_base(self):
        with self.assertRaisesRegex(ValueError, "exact previous SHA"):
            gate("push", self.candidate, before="0" * 40, cwd=self.repo)
        with self.assertRaises(subprocess.CalledProcessError):
            gate("push", self.candidate, before="a" * 40, cwd=self.repo)

    def test_release_or_other_event_cannot_be_misread_as_a_pr(self):
        with self.assertRaisesRegex(ValueError, "Not a pull request or a main push"):
            gate("workflow_dispatch", self.candidate, cwd=self.repo)


if __name__ == "__main__":
    unittest.main()
