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
    steps:
      - name: Test the core under the race detector
        run: go test -race ./...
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
    if: startsWith(github.ref, 'refs/tags/v')
    steps:
      - name: Publish, unless this tag already has a release
        run: |
          set -euo pipefail
          tag="${GITHUB_REF_NAME}"
          if gh release view "$tag" >/dev/null 2>&1; then
            echo "a release for $tag already exists; leaving it alone"
            exit 1
          fi
          args=(--title "Uno ${tag#v}" --verify-tag)
          notes="releases/$tag.md"
          if [ ! -f "$notes" ]; then
            echo "no notes file at $notes" >&2
            exit 1
          fi
          args+=(--notes-file "$notes")
          gh release create "$tag" "${args[@]}" \
            dist/Uno-Setup-*.exe dist/uno-*-x64.msi dist/release-manifest.txt
  # A frozen job that carries both kinds of version-shaped literal: one the
  # release bump owns, and ones it does not.
  installer-upgrade-predecessor:
    name: Builds the release the upgrade fixtures start from
    runs-on: windows-latest
    env:
      UNO_UPGRADE_FIXTURE_VERSION: 0.1.58
      UNO_UPGRADE_ARTIFACT: dist/Uno-Setup-0.1.65.exe
    steps:
      - name: Check the pinned product version
        run: |
          if ($package.Version -ne '0.1.59') { throw 'Unexpected pinned WiX ProductVersion' }
          Get-Item dist/uno-0.1.65-x64.msi
"""


# The audit's property list is about the real fixture, so the tests copy it
# rather than a stand-in: a stand-in proves the audit works on a file that does
# not exist.
REAL_FIXTURE = Path(__file__).resolve().parents[1] / "setup-upgrade.ps1"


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
            ("test/windows/setup-upgrade.ps1", REAL_FIXTURE.read_text(encoding="utf-8")),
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

    def test_normal_calls_marker_transition_is_not_a_general_windows_exemption(self):
        # The proposed activation can exchange only the exact previous marker
        # block. An unrelated edit must remain red even with the fresh marker.
        old = """      # A release must be built with no build tags at all: -tags calls_on is the
      # only thing that turns outgoing calls on, and a release that carries it is
      # a release that can dial. The check runs here, in the job that makes the
      # installer, so a tagged build fails instead of shipping.
      # freeze-repair: release-build-carries-no-tags
      - name: The release build carries no build tags
        run: python scripts/check-release-build-tags.py
      - name: Build the core
        run: go build -trimpath -ldflags "-s -w -X uno/internal/server.Commit=${{ github.sha }}" -o dist/uno.exe ./cmd/uno
      # The guarantee, rather than the tripwire above: this reads the bytes that
      # would ship and fails unless they carry the hold stamp and do not carry
      # the calls one. A build that somehow carried the tag cannot pass, and a
      # check looking for the wrong string fails instead of passing quietly.
      # freeze-repair: release-build-carries-no-tags
      - name: The shipping binary is the held build
        run: python scripts/check-binary-marker.py --file dist/uno.exe --present uno-calls-build=hold --absent uno-calls-build=calls_on
"""
        new = """      # A release must still be built with no build tags: neither the explicit
      # emergency hold nor the manually tagged verification build is a shipping
      # binary. Keep the original no-tags tripwire independent of its marker.
      # freeze-repair: release-build-carries-no-tags
      - name: The release build carries no build tags
        run: python scripts/check-release-build-tags.py
      - name: Build the core
        run: go build -trimpath -ldflags "-s -w -X uno/internal/server.Commit=${{ github.sha }}" -o dist/uno.exe ./cmd/uno
      # Explicit activation transition after the real-path STUN and native
      # camera safeguards passed. Do not remove the binary check: shipping
      # must carry the normal stamp and neither exceptional build stamp.
      # freeze-repair: release-build-carries-no-tags
      # freeze-repair: reviewed-normal-calls-activation
      - name: The shipping binary is the normal calling build
        run: python scripts/check-binary-marker.py --file dist/uno.exe --present uno-calls-build=normal-enabled --absent uno-calls-build=calls_on
      - name: The shipping binary is not the emergency held build
        run: python scripts/check-binary-marker.py --file dist/uno.exe --present uno-calls-build=normal-enabled --absent uno-calls-build=hold
"""
        anchor = "  linux:\n"
        baseline = WORKFLOW.replace(anchor, "    steps:\n" + old + anchor)
        self.write(baseline)
        held = self.commit("held Windows marker fixture")
        changed = baseline.replace(old, new)
        self.write(changed)
        activated = self.commit("only normal-call marker transition")
        result = self.audit(held, activated)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("only the reviewed normal call marker transition", result.stdout)
        self.write(changed.replace("name: Windows core and installer", "name: Windows core and installer unsafe edit"))
        broad = self.commit("unrelated Windows edit hidden inside activation")
        result = self.audit(held, broad)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("changed more than the reviewed normal call marker transition", result.stderr)
        self.write(changed.replace("--present uno-calls-build=normal-enabled --absent uno-calls-build=hold", "--present uno-calls-build=normal-enabled --absent uno-calls-build=calls_on"))
        weakened = self.commit("drop independent held marker check")
        result = self.audit(activated, weakened)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("the release-path job windows", result.stderr)

        # Restoring the exact shipping hold is also a narrow transition:
        # a change elsewhere or a weakened held check must remain red.
        self.write(baseline)
        restored = self.commit("restore only the held marker")
        result = self.audit(activated, restored)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("only the exact call hold restoration", result.stdout)
        self.write(baseline.replace("name: Windows core and installer", "name: Windows core and installer unsafe edit"))
        unrelated = self.commit("unrelated Windows edit hidden in hold restoration")
        result = self.audit(activated, unrelated)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("changed more than the reviewed call hold restoration", result.stderr)
        self.write(baseline.replace("--present uno-calls-build=hold --absent uno-calls-build=calls_on", "--present uno-calls-build=hold --absent uno-calls-build=normal-enabled"))
        weakened_hold = self.commit("weaken held marker assertion")
        result = self.audit(activated, weakened_hold)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("changed more than the reviewed call hold restoration", result.stderr)

    def test_a_version_only_bump_passes_and_says_what_it_normalised(self):
        # A release bump moves the artifact filenames and nothing else.
        self.write(WORKFLOW.replace("0.1.65", "0.1.66"))
        bumped = self.commit("release: 0.1.66")
        result = self.audit(self.first, bumped)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("normalised", result.stdout)
        # The counts, not just the word: a pattern that stops matching must be
        # visible as zero rather than as a quiet pass.
        self.assertIn("normalised 2 version literals on the baseline", result.stdout)
        self.assertIn("and 2 on the candidate", result.stdout)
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

    def test_the_exemption_is_one_named_entry_and_cannot_grow(self):
        # An exemption from the freeze is a hole in it. One hole, named, is a
        # reviewed exception; a dict that grows quietly is a door. This fails the
        # moment a second entry is added, so adding one is a deliberate act with
        # a red test in front of it.
        import ast
        source = (Path(__file__).resolve().parent / "audit.py").read_text(encoding="utf-8")
        found = []
        for node in ast.walk(ast.parse(source)):
            if not isinstance(node, ast.Assign):
                continue
            if not any(isinstance(t, ast.Name) and t.id == "VERBOSE_TEST_FLAG" for t in node.targets):
                continue
            if isinstance(node.value, ast.Dict):
                found.extend(k.value for k in node.value.keys if isinstance(k, ast.Constant))
        self.assertEqual(found, ["linux"], "the freeze exemption must stay one named entry, not a set that grows")

    def test_the_test_command_may_name_the_tests_it_runs(self):
        # The one reviewed change to a frozen job: -v on the Linux test command,
        # so the log names the tests instead of one "ok" line per package. The
        # audit says what it allowed, rather than passing silently.
        self.write(WORKFLOW.replace("go test -race ./...", "go test -race -v ./..."))
        named = self.commit("ci: name the tests the Linux job runs")
        result = self.audit(self.first, named)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("changes it only by naming the tests it runs", result.stdout)

    def test_the_named_tests_may_not_be_dropped_again(self):
        # The direction that matters: once the flag is in the baseline, a tree
        # that takes it out puts the blind spot back, and it is red.
        self.write(WORKFLOW.replace("go test -race ./...", "go test -race -v ./..."))
        named = self.commit("ci: name the tests the Linux job runs")
        self.write(WORKFLOW)
        dropped = self.commit("ci: stop naming the tests")
        result = self.audit(named, dropped)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("-v", result.stdout + result.stderr)

    def test_naming_the_tests_may_not_weaken_the_race_detector(self):
        self.write(WORKFLOW.replace("go test -race ./...", "go test -v ./..."))
        weakened = self.commit("ci: name the tests and drop the race detector")
        result = self.audit(self.first, weakened)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("changed", result.stdout + result.stderr)

    def test_naming_the_tests_may_not_narrow_the_packages(self):
        self.write(WORKFLOW.replace("go test -race ./...", "go test -race -v ./internal/store"))
        narrowed = self.commit("ci: name the tests in one package")
        result = self.audit(self.first, narrowed)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("changed", result.stdout + result.stderr)

    def test_a_release_path_job_edit_without_a_version_bump_fails(self):
        self.write(WORKFLOW.replace("name: Windows core and installer", "name: Windows core and installer (edited)"))
        edited = self.commit("edit a job")
        result = self.audit(self.first, edited)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("the release-path job windows", result.stderr)

    def test_the_manifest_may_wait_for_the_probe_only_with_its_marker(self):
        # The microphone probe is a gate only if the release waits for it. That is
        # a change to a frozen job, so it is allowed by its marker - and the
        # exemption has to be load-bearing: delete the marker, keep the needs
        # change, and the audit must refuse. A marker that is not required is a
        # comment, not a key.
        with_marker = WORKFLOW.replace(
            "  manifest:\n    name: The release manifest names the commit and the hashes",
            "  manifest:\n    # freeze-repair: manifest-needs-mic-probe\n"
            "    name: The release manifest names the commit and the hashes")
        self.assertNotEqual(with_marker, WORKFLOW, "the fixture's manifest job moved; fix this case")
        marked = with_marker.replace(
            "    needs: [windows, setup-ui, setup-window]",
            "    needs: [windows, setup-ui, setup-window, mic-probe]")
        # Both replacements are asserted, because either one silently not
        # applying would leave this case green while testing nothing: without
        # the marker there is no exemption to prove load-bearing, and without
        # the needs change there is no change to exempt.
        self.assertNotEqual(marked, with_marker, "the fixture's manifest needs line moved; fix this case")
        self.write(marked)
        allowed = self.commit("wait for the probe, with the marker")
        result = self.audit(self.first, allowed)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("manifest-needs-mic-probe", result.stdout)

        # Same change, marker deleted.
        without_marker = marked.replace("    # freeze-repair: manifest-needs-mic-probe\n", "")
        self.assertNotEqual(without_marker, marked, "the marker line moved; fix this case")
        self.write(without_marker)
        unmarked = self.commit("drop the marker")
        refused = self.audit(allowed, unmarked)
        self.assertNotEqual(refused.returncode, 0, refused.stdout)
        self.assertIn("the release-path job manifest", refused.stderr)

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

    def test_a_comment_above_a_job_belongs_to_that_job_not_the_one_before(self):
        # A comment sits above the job it describes, so it lands at the end of the
        # block before it. The job above `format` here is `audit`, which is on the
        # release path and frozen: before this case existed, rewording the comment
        # failed the audit as if the frozen job had been edited.
        self.write(WORKFLOW.replace(
            "  format:\n",
            "  # Formatting runs on every push, before anything is built.\n  format:\n"))
        edited = self.commit("document the format job")
        result = self.audit(self.first, edited)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        # Nothing about a job changed: the comment belongs to format's block, and
        # with the split fixed it is the same on both sides.
        self.assertNotIn("Workflow job audit changed", result.stdout)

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
        self.write_fixture("\n".join(reversed(REAL_FIXTURE.read_text(encoding="utf-8").split("\n")))
                           + "\n# a new line\n")
        rearranged = self.commit("rearrange the upgrade fixture")
        result = self.audit(self.first, rearranged)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("Upgrade fixture properties that must survive a harness fix", result.stdout)

    def test_the_upgrade_fixture_may_not_drop_an_assertion(self):
        # Nothing else compares this file to a baseline: the close probe never
        # runs it. Deleting an assertion has to be caught here or nowhere.
        dropped = [line for line in REAL_FIXTURE.read_text(encoding="utf-8").split("\n")
                   if "did not handle and complete the installer quit request" not in line]
        self.write_fixture("\n".join(dropped))
        edited = self.commit("drop the quit-request assertion")
        result = self.audit(self.first, edited)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("no longer asserts that the graceful shell handled and completed the installer's quit request",
                      result.stderr)

    def test_an_emptied_assertion_body_is_not_an_assertion(self):
        # The mutation that matters: the function keeps its name and loses its
        # body. A guard that greps for the name would pass this.
        text = REAL_FIXTURE.read_text(encoding="utf-8")
        start = text.index("function Assert-UpgradeShutdown(")
        end = text.index("function Wait-UnoBundleEntry(")
        emptied = text[:start] + "function Assert-UpgradeShutdown($Previous, [object[]]$Remaining, [string]$Trace, [string]$Mode) {\n}\n" + text[end:]
        self.write_fixture(emptied)
        edited = self.commit("empty the shutdown assertion")
        result = self.audit(self.first, edited)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("no longer asserts that", result.stderr)
        self.assertIn("no Uno process is left behind", result.stderr)

    def test_the_session_verification_cannot_be_dropped(self):
        # Deleting the line that verifies the session, database, settings and
        # downloads survived is the change this guard exists for.
        text = REAL_FIXTURE.read_text(encoding="utf-8")
        self.write_fixture("\n".join(line for line in text.split("\n")
                                     if "python $fixture verify $state" not in line))
        edited = self.commit("drop the session verification")
        result = self.audit(self.first, edited)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("the session, database, settings and downloads survived", result.stderr)

    def test_a_version_shaped_literal_that_decides_behaviour_is_not_a_bump(self):
        # UNO_UPGRADE_FIXTURE_VERSION decides which predecessor the fixture
        # installs. Normalising it as release noise let a frozen job be changed
        # by editing a number.
        self.write(WORKFLOW.replace("UNO_UPGRADE_FIXTURE_VERSION: 0.1.58",
                                    "UNO_UPGRADE_FIXTURE_VERSION: 0.1.57"))
        edited = self.commit("retype the predecessor version")
        result = self.audit(self.first, edited)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("release-path job installer-upgrade-predecessor", result.stderr)

    def test_a_pinned_version_assertion_is_not_a_bump(self):
        self.write(WORKFLOW.replace("-ne '0.1.59'", "-ne '0.1.58'"))
        edited = self.commit("retype the pinned product version")
        result = self.audit(self.first, edited)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("release-path job installer-upgrade-predecessor", result.stderr)

    def test_the_pipe_job_may_not_change_without_its_marker(self):
        # The pipe job photographs the packaged window, so it is on the release
        # path. A change to it with no marker is the edit the freeze exists to
        # stop, and it has to say which job.
        self.write(WORKFLOW.replace(
            "    name: The shell's own picture path is exercised",
            "    name: The shell's own picture path is exercised (edited)"))
        edited = self.commit("ci: edit the pipe job")
        result = self.audit(self.first, edited)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("the release-path job pipe", result.stderr)

    def test_the_tree_that_installs_the_arabic_capture_may_change_the_pipe_job_once(self):
        # The second repair on one frozen job: the Arabic picture is taken by the
        # same job, so the exemption is per marker and the tree that installs it
        # is allowed through - named in the log, not passed silently.
        marked = WORKFLOW.replace(
            "  pipe:\n    name: The shell's own picture path is exercised",
            "  pipe:\n    # freeze-repair: pipe-arabic-capture\n"
            "    name: The shell's own picture path is exercised")
        self.write(marked)
        installed = self.commit("ci: photograph the packaged window in Arabic")
        result = self.audit(self.first, installed)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("pipe-arabic-capture", result.stdout)
        # One repair, one tree: once the baseline carries the marker, the next
        # edit to the same job is red again rather than exempt forever.
        self.write(marked.replace(
            "    needs: shell\n", "    timeout-minutes: 25\n    needs: shell\n"))
        later = self.commit("ci: edit the pipe job after the repair landed")
        result = self.audit(installed, later)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("the release-path job pipe", result.stderr)

    def test_a_job_may_carry_more_than_one_repair_and_each_is_its_own_hole(self):
        # The first repair is already in the baseline. A tree that carries both
        # markers is allowed by the second one, and the log still names the entry
        # it matched - a dict that quietly replaced the first repair would lose
        # the record of it, so the entry names both.
        first = WORKFLOW.replace(
            "  pipe:\n    name: The shell's own picture path is exercised",
            "  pipe:\n    # freeze-repair: pipe-screenshots\n"
            "    name: The shell's own picture path is exercised")
        self.write(first)
        first_repair = self.commit("ci: photograph the packaged window")
        second_text = first.replace(
            "    # freeze-repair: pipe-screenshots\n",
            "    # freeze-repair: pipe-screenshots\n"
            "    # freeze-repair: pipe-arabic-capture\n").replace(
            "    needs: shell\n", "    timeout-minutes: 25\n    needs: shell\n")
        self.write(second_text)
        second = self.commit("ci: photograph it in Arabic too")
        result = self.audit(first_repair, second)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("pipe-arabic-capture", result.stdout)
        # The first marker is in the baseline, so it is not what allowed this.
        self.assertNotIn("pipe-screenshots", result.stdout.split("Workflow comparison")[-1])
        # And a third repair, which is the shape the tree that photographs the
        # divider arrived in: two markers already landed, one more to name.
        self.write(second_text.replace(
            "    # freeze-repair: pipe-arabic-capture\n",
            "    # freeze-repair: pipe-arabic-capture\n"
            "    # freeze-repair: pipe-arabic-divider\n").replace(
            "    timeout-minutes: 25\n", "    timeout-minutes: 30\n"))
        third = self.commit("ci: photograph the divider too")
        result = self.audit(second, third)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("pipe-arabic-divider", result.stdout)
        # The two earlier markers are in the baseline now, so neither is what
        # allowed this one.
        tail = result.stdout.split("Workflow comparison")[-1]
        self.assertNotIn("pipe-screenshots", tail)
        self.assertNotIn("pipe-arabic-capture", tail)

    def test_a_frozen_job_is_never_reported_as_an_allowed_change(self):
        # A release bump touches a frozen job's artifact filenames. That has to
        # pass, and the line it prints must not call a frozen job off-path.
        self.write(WORKFLOW.replace("0.1.65", "0.1.66"))
        bumped = self.commit("release: 0.1.66")
        result = self.audit(self.first, bumped)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("differs only in the release artifact filenames", result.stdout)
        self.assertNotIn("installer-upgrade-predecessor changed", result.stdout)
        self.assertNotIn("not on the release path", result.stdout.replace(
            "not on the release path, so the change is allowed", "", 0) if False else result.stdout.split(
            "differs only in the release artifact filenames")[0])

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

    def test_the_publish_job_is_frozen_again(self):
        # It was unfrozen to repair it - the repair could not be made through a
        # byte freeze - and it is frozen again now that the repair is in. The
        # property list stays, as a second line behind the freeze.
        self.write(WORKFLOW.replace("runs-on: ubuntu-latest\n    needs: [windows, setup-ui, setup-window, manifest]",
                                    "runs-on: ubuntu-latest\n    timeout-minutes: 10\n    needs: [windows, setup-ui, setup-window, manifest]", 1))
        edited = self.commit("an edit inside the publish job")
        result = self.audit(self.first, edited)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("the release-path job publish (publishes the release with both installers and the "
                      "manifest) changed; it stays byte-identical", result.stderr)
        self.assertIn("Publish job properties that must survive an edit", result.stdout)

    def test_the_tree_that_installs_the_publish_repair_may_change_it_once(self):
        # The one exemption, and it is named by the text of the repair rather
        # than by a commit: a baseline whose copy of the job already refuses to
        # publish without the notes is compared byte for byte, so the exemption
        # cannot be used a second time.
        repaired = ('          if [ ! -f "$notes" ]; then\n'
                    '            echo "no notes file at $notes" >&2\n'
                    '            exit 1\n'
                    '          fi\n')
        fallback = ('          if [ -f "$notes" ]; then\n'
                    '            args+=(--notes-file "$notes")\n'
                    '          else\n'
                    '            echo "no notes file at $notes; using the generated notes"\n'
                    '            args+=(--generate-notes)\n'
                    '          fi\n')
        self.assertIn(repaired, WORKFLOW)
        self.write(WORKFLOW.replace(repaired, fallback, 1))
        before = self.commit("before the repair")
        self.write(WORKFLOW)
        installing = self.commit("install the repair")
        result = self.audit(before, installing)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("is frozen, and this tree changes it because the baseline's copy does not yet "
                      "carry its repair", result.stdout)
        # And from that tree on, it is frozen: one more edit fails.
        self.write(WORKFLOW.replace("runs-on: ubuntu-latest\n    needs: [windows, setup-ui, setup-window, manifest]",
                                    "runs-on: ubuntu-latest\n    timeout-minutes: 10\n    needs: [windows, setup-ui, setup-window, manifest]", 1))
        after = self.commit("a later edit to the repaired job")
        result = self.audit(installing, after)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("the release-path job publish (publishes the release with both installers and the "
                      "manifest) changed; it stays byte-identical", result.stderr)

    def test_the_publish_job_may_not_report_success_without_publishing(self):
        # The third hole in this guard: every property present, the condition
        # right, and the job still green over a release that was never published.
        cases = {
            "job level continue-on-error": (
                "    if: startsWith(github.ref, 'refs/tags/v')\n",
                "    if: startsWith(github.ref, 'refs/tags/v')\n    continue-on-error: true\n",
                "sets continue-on-error"),
            "step level continue-on-error": (
                "        run: |\n          set -euo pipefail",
                "        continue-on-error: true\n        run: |\n          set -euo pipefail",
                "sets continue-on-error"),
            "a swallowed failure with || true": (
                "dist/Uno-Setup-*.exe dist/uno-*-x64.msi dist/release-manifest.txt",
                "dist/Uno-Setup-*.exe dist/uno-*-x64.msi dist/release-manifest.txt || true",
                "swallows a failure with `|| true`"),
            "a swallowed failure with ; true": (
                "          args+=(--notes-file \"$notes\")\n",
                "          args+=(--notes-file \"$notes\"); true\n",
                "swallows a failure with `; true`"),
        }
        for name, (old, new, expected) in cases.items():
            with self.subTest(case=name):
                self.assertIn(old, WORKFLOW, name)
                self.write(WORKFLOW.replace(old, new, 1))
                edited = self.commit(name)
                result = self.audit(self.first, edited)
                self.assertNotEqual(result.returncode, 0, result.stdout)
                # The named failure, not the freeze: a freeze would say only that
                # the bytes moved, and the whole point of this check is to say
                # what was lost. If it is deleted, this assertion fails.
                self.assertIn("the release-path job publish " + expected, result.stderr)
                self.write(WORKFLOW)
                self.commit("restore the workflow")

    def test_the_publish_job_may_not_stop_requiring_the_reviewed_notes(self):
        # The defect this guard exists for: a tag with no notes file used to
        # publish generated notes and go green over it.
        self.write(WORKFLOW.replace('args+=(--notes-file "$notes")', 'args+=(--generate-notes)', 1))
        edited = self.commit("fall back to generated notes")
        result = self.audit(self.first, edited)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("no longer ensures that the release is created from the reviewed notes file",
                      result.stderr)

    def test_the_publish_job_may_not_stop_attaching_the_installers(self):
        self.write(WORKFLOW.replace("dist/Uno-Setup-*.exe dist/uno-*-x64.msi dist/release-manifest.txt",
                                    "dist/Uno-Setup-*.exe", 1))
        edited = self.commit("attach only the setup exe")
        result = self.audit(self.first, edited)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("both installers and the manifest are attached", result.stderr)

    def test_the_publish_job_may_not_be_switched_off(self):
        # Every property can be present in a job that never runs. `if: false` is
        # the obvious spelling; the check names the one condition allowed, so the
        # next spelling - `${{ false }}`, or a condition that evaluates false -
        # fails the same way.
        self.write(WORKFLOW.replace("    if: startsWith(github.ref, 'refs/tags/v')",
                                    "    if: false", 1))
        edited = self.commit("switch the publish job off")
        result = self.audit(self.first, edited)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("the job runs on every version tag", result.stderr)

    def test_the_publish_job_may_not_draft_or_overwrite_the_release(self):
        for flag, reason in (("--draft", "a release is published, not drafted"),
                             ("--prerelease", "a release is published, not marked a prerelease"),
                             ("--clobber", "an existing release is never overwritten")):
            with self.subTest(flag=flag):
                self.write(WORKFLOW.replace('args=(--title "Uno ${tag#v}" --verify-tag)',
                                            'args=(--title "Uno ${tag#v}" --verify-tag ' + flag + ')', 1))
                edited = self.commit("add " + flag)
                result = self.audit(self.first, edited)
                self.assertNotEqual(result.returncode, 0, result.stdout)
                self.assertIn(reason, result.stderr)
                # back to the clean fixture for the next flag
                self.write(WORKFLOW)
                self.commit("restore the workflow")

    def test_the_audit_base_may_not_fall_back_to_the_previous_commit(self):
        # The comparison is against the branch the change lands on. A fallback to
        # head^ audits a different question, and a frozen job could then move with
        # the guard reporting on the commit before it.
        self.write(WORKFLOW.replace(
            "  # A frozen job that carries both kinds of version-shaped literal",
            "  probe-fallback:\n"
            "    if: github.event_name == 'pull_request'\n"
            "    runs-on: ubuntu-latest\n"
            "    steps:\n"
            "      - run: $auditBase = (git rev-parse \"$head^\").Trim()\n"
            "  # A frozen job that carries both kinds of version-shaped literal", 1))
        edited = self.commit("fall back to the previous commit")
        result = self.audit(self.first, edited)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("the audit base never falls back to the previous commit", result.stderr)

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
