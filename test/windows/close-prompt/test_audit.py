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
  audit:
    name: Dependency advisories
    runs-on: ubuntu-latest
  format:
    name: Formatting is checked
    runs-on: ubuntu-latest
  # Isolated proof for this draft only. Never starts an installer.
  close-confirmation-native:
    name: Window close confirmation on Windows (draft probe)
    runs-on: windows-latest
  # The setup window is its own .NET program.
  setup-ui:
    name: The setup window compiles
    runs-on: windows-latest
  # On the release path: this one may not change.
  windows:
    name: Windows core and installer
    runs-on: windows-latest
  linux:
    name: Linux core
    runs-on: ubuntu-latest
  shell:
    name: Rust shell
    runs-on: windows-latest
  pipe:
    name: The shell's own picture path is exercised
    runs-on: windows-latest
    needs: shell
  harness:
    name: The interface is exercised, not just compiled
    runs-on: ubuntu-latest
  launch:
    name: The installed app starts and talks to its core
    runs-on: windows-latest
    needs: windows
  # Editable, but the release waits for it.
  setup-window:
    name: The setup window is photographed
    runs-on: windows-latest
  manifest:
    name: The release manifest names the commit and the hashes
    runs-on: ubuntu-latest
    needs: [windows, setup-ui, setup-window]
  publish:
    name: The release is published with both installers
    runs-on: ubuntu-latest
    needs: [windows, setup-ui, setup-window, manifest]
  # A version string lives here too, as it does in the real file.
  version-line: "0.1.65"
"""


UPGRADE_FIXTURE = """# a setup upgrade fixture, the way the repository has one
throw "Setup exited with $($p.ExitCode); see installer logs"
throw "Quiet setup left the previous Uno shell running (PID $($Previous.Id))"
throw "The previous shell did not handle and complete the installer quit request (exit $($Previous.ExitCode))"
throw "The legacy shell did not exercise WiX's force-close fallback (exit $($Previous.ExitCode))"
throw "Expected a single stable Uno bundle entry at $CandidateVersion after upgrade; last scan found $($entry.Count)"
throw 'Legacy Setup does not match the pinned release checksum'
throw 'The predecessor Setup does not match the pinned helper source and build manifest'
throw 'The exact helper-capable prior installation was not registered'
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
            ("test/windows/setup-upgrade.ps1", UPGRADE_FIXTURE),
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

    def write_fixture(self, text):
        (self.repo / "test/windows/setup-upgrade.ps1").write_text(text, encoding="utf-8")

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

    def test_a_bump_that_also_edits_a_release_path_job_still_fails(self):
        edited = WORKFLOW.replace("0.1.65", "0.1.66").replace(
            "name: Windows core and installer", "name: Windows core and installer (edited)"
        )
        self.write(edited)
        bad = self.commit("release: 0.1.66 and an edit")
        result = self.audit(self.first, bad)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("the release-path job windows", result.stderr)
        # The normalisation line is printed before the comparison, so a failure
        # still says what was normalised.
        self.assertIn("normalised", result.stdout)

    def test_a_release_path_job_edit_without_a_version_bump_fails(self):
        self.write(WORKFLOW.replace("name: Windows core and installer", "name: Windows core and installer (edited)"))
        edited = self.commit("edit a job")
        result = self.audit(self.first, edited)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("the release-path job windows", result.stderr)

    def test_a_job_off_the_release_path_may_change_and_is_named(self):
        # The guard is about the release path. A harness job that is not on it
        # may be fixed, and the log has to say which job changed and why that is
        # allowed - a silent pass would be the same as no guard at all.
        self.write(WORKFLOW.replace(
            "name: Formatting is checked", "name: Formatting is checked (fixed)"))
        edited = self.commit("fix an off-path job")
        result = self.audit(self.first, edited)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("Workflow job format changed", result.stdout)
        self.assertIn("not on the release path", result.stdout)
        self.assertIn("Release path frozen, job by job", result.stdout)

    def test_a_new_job_may_be_added(self):
        self.write(WORKFLOW + """  extra:
    name: Something new
    runs-on: ubuntu-latest
""")
        added = self.commit("add a job")
        result = self.audit(self.first, added)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("Workflow job extra is new", result.stdout)

    def test_a_release_prerequisite_may_change_and_is_named_as_one(self):
        # setup-window is not frozen: a harness fix has to be able to land. What
        # is frozen is that the release still waits for it.
        self.write(WORKFLOW.replace(
            "name: The setup window is photographed", "name: The setup window is photographed (fixed)"))
        edited = self.commit("fix the setup window harness")
        result = self.audit(self.first, edited)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("Workflow job setup-window changed", result.stdout)
        self.assertIn("it is a release prerequisite", result.stdout)

    def test_the_release_may_not_stop_waiting_for_a_prerequisite(self):
        # Dropping the edge also edits a frozen job, and either guard would stop
        # it. The edge is checked first so the log says what was actually given
        # up - "no longer waits for" - rather than only that a job changed. This
        # row fails if that assertion goes, because the frozen comparison's
        # message does not say it.
        self.write(WORKFLOW.replace(
            "    needs: [windows, setup-ui, setup-window]\n", "    needs: [windows, setup-ui]\n"))
        dropped = self.commit("stop waiting for the setup window")
        result = self.audit(self.first, dropped)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("no longer waits for setup-window", result.stderr)

    def test_the_upgrade_fixture_may_be_rearranged(self):
        # The fixture is where a harness fix lands, so its shape is not frozen.
        # What is held is that it still asserts the properties it asserted.
        self.write_fixture("\n".join(reversed(UPGRADE_FIXTURE.split("\n"))) + "\n# a new line\n")
        rearranged = self.commit("rearrange the upgrade fixture")
        result = self.audit(self.first, rearranged)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("Upgrade fixture properties that must survive a harness fix", result.stdout)

    def test_the_upgrade_fixture_may_not_drop_an_assertion(self):
        # Nothing else compares this file to a baseline: the close probe never
        # runs it. Deleting an assertion has to be caught here or nowhere.
        dropped = [line for line in UPGRADE_FIXTURE.split("\n")
                   if "did not handle and complete the installer quit request" not in line]
        self.write_fixture("\n".join(dropped))
        edited = self.commit("drop the quit-request assertion")
        result = self.audit(self.first, edited)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("no longer asserts that the previous shell completed the installer's quit request",
                      result.stderr)

    def test_the_dependency_gate_may_not_be_edited(self):
        # The release now waits on the advisory gate, so a job that decides
        # whether a known advisory ships is on the same footing as the ones that
        # build and publish.
        self.write(WORKFLOW.replace(
            "name: Dependency advisories", "name: Dependency advisories (allowed to pass)"))
        edited = self.commit("soften the advisory gate")
        result = self.audit(self.first, edited)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("release-path job audit", result.stderr)
        self.assertIn("known advisories", result.stderr)

    def test_the_jobs_that_produce_the_proof_are_frozen_too(self):
        # The installers are only as trustworthy as the tests that ran before
        # them, so a change to the core's own test job is a change to what the
        # release claims.
        for job, name in (
            ("linux", "Linux core"),
            ("shell", "Rust shell"),
            ("pipe", "The shell's own picture path is exercised"),
            ("harness", "The interface is exercised, not just compiled"),
            ("launch", "The installed app starts and talks to its core"),
        ):
            with self.subTest(job=job):
                self.write(WORKFLOW.replace(
                    "name: " + name + "\n", "name: " + name + " (edited)\n", 1))
                edited = self.commit("edit the " + job + " job")
                result = self.audit(self.first, edited)
                self.assertNotEqual(result.returncode, 0, result.stdout)
                self.assertIn("release-path job " + job, result.stderr)

    def test_a_release_path_job_may_not_be_removed(self):
        self.write(WORKFLOW.replace("""  windows:
    name: Windows core and installer
    runs-on: windows-latest
""", ""))
        removed = self.commit("drop the installer build")
        result = self.audit(self.first, removed)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("missing from one side", result.stderr)

    def test_a_blank_line_between_jobs_is_not_a_change(self):
        # A block inserted directly under a non-blank line changed the old
        # comparison without changing a job. The gap between two jobs is part of
        # neither, so it cannot decide the verdict.
        # The blank line goes directly above a job key with nothing between it
        # and the previous job's last line, which is the only place the strip
        # has anything to strip.
        self.write(WORKFLOW.replace("""  linux:
""", """
  linux:
"""))
        spaced = self.commit("blank line between jobs")
        result = self.audit(self.first, spaced)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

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
