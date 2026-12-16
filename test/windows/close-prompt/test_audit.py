import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

AUDIT = Path(__file__).resolve().parent / "audit.py"

WORKFLOW = """name: build
on:
  push:
    branches: [main]
jobs:
  advisories:
    name: Dependency advisories
    runs-on: ubuntu-latest
  # Isolated proof for this draft only. Never starts an installer.
  close-confirmation-native:
    name: Window close confirmation on Windows (draft probe)
    runs-on: windows-latest
  # The setup window is its own .NET program.
  setup-ui:
    name: The setup window compiles
    runs-on: windows-latest
  # A version string lives here too, as it does in the real file.
  version-line: "0.1.65"
"""


def bare_workflow():
    """The fixture workflow with the probe block cut out."""
    start = WORKFLOW.index("  # Isolated proof")
    end = WORKFLOW.index("  # The setup window")
    return WORKFLOW[:start] + WORKFLOW[end:]


class AuditNormalisation(unittest.TestCase):
    """The workflow comparison, driven as the job drives it.

    Every one of these tests passed while the normalisation was deleted, which
    is why they exist: a guard nothing tests is a guard that can be removed in
    silence. Each case builds a real two- or three-commit repository and calls
    audit.py the way the after-merge job calls it.
    """

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.repo = Path(self.tmp.name)
        self.git("init", "-q")
        self.git("config", "user.email", "test@example.invalid")
        self.git("config", "user.name", "test")
        self.write(WORKFLOW)
        # audit.py also asserts the untouched files and the close assets, so the
        # fixture carries them the way the repository does.
        for rel, text in (
            ("test/windows/setup-upgrade.ps1", "# setup upgrade script\n"),
            ("test/pipe/stub/main.go", "package main\n"),
            ("web/static/window-close.js", "// renderer\n"),
            ("web/static/window-close.css", "/* panel */\n"),
        ):
            path = self.repo / rel
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8")
        self.first = self.commit("first")

    def tearDown(self):
        self.tmp.cleanup()

    def git(self, *args):
        return subprocess.run(
            ["git", "-C", str(self.repo), *args],
            check=True, capture_output=True, text=True,
        ).stdout.strip()

    def write(self, text):
        path = self.repo / ".github" / "workflows" / "build.yml"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")

    def commit(self, message):
        self.git("add", "-A")
        self.git("commit", "-q", "-m", message)
        return self.git("rev-parse", "HEAD")

    def audit(self, baseline, candidate):
        return subprocess.run(
            [sys.executable, str(AUDIT), str(self.repo), baseline, candidate, "--workflow-only"],
            capture_output=True, text=True,
        )

    def test_a_version_only_bump_passes_and_says_what_it_normalised(self):
        self.write(WORKFLOW.replace("0.1.65", "0.1.66"))
        bumped = self.commit("release: 0.1.66")
        result = self.audit(self.first, bumped)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("normalised", result.stdout)
        # The counts, not just the word: a pattern that stops matching must be
        # visible as zero rather than as a quiet pass.
        self.assertIn("normalised 1 version literals on the baseline", result.stdout)
        self.assertIn("and 1 on the candidate", result.stdout)
        self.assertIn("0.1.65", result.stdout)
        self.assertIn("0.1.66", result.stdout)

    def test_a_bump_that_also_edits_a_job_still_fails(self):
        edited = WORKFLOW.replace("0.1.65", "0.1.66").replace(
            "name: Dependency advisories", "name: Dependency advisories (edited)"
        )
        self.write(edited)
        bad = self.commit("release: 0.1.66 and an edit")
        result = self.audit(self.first, bad)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("existing workflow/jobs changed", result.stderr)
        # The normalisation line is printed before the comparison, so a failure
        # still says what was normalised.
        self.assertIn("normalised", result.stdout)

    def test_a_job_edit_without_a_version_bump_fails(self):
        self.write(WORKFLOW.replace("name: Dependency advisories", "name: Dependency advisories (edited)"))
        edited = self.commit("edit a job")
        result = self.audit(self.first, edited)
        self.assertNotEqual(result.returncode, 0, result.stdout)

    def test_the_probe_jobs_may_be_added_or_absent(self):
        # The strip runs on both sides, so a push that adds the probe jobs and
        # one whose parent already carries them both compare clean.
        self.write(bare_workflow())
        bare = self.commit("probe jobs removed")
        self.write(WORKFLOW)
        with_probe = self.commit("probe jobs restored")
        for a, b in ((bare, with_probe), (with_probe, bare)):
            result = self.audit(a, b)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

if __name__ == "__main__":
    unittest.main()
