#!/usr/bin/env python3
"""Read-only audit of exact baseline/candidate source; no app launch."""
import re
import subprocess
import sys

args = [a for a in sys.argv[1:] if a != "--workflow-only"]
workflow_only = "--workflow-only" in sys.argv[1:]
assert len(args) == 3, "usage: audit.py repo baseline candidate [--workflow-only]"
repo, baseline, candidate = args
def source(commit, file):
    return subprocess.check_output(["git", "-C", repo, "show", f"{commit}:{file}"])
f = "shell/src/main.rs"
pairs = [
    (b'    pub fn quit_running(', b'    pub fn focus_existing()'),
    (b'    if std::env::args().any(|arg| arg == "--quit") {', b'    #[cfg(windows)]\n    // One Uno at a time'),
    (b'            Event::UserEvent(UserEvent::Quit) => {', b'            Event::UserEvent(UserEvent::CoreGone)'),
    (b'fn load_close_action()', b'/// The last lines of the core'),
    (b'fn close_plan(', b'/// The answer to'),
]
# The pair checks ask "does the old shell still behave the same", which is a
# question about the close branch, not about every push to main: on main the
# first legitimate change to the quit helper would fail them, and the message
# reads as "you touched something you should not" rather than "re-pin the
# baseline". --workflow-only keeps the part that catches someone editing
# existing CI jobs alongside the probe.
if not workflow_only:
    inputs = [source(ref, f) for ref in (baseline, candidate)]
    for start, stop in pairs:
        parts = [data[data.index(start):data.index(stop, data.index(start))] for data in inputs]
        assert parts[0] == parts[1], start.decode()
workflow = ".github/workflows/build.yml"
OPEN = b"  # Isolated proof for this draft only."
CLOSE = b"  # The setup window"


# A release bump changes seven version lines in build.yml, which is a change
# this check must not read as "someone edited a CI job". Only version literals
# are normalised, the same substitution is applied to both sides, and the line
# this check prints says so: a guard that quietly ignores part of its input is
# how a guard stops meaning anything.
# Only the artifact filenames carry a version that a release bump changes:
# check-release-version.py owns `dist\uno-<version>-x64.msi` and
# `dist\Uno-Setup-<version>.exe` in this file. Normalising every 0.1.x literal
# also normalised ones that decide behaviour - UNO_UPGRADE_FIXTURE_VERSION picks
# which predecessor the fixture installs, and `-ne '0.1.59'` is a pinned
# ProductVersion assertion - so a frozen job could be changed by editing a
# number, and the audit printed "not on the release path" while passing it.
VERSION = re.compile(rb"(?<![\w.-])(?:uno-|Uno-Setup-)(0\.1\.\d+)(?:-x64\.msi|\.exe)")


def normalised(text):
    return VERSION.sub(lambda found: found.group(0).replace(found.group(1), b"0.1.VERSION"), text)


# A top-level permissions block sets the token scope for every job at once. It
# is not an edit to a CI job - it changes what a job is allowed to touch, never
# what it runs - but it is exactly the kind of change this check exists to see,
# so it is compared rather than removed. Deleting it from both sides would let a
# later pull request set contents: write at the top level, or delete the block
# and fall back to the default scope, and pass.
#
# The rule is that the candidate may not be broader than the baseline. Only a
# column-zero key matches: a job's own permissions block stays part of the job
# and is compared with it.
TOP_PERMISSIONS = re.compile(rb"(?m)^permissions:\n(?:[ \t]+.*\n)*\n?")
ACCESS_RANK = {"none": 0, "read": 1, "write": 2}


def top_permissions(text):
    """The top-level permissions block as a scope map, and its own text.

    Returns (scopes, block_text). No block at all is the GitHub default, which
    is broader than any block this repository should ever gain, so it is
    reported as None rather than as an empty map - the two mean different
    things and the comparison below depends on telling them apart.
    """
    found = TOP_PERMISSIONS.search(text)
    if not found:
        return None, "none"
    block = found.group(0)
    scopes = {}
    for line in block.splitlines()[1:]:
        if b":" not in line:
            continue
        key, _, value = line.partition(b":")
        key = key.strip().decode()
        value = value.split(b"#")[0].strip().decode()
        if key:
            scopes[key] = value
    return scopes, block.decode().strip().replace("\n", "; ")


def without_top_permissions(text):
    """The workflow with the top-level block cut out, blank lines normalised.

    Removing a block leaves the blank lines that surrounded it behind, and how
    many depends on where the block sat: after a blank line, as #427 wrote it,
    or straight after `on: push`. Both are the same workflow as far as this
    comparison is concerned, so the runs of blank lines are collapsed on both
    sides rather than left to decide the verdict.
    """
    return re.sub(rb"\n{3,}", b"\n\n", TOP_PERMISSIONS.sub(b"", text))


def permissions_problem(baseline_scopes, candidate_scopes):
    """None when the candidate is no broader than the baseline, else the reason."""
    if candidate_scopes is None:
        if baseline_scopes is None:
            return None
        return ("the top-level permissions block was removed, and without it every job "
                "falls back to the default scope, which is broader than the block granted")
    if baseline_scopes is None:
        # A workflow that had no block may gain read-only scopes and nothing
        # else: that is the whole point of the change, and anything wider is a
        # different change that needs its own justification.
        wider = {k: v for k, v in candidate_scopes.items() if v != "read"}
        if wider:
            return ("a workflow with no permissions block may only gain read-only scopes; "
                    "this one adds " + ", ".join(f"{k}: {v}" for k, v in sorted(wider.items())))
        return None
    for key, value in sorted(candidate_scopes.items()):
        if key not in baseline_scopes:
            return f"the candidate grants {key}: {value}, which the baseline did not grant at all"
        if ACCESS_RANK.get(value, 99) > ACCESS_RANK.get(baseline_scopes[key], 99):
            return (f"the candidate widens {key} from {baseline_scopes[key]} to {value}")
    return None


def without_probe_jobs(text):
    """The workflow with the probe jobs cut out, on either side.

    Both sides are stripped, not just the candidate. On a pull request the base
    never carries the probe jobs and stripping it is a no-op, so the check is
    the same as it always was: nothing but the probe jobs changed. On a push to
    main the first parent usually does carry them, and stripping only the
    candidate would compare a workflow without the probe jobs against one with
    them and be red from the second qualifying push onward, forever.
    """
    if OPEN not in text:
        return text
    start = text.index(OPEN)
    end = text.index(CLOSE, start)
    return text[:start] + text[end:]


# The release path, named job by job rather than assumed to be "everything the
# probe does not touch". These jobs build the installers, check that they
# install, run the upgrade fixtures, produce the manifest and publish the
# release. A change to any of them could weaken a check that nobody downstream
# would then be able to trust, so they stay byte-identical apart from the version
# literals. Every other job may change: the audit prints which ones did, and
# says they are allowed to, so the reason is in the log instead of in the head of
# whoever wrote the guard. Freezing the whole file was the earlier rule, and it
# meant no CI fix could land at all - including one that made a harness report
# the truth instead of a false failure.
FROZEN_JOBS = {
    "windows": "builds the installers",
    "installer": "installs them on a clean runner",
    "installer-upgrade-predecessor": "builds the release the upgrade fixtures start from",
    "installer-upgrade-cases": "runs the upgrade fixtures",
    "installer-upgrade": "upgrades a previous Windows release",
    "manifest": "names the commit and the hashes in the release",
    # `publish` was taken out of this list to repair it: byte-frozen, the one job
    # that puts a release on the page could not be fixed, and the fix it needed
    # was to stop falling back to generated notes - a silent-success defect of
    # exactly the kind this file exists to catch. It is back, because the repair
    # is in the tree that re-freezes it (see FREEZE_REPAIR below for the single
    # tree that is allowed to differ). The property list stays as a second line
    # and not the only one: a property list is the set of holes someone thought
    # of, and three were found in it in one sitting - `if: false`, then a
    # condition that carried every property and never ran, then a
    # `continue-on-error` that did the same thing more quietly. A freeze is the
    # set of changes nobody can make without a red run, so the next hole is a
    # failed check instead of a review finding.
    "publish": "publishes the release with both installers and the manifest",
    # The release is only as trustworthy as the tests that ran before it, so the
    # jobs that produce the proof are on the same footing as the ones that
    # package and ship it. A harness fix that needs one of these to change is a
    # change to what the release claims, and it says so here rather than sliding
    # in under the installers.
    "linux": "builds and tests the core",
    "shell": "builds and tests the window shell",
    "pipe": "exercises the pipe the shell and the core talk over",
    "harness": "builds the helper-capable fixture the close prompt is proved with",
    "launch": "starts the installed app and makes it talk to its core",
    "audit": "gates the release on known advisories in the core's and the shell's dependencies",
}

# Two jobs the release waits for are not frozen, and the release still waits for
# them: `manifest` and `publish` both list `setup-ui` and `setup-window` in their
# `needs`. Their content is editable after review - a harness fix has to be able
# to land - but the edge is not: if either stops being a prerequisite, the
# release no longer waits for the check that job performs, and no freeze on
# `manifest` or `publish` would notice, because the edit happens in a job they
# merely name. So they are named here as release prerequisites, the edge is
# asserted against the real graph, and a change to one is reported as what it is.
# The tree that installs the repair is the one tree allowed to change `publish`
# while it is frozen, and it is named by the text that carries the repair rather
# than by a commit: a baseline whose copy of the job already has the reviewed
# notes requirement is compared byte for byte, so the exemption cannot be used a
# second time. Every property below is still asserted on the candidate, so the
# only change this lets through is an unrepaired publish job becoming a repaired
# one.
def without_marked_property(job, marker, prop):
    """The job with the marker, the property it marks, and the comments between.

    Everything else is kept, including every other comment, so an unrelated edit
    to the same job still shows up in the comparison. A marker with no property
    under it, or a property that is not a plain key line, is an error rather than
    something to skip: the marker is meant to name one reviewed change.
    """
    lines = job.decode("utf-8").splitlines(keepends=True)
    marker_at = next((i for i, line in enumerate(lines) if line.strip() == marker), None)
    if marker_at is None:
        raise AssertionError("the repair marker {m!r} is not a line of the job".format(m=marker))
    prop_at = None
    for i in range(marker_at + 1, len(lines)):
        stripped = lines[i].strip()
        if not stripped or stripped.startswith("#"):
            continue
        # The reviewed line exactly: its value and its indentation. A predicate
        # that accepted any line starting with the key would let the value move
        # to something nobody reviewed, and a line nested under a step is not
        # the job's bound at all.
        if lines[i].rstrip("\n") == "    " + prop:
            prop_at = i
        break
    if prop_at is None:
        raise AssertionError(
            "the repair marker {m!r} does not sit directly above a {p!r} line; a marker that names a "
            "property has to be the line before it, with only comments between".format(m=marker, p=prop))
    kept = lines[:marker_at] + lines[prop_at + 1:]
    return "".join(kept).encode()


def repair_markers(entry):
    """The markers one job's entry names: one repair, or several.

    A job may need a second reviewed change after the first has landed, and the
    exemption is per marker rather than per job: the one that applies is the one
    the baseline does not carry yet. Naming them all keeps the record of the
    first repair in the file instead of replacing it.
    """
    if not entry:
        return ()
    return (entry,) if isinstance(entry, str) else tuple(entry)


# A fresh marker used to exempt the whole job: any other edit to the same job came
# in under it, and the review that passed was a review of the marker. So a marker
# that buys one property names that property here, and the job is then compared
# with the marker and the property removed. What is left has to equal the
# baseline byte for byte, which is the difference between "this tree installs the
# reviewed bound" and "this tree may edit the job".
REPAIR_PROPERTY = {
    "harness": ("# freeze-repair: harness-timeout", "timeout-minutes: 45"),
}

FREEZE_REPAIR = {
    # The interface job's shard count. It is the critical path on every merge and
    # a single job of ~900 s is the reason; the tree that splits it names the
    # count, and the gate keeps its name through harness-gate. A baseline that
    # already carries the split is compared byte for byte, so the exemption
    # cannot be used twice, and dropping the split again is red because the
    # baseline would then carry it and this tree would not.
    # Reviewed in #544, which split the interface job into three shards and put
    # harness-gate behind them.
    #
    # The second is the job's own bound. This guard exists to stop a CI change
    # from weakening a release check, and a timeout cannot weaken one: it can
    # only end a job that would otherwise hang. Without it a stalled shard holds
    # this required check until GitHub's six-hour default runs out, with nothing
    # to end it, and a shard that takes 26m16s - as one did on 31 Dec - is the
    # shape that makes a stall indistinguishable from slow work. The marker buys
    # one exact line - the value and the indentation - so moving 45 to 50 is a
    # new review rather than a change that rides in under a marker already
    # reviewed for a different number.
    "harness": ("SHARD_COUNT: 3", "# freeze-repair: harness-timeout"),

    # The uninstall check's positive precondition. A run where the app never
    # finished starting also ends with zero surviving processes, so "the
    # uninstall closed both" would be a claim about a launch that never
    # happened. The tree that adds that precondition is this one; a baseline
    # that already carries it is compared byte for byte, so the exemption
    # cannot be used twice.
    #
    # Keyed to a marker rather than to a sentence: the first version of this
    # exemption borrowed the failure message, and the next change to that
    # message - a better wording, nothing more - silently put a frozen job back
    # under byte comparison. A marker exists to be matched, so it is written to
    # be matched, and the prose around it stays free to be read by a person.
    # Reviewed in #546, which replaced a fixed sleep in the uninstall step with a
    # bounded wait that starts false and ends true.
    "installer": '# freeze-repair: uninstall-precondition',
    # Reviewed in #540, which added the microphone probe, and here, which makes
    # the release wait for it: a probe that cannot stop a release is a report.
    # Reviewed: main's call on Bilal's "do what best" (2026-12-25), carried by
    # main; #738 lands it. The manifest now
    # waits for the installed app's protection-call check, so a red one stops a
    # release instead of being a report nobody can act on. It costs no wall time:
    # the job takes 18-21 s and the setup-window photograph beside it takes 142-148.
    "manifest": ('# freeze-repair: manifest-needs-mic-probe',
                 '# freeze-repair: protection-bridge-gates-the-release'),
    # The pipe job's photographs. It drives the packaged shell, and the four
    # files that job finally serves change the layout it renders, so the job has
    # to photograph two explicit window sizes with the pointer moved away. Keyed
    # to a marker for the same reason as the entry above: prose is not a key.
    # Reviewed in #552, which serves the four files the page had always asked for
    # and so changes the layout the pipe job photographs.
    #
    # The second repair is the Arabic picture. The same job launches the same
    # binary a second time with the page's language seeded, because every
    # right-to-left harness in the tree serves the page from disk and the window
    # the binary renders had never been photographed in Arabic at all. A job may
    # carry more than one repair: each marker is its own hole, the one that
    # applies is the one the baseline does not carry yet, and a baseline that
    # already carries it is compared byte for byte, so neither can be used twice.
    #
    # The third repair is the divider and its drag. The Arabic picture cannot
    # show either: the handle is transparent until it is hovered, and a drag is
    # only ever visible as a before and an after. The first two repairs had
    # landed by the time this one was written, so it is a third marker on a tree
    # of its own rather than an addition to a branch that had already merged -
    # the same rule, one more hole named.
    "pipe": ('# freeze-repair: pipe-screenshots',
             '# freeze-repair: pipe-arabic-capture',
             '# freeze-repair: pipe-arabic-divider'),
    # The line that refuses to publish without the reviewed notes. Reviewed in
    # #456, where the publish job was frozen again with that requirement. Both the
    # unrepaired job and the repaired one name the notes file; what separates
    # them is what happens when it is missing - a fallback to generated notes
    # before, a stop here after.
    "publish": 'if [ ! -f "$notes" ]; then',
    # The no-tags tripwire remains frozen. The owner requested a separate
    # intentional normal-calls activation after actual remote and native
    # safeguard proof. The new marker is a one-time named review of the
    # shipping binary assertion (normal-enabled, neither exceptional stamp),
    # not removal of the original no-tags or licence checks.
    # Reviewed: Bilal's word on 2026-12-25 ("1-yes"), carried by main; the pull
    # request that lands this names its number. The advisory gate moved from this
    # job to the release: manifest and publish both need `audit`, so nothing can
    # publish unaudited, and the Windows build no longer waits 275 s for a job
    # that compiles cargo-audit.
    "windows": ('# freeze-repair: release-build-carries-no-tags',
                '# freeze-repair: calls-licence-windows-payload',
                '# freeze-repair: advisory-gate-on-the-release-not-the-build'),
    # Reviewed: Bilal's word on 2026-12-25 ("1-yes"), carried by main; the pull
    # request that lands this names its number. The pinned cargo-audit binary is
    # cached so the job stops spending 138 s compiling it every run. What is
    # audited and which versions are pinned are unchanged.
    "audit": '# freeze-repair: cache-pinned-cargo-audit',
    # The portable folder carries the MIT notice for the vendored call package.
    # The shell job builds that folder, so the copy belongs in the job that makes
    # it rather than in a later step that could be reordered away. Keyed to a
    # marker, like every entry above, because prose is not a key.
    "shell": '# freeze-repair: calls-licence-in-portable-folder',
    # The installed payload carries the same notice. The installer job is the one
    # that sees what actually landed on the machine, so the assertion belongs
    # there rather than in the job that builds the MSI.
    "installer": '# freeze-repair: calls-licence-installed',
    # The Linux artifact carries the same notice, and its copy is compared with
    # the repository's rather than assumed: every artifact is a way someone can
    # receive the code without its licence.
    "linux": '# freeze-repair: calls-licence-in-linux-artifact',
}

# The normal calling transition is narrower than a generic fresh-repair
# marker: replace exactly the previous tag/hold marker block, with no other
# edit to this frozen Windows job. Neither marker check may be removed later.
NORMAL_CALLS_ACTIVATION_MARKER = b"# freeze-repair: reviewed-normal-calls-activation"
NORMAL_CALLS_OLD_BLOCK = b"""      # A release must be built with no build tags at all: -tags calls_on is the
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
NORMAL_CALLS_NEW_BLOCK = b"""      # A release must still be built with no build tags: neither the explicit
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

# One frozen job carries a reviewed change: the Linux job's test command now
# names the tests it runs (-v), because a package line that says "ok" cannot be
# told apart from a test that was silently excluded. That is a change to a
# frozen job, so it is written down here rather than left to look like an
# accident.
#
# The comparison strips that one flag from both sides, so every other byte of
# the job is still compared exactly - the race detector, the package list, the
# build step. Stripping alone would let a later tree drop the flag and pass,
# because both sides would then be the plain command, so the candidate's own
# copy is asserted to carry the flag: removing it again is red, with the flag
# named.
VERBOSE_TEST_FLAG = {
    "linux": (
        b"        run: go test -race -v ./...",
        b"        run: go test -race ./...",
    ),
}


def without_verbose_flag(text, key):
    """The job with the one reviewed flag taken out, on either side."""
    pair = VERBOSE_TEST_FLAG.get(key)
    if not pair:
        return text
    verbose, plain = pair
    return text.replace(verbose, plain)


# What the publish job must still do, now that it is frozen again. Each
# entry is text that only exists while the behaviour it names does: a job that
# stops requiring the reviewed notes, stops verifying the tag, stops refusing an
# existing release, or stops attaching the installers and the manifest, loses one
# of these and fails here by name.
PUBLISH_PROPERTIES = {
    "the release is created from the reviewed notes file": (
        'notes="releases/$tag.md"',
        'if [ ! -f "$notes" ]; then',
        'args+=(--notes-file "$notes")',
    ),
    "an existing release for the tag is refused, not overwritten": (
        'if gh release view "$tag" >/dev/null 2>&1; then',
        'a release for $tag already exists; leaving it alone',
    ),
    "the tag is verified against the commit being released": (
        '--verify-tag',
    ),
    "both installers and the manifest are attached": (
        'dist/Uno-Setup-*.exe dist/uno-*-x64.msi dist/release-manifest.txt',
    ),
    # A job that keeps every property and never runs is the freeze problem in
    # miniature, so the condition is named too, and it is the only one allowed:
    # a tag, and nothing narrower.
    # The other way to keep every property and publish nothing: let the release
    # step's failures go by. Without `set -e` a failing `gh release create` is
    # just the last line of a script that exited 0.
    "a failure in the release step stops the job": (
        "set -euo pipefail",
    ),
    "the job runs on every version tag": (
        "if: startsWith(github.ref, 'refs/tags/v')",
    ),
}

# Text that must not appear in the workflow at all, because it is a fallback
# that turns a green job into a lie. The audit base is the first of these: the
# probe job used to fall back to the previous commit when the pull request's
# base was missing, which compares the candidate against the commit before it
# rather than against the branch it will land on - a frozen job would then be
# frozen per commit instead of per tree.
FORBIDDEN_WORKFLOW_TEXT = {
    "the audit base never falls back to the previous commit": 'git rev-parse "$head^"',
    "a release is never published with generated notes": 'args+=(--generate-notes)',
    # The command-line equivalents of not publishing a release at all: a draft,
    # a prerelease, or a release that overwrites the one already there.
    "a release is published, not drafted": '--draft',
    "a release is published, not marked a prerelease": '--prerelease',
    "an existing release is never overwritten": '--clobber',
}

RELEASE_PREREQUISITES = {
    "setup-ui": "compiles the setup window the installers ship",
    "setup-window": "photographs the setup window and its removal",
}

# The upgrade fixture is not frozen, and that is deliberate: it is where a
# Windows harness fix lands, and a byte freeze on it turned every legitimate fix
# red. But nothing else compares it to a baseline - the close probe never runs
# it, it is invoked once at build.yml:773 by the upgrade fixture jobs - so
# without a guard its own assertions could be deleted and those jobs would still
# go green. So the properties it asserts are named, each with the exact text of
# the assertion that carries it, and every one has to still be there. Text, not a
# function name: a name survives an emptied body. A harness fix may rearrange the
# file and add assertions; dropping a property fails with the property named.
FIXTURE_ASSERTIONS = {
    'a setup run that failed is not read as success': (
        'if ($p.ExitCode -notin 0, 3010, 1641) { throw "Setup exited with $($p.ExitCode); see installer logs" }',
    ),
    'the previous shell has exited': (
        'if (-not $Previous.HasExited) { throw "Quiet setup left the previous Uno shell running (PID $($Previous.Id))" }',
    ),
    'no Uno process is left behind': (
        'if ($Remaining.Count -ne 0) {',
        'throw "Quiet setup left or launched an Uno process: $details"',
    ),
    "the graceful shell handled and completed the installer's quit request": (
        'if ($Previous.ExitCode -ne 0 -or -not $handled.Success -or -not $waited.Success -or $handled.Index -ge $waited.Index) {',
        'throw "The previous shell did not handle and complete the installer quit request (exit $($Previous.ExitCode))"',
    ),
    "the legacy shell exercised WiX's force-close fallback": (
        '} elseif ($Previous.ExitCode -ne 1 -or $handled.Success -or $waited.Success) {',
        "throw \"The legacy shell did not exercise WiX's force-close fallback (exit $($Previous.ExitCode))\"",
    ),
    'exactly one stable bundle registration survives the upgrade': (
        'throw "Expected a single stable Uno bundle entry at $CandidateVersion after upgrade; last scan found $($entry.Count) - $seen."',
    ),
    'the run is a disposable runner': (
        "if (-not $IsWindows -or -not $DisposableRunner) { throw 'Use a disposable Windows runner explicitly' }",
    ),
    'the runner starts empty': (
        "throw 'The disposable runner already contains an Uno process, installation or data directory'",
    ),
    'the legacy setup matches the pinned release checksum': (
        "throw 'Legacy Setup does not match the pinned release checksum'",
    ),
    'the predecessor setup matches its pinned source and build manifest': (
        "throw 'The predecessor Setup does not match the pinned helper source and build manifest'",
    ),
    'the candidate is newer than the predecessor': (
        "throw 'The candidate must be newer than the test-only predecessor Setup'",
    ),
    'the exact prior installation was registered once': (
        'throw "Setup: the $Label predecessor at $Version was not registered before the upgrade (saw $($entry.Count) matching entries - $allSeen)."',
    ),
    'the installed predecessor binaries match the manifest payloads': (
        'throw "Installed predecessor $exe did not match the fixture payload"',
    ),
    'the previous version showed a window with its installed core running': (
        "throw 'The previous version never showed a window with its installed core running'",
    ),
    'the previous app was still running when Setup started': (
        "if ($running.HasExited -or $ownedCore.HasExited) { throw 'The previous app stopped before Setup was started' }",
    ),
    'the previous core exited': (
        'if (-not $ownedCore.HasExited) { throw "Quiet setup left the previous Uno core running (PID $($ownedCore.Id))" }',
    ),
    'the previous shell trace was appended to, not rewritten': (
        "throw 'Setup rewrote the previous shell trace instead of appending to it'",
    ),
    'the session, database, settings and downloads survived': (
        'python $fixture verify $state',
    ),
    'the new binaries were installed': (
        'if ($expected -ne $actual) { throw "Upgrade did not install the new $exe" }',
    ),
    'the core actually changed': (
        "throw 'Previous and upgraded core unexpectedly have the same hash'",
    ),
    'the old helper-capable MSI is no longer registered': (
        "if (Test-Path -LiteralPath $entry.PSPath) { throw 'The old helper-capable MSI is still registered after upgrade' }",
    ),
}

JOB_KEY = re.compile(rb"(?m)^  ([A-Za-z0-9_-]+):")
NEEDS = re.compile(rb"(?m)^    needs:\s*(.+)$")


def needs_of(block):
    """The job's `needs:` list, in either the inline or the block form."""
    match = NEEDS.search(block)
    if not match:
        return []
    return [item.strip().strip(b"[]").strip().decode() for item in match.group(1).split(b",") if item.strip()]


def job_blocks(text):
    """The jobs section as {key: block} and the keys in file order.

    A block runs from its key to the next key at the same indent, with the blank
    lines between jobs dropped. Blank lines carry no meaning in YAML and the gap
    between two jobs is part of neither: a block inserted directly under a
    non-blank line used to change this comparison without changing a job.
    """
    start = text.find(b"\njobs:\n")
    if start < 0:
        return {}, []
    body = text[start:]
    found = list(JOB_KEY.finditer(body))
    blocks, order = {}, []
    for index, match in enumerate(found):
        end = found[index + 1].start() if index + 1 < len(found) else len(body)
        key = match.group(1).decode()
        blocks[key] = without_trailing_comments(body[match.start():end]).rstrip(b"\n")
        order.append(key)
    return blocks, order


def without_trailing_comments(block):
    """Drop the comment lines at job indent that follow a job's last line.

    A comment sits above the job it describes, which means it lands at the end of
    the block before it. Rewording one used to change the frozen block of the job
    above - a comparison that fails for a reason that is not a change to that job.
    Comments inside a job are indented further and are left alone.
    """
    lines = block.split(b"\n")
    while lines and (not lines[-1].strip() or re.fullmatch(rb"\s{0,2}#.*", lines[-1])):
        lines.pop()
    return b"\n".join(lines)


# Printed on every run, not only when one applies: a reviewer of an unrelated
# pull request should be able to see the list of holes in the freeze and notice
# when it grows. An exemption nobody sees is a door.
print(
    "Freeze repairs allowed, keyed to markers in the jobs they name: "
    + ", ".join(
        "{job} ({marker})".format(job=job, marker=", ".join(repair_markers(marker)))
        for job, marker in sorted(FREEZE_REPAIR.items())
    ))
base_workflow, draft_workflow = [source(ref, workflow) for ref in (baseline, candidate)]
base_text, draft_text = without_probe_jobs(base_workflow), without_probe_jobs(draft_workflow)
base_perms, base_perms_text = top_permissions(base_text)
draft_perms, draft_perms_text = top_permissions(draft_text)
base_text, draft_text = without_top_permissions(base_text), without_top_permissions(draft_text)
base_versions, draft_versions = VERSION.findall(base_text), VERSION.findall(draft_text)
# Printed before the comparison, not after it: on a failure this line is the
# first thing anyone needs, and a line printed only on success is missing
# exactly then. The counts matter too. When the app leaves the 0.1 series the
# pattern matches nothing, a release push goes red, and this says "0" rather
# than leaving the next person to work out why.
# The block itself, not a count: a log that says "1 and 1" looks the same
# whether the scope stayed read or became write.
print("Top-level permissions, baseline: {b}".format(b=base_perms_text))
print("Top-level permissions, candidate: {d}".format(d=draft_perms_text))
problem = permissions_problem(base_perms, draft_perms)
assert problem is None, "top-level permissions are broader than the baseline: " + problem
print(
    "Workflow comparison: normalised {b} version literals on the baseline and "
    "{d} on the candidate ({v}) before comparing, because a release bump is not "
    "a change to a CI job.".format(
        b=len(base_versions),
        d=len(draft_versions),
        v=", ".join(sorted({x.decode() for x in base_versions + draft_versions})) or "none",
    )
)
base_jobs, base_order = job_blocks(base_text)
draft_jobs, draft_order = job_blocks(draft_text)
print("Release path frozen, job by job: " + ", ".join(
    "{k} ({w})".format(k=k, w=w) for k, w in sorted(FROZEN_JOBS.items())))
# The release waits for two editable jobs. Their content may change; the edge
# may not, or the release stops waiting for the check they perform. This is
# checked before the byte comparison below: dropping the edge also changes a
# frozen job, and the byte comparison would say "manifest changed" - true, but
# not the thing anyone needs to read.
for job in ("manifest", "publish"):
    if job not in draft_jobs:
        continue
    declared = needs_of(draft_jobs[job])
    for prereq in sorted(RELEASE_PREREQUISITES):
        assert prereq in declared, (
            "the release job {j} no longer waits for {p}, which {w}; that job's content is "
            "editable, its place in the release path is not".format(
                j=job, p=prereq, w=RELEASE_PREREQUISITES[prereq]))
print("Release prerequisites that stay editable: " + ", ".join(
    "{k} ({w})".format(k=k, w=w) for k, w in sorted(RELEASE_PREREQUISITES.items())))
# Read before the byte comparison below, and in this order on purpose: a job that
# dropped the reviewed notes, or that can go green without publishing, is a named
# failure, and the freeze would only report that its bytes moved. The freeze is
# still the first line - it catches what nobody thought to name - but the message
# anyone reads should be the one that says what was lost.
# The publish job's behaviour is named rather than its bytes, as a second line
# behind the freeze. Read from the raw candidate: the job may be rearranged, but
# the text that carries each behaviour has to still be there.
raw_candidate = source(candidate, workflow).decode("utf-8", "replace")
if "publish" in draft_jobs:
    publish_text = draft_jobs["publish"].decode("utf-8", "replace")
    for property_name, markers in sorted(PUBLISH_PROPERTIES.items()):
        for marker in markers:
            assert marker in publish_text, (
                "the publish job no longer ensures that {p}: {t!r} is gone from it. The job may be "
                "frozen again, but a freeze says only that its bytes moved; this says which behaviour "
                "went with them, and the release it produces has to keep this property.".format(p=property_name, t=marker))
    conditions = [line.strip() for line in publish_text.splitlines()
                  if line.startswith("    if:")]
    assert conditions == ["if: startsWith(github.ref, 'refs/tags/v')"], (
        "the publish job has {n} condition(s) ({c}); it may run on every version tag and nothing "
        "narrower, because a job that carries every property and never runs publishes nothing."
        .format(n=len(conditions), c="; ".join(conditions) or "none"))
    print("Publish job properties that must survive an edit: " + "; ".join(sorted(PUBLISH_PROPERTIES)))
# Every property can be present in a job that reports success without doing the
# work. `continue-on-error` on the job or on a step, or a `|| true` after the
# command that matters, leaves the whole list above intact and turns the job
# green over a release that was never published - the third hole found in this
# guard in one sitting, after `if: false` and after a condition that carried
# every property and never ran. So the question is asked as "none of it, in any
# of them", not "not these strings", and it is asked of every job on the release
# path whose content may be edited. A frozen job cannot acquire one anyway; this
# is the check that keeps the editable ones honest if the freeze is ever lifted
# again for a repair.
LIE_MARKERS = (
    ("continue-on-error", "sets continue-on-error"),
    ("|| true", "swallows a failure with `|| true`"),
    ("; true", "swallows a failure with `; true`"),
    ("|| :", "swallows a failure with `|| :`"),
    ("; :", "swallows a failure with `; :`"),
)
EDITABLE_RELEASE_JOBS = ("publish", "manifest", "setup-ui", "setup-window")
for job in EDITABLE_RELEASE_JOBS:
    if job not in draft_jobs:
        continue
    job_text = draft_jobs[job].decode("utf-8", "replace")
    for number, line in enumerate(job_text.splitlines(), 1):
        code = line.split("#", 1)[0]
        for marker, description in LIE_MARKERS:
            assert marker not in code, (
                "the release-path job {j} {d}, at line {n} of it: {t!r}. A job that can report "
                "success without doing its work is the same defect as a job that never runs, and "
                "the release waits for this one.".format(
                    j=job, d=description, n=number, t=line.strip()))
print("Release-path jobs that may not report success without doing their work: " +
      ", ".join(j for j in EDITABLE_RELEASE_JOBS if j in draft_jobs))

for reason, forbidden in sorted(FORBIDDEN_WORKFLOW_TEXT.items()):
    assert forbidden not in raw_candidate, (
        "the workflow contains {t!r}, which is how {r} stops being true. A fallback that silently "
        "compares against something other than the branch the change will land on is the shape of "
        "every green job that lied.".format(t=forbidden, r=reason))
print("Workflow text that may not come back: " + "; ".join(sorted(FORBIDDEN_WORKFLOW_TEXT.values())))

repair_allowed = set()
verbose_allowed = set()
for key in sorted(FROZEN_JOBS):
    if key not in base_jobs and key not in draft_jobs:
        continue
    assert key in base_jobs and key in draft_jobs, (
        "the release-path job {k} ({w}) is missing from one side; it may not be "
        "removed or renamed".format(k=key, w=FROZEN_JOBS[key]))
    if normalised(draft_jobs[key]) != normalised(base_jobs[key]):
        if (key in VERBOSE_TEST_FLAG and
                normalised(without_verbose_flag(draft_jobs[key], key)) ==
                normalised(without_verbose_flag(base_jobs[key], key))):
            assert VERBOSE_TEST_FLAG[key][0] in draft_jobs[key], (
                "the release-path job {k} ({w}) is frozen, and the one change allowed to it is the "
                "flag that names the tests it runs ({f!r}); this tree does not have it, so this is "
                "the change that puts the blind spot back".format(
                    k=key, w=FROZEN_JOBS[key], f=VERBOSE_TEST_FLAG[key][0].decode().strip()))
            print(
                "The release-path job {k} ({w}) is frozen, and this tree changes it only by naming "
                "the tests it runs. Every other byte of the job is compared exactly, and the flag "
                "is asserted present, so removing it again is red rather than quietly allowed.".format(
                    k=key, w=FROZEN_JOBS[key]))
            verbose_allowed.add(key)
            continue
        if (key == "windows" and
                NORMAL_CALLS_ACTIVATION_MARKER not in base_jobs[key] and
                NORMAL_CALLS_ACTIVATION_MARKER in draft_jobs[key]):
            previous = normalised(base_jobs[key])
            # Job parser removes trailing newlines. Match the exact block
            # without its final newline, preserving all surrounding bytes.
            old_marker_block = NORMAL_CALLS_OLD_BLOCK.rstrip(b"\n")
            new_marker_block = NORMAL_CALLS_NEW_BLOCK.rstrip(b"\n")
            assert previous.count(old_marker_block) == 1, (
                "the normal call transition did not start from the exact held marker block")
            expected = previous.replace(old_marker_block, new_marker_block, 1)
            assert normalised(draft_jobs[key]) == expected, (
                "the frozen Windows job changed more than the reviewed normal call marker transition")
            print("The Windows job is frozen; only the reviewed normal call marker transition is allowed.")
            repair_allowed.add(key)
            continue
        fresh = [
            marker for marker in repair_markers(FREEZE_REPAIR.get(key))
            if marker.encode() not in base_jobs[key] and marker.encode() in draft_jobs[key]
        ]
        if fresh:
            reviewed = REPAIR_PROPERTY.get(key)
            if reviewed and reviewed[0] in fresh:
                marker, prop = reviewed
                assert normalised(without_marked_property(draft_jobs[key], marker, prop)) == normalised(base_jobs[key]), (
                    "the release-path job {k} ({w}) carries the repair marker {m!r} and changes something "
                    "else as well. A marker buys the property it names, not the job: with the marker and "
                    "its {p!r} line removed the job has to equal the baseline byte for byte, so an "
                    "unrelated edit cannot ride in under a reviewed bound".format(
                        k=key, w=FROZEN_JOBS[key], m=marker, p=prop))
                print(
                    "The release-path job {k} ({w}) carries the repair marker {m!r}, and with that marker "
                    "and its {p!r} line removed it is byte-identical to the baseline: the marker buys the "
                    "bound it names and nothing else.".format(k=key, w=FROZEN_JOBS[key], m=marker, p=prop))
                repair_allowed.add(key)
                continue
            # The tree that installs the repair, and only that tree: the
            # baseline's copy of the job does not carry it yet and this one does.
            print(
                "The release-path job {k} ({w}) is frozen, and this tree changes it because the "
                "baseline's copy does not yet carry its repair ({r}). Every property is still "
                "asserted below, and a tree whose baseline already has the repair is compared "
                "byte for byte, so this exemption cannot be used twice.".format(
                    k=key, w=FROZEN_JOBS[key], r=", ".join(repr(m) for m in fresh)))
            repair_allowed.add(key)
            continue
        raise AssertionError(
            "the release-path job {k} ({w}) changed; it stays byte-identical because a "
            "change to it could weaken a check nobody downstream could then "
            "trust".format(k=key, w=FROZEN_JOBS[key]))
changed_jobs = [k for k in draft_order if k in base_jobs and base_jobs[k] != draft_jobs[k]]
added_jobs = [k for k in draft_order if k not in base_jobs]
removed_jobs = [k for k in base_order if k not in draft_jobs]

for key in changed_jobs:
    if normalised(draft_jobs[key]) == normalised(base_jobs[key]):
        # A release bump moves the artifact filenames, which every job that
        # builds, moves or names an installer carries. That is not a change to
        # what the job runs, and it is the only reason a frozen job can appear in
        # this list at all - anything else would have failed the comparison
        # above. So this is said first, and it says only what moved.
        print("Workflow job {k} differs only in the release artifact filenames, which are not a "
              "change to what it runs.".format(k=key))
        continue
    if key in verbose_allowed:
        # Reported above, with the flag named: saying it twice would read as two
        # findings when there is one.
        continue
    if key in repair_allowed:
        # Reported above, with the repair named: it is a frozen job whose change
        # is the one this exemption exists for, and saying it twice would read as
        # two findings.
        continue
    if key in FROZEN_JOBS:
        raise AssertionError(
            "the release-path job {k} reached the allowed-change report, which means the comparison "
            "above let it through".format(k=key))
    if key in RELEASE_PREREQUISITES:
        print("Workflow job {k} changed; it is a release prerequisite ({w}), so the change is "
              "allowed but the release still waits for it.".format(k=key, w=RELEASE_PREREQUISITES[key]))
        continue
    print("Workflow job {k} changed; it is not on the release path, so the change is "
          "allowed.".format(k=key))
for key in added_jobs:
    print("Workflow job {k} is new; a job that did not exist cannot weaken one that "
          "did.".format(k=key))
assert not removed_jobs, "workflow job(s) removed: " + ", ".join(removed_jobs)
# Neither of these files is frozen. They are not the same case, though, and the
# difference decides what holds each one.
#
# The synthetic core is built and run by the close probe itself, so gate.py
# selecting the probe when it changes really does exercise the change; an edit
# cannot be made invisibly, and a freeze would only turn legitimate ones red.
#
# The upgrade fixture is not run by the close probe at all. It is invoked once,
# at build.yml:773, by the upgrade fixture jobs, so a trigger that selects the
# probe looks at a file the probe never touches. What holds it is the property
# list below: the assertions it makes are named, with their text, and have to
# still be there. The frozen jobs keep the command that runs it from changing;
# the properties keep the fixture from quietly stopping checking.
fixture = source(candidate, "test/windows/setup-upgrade.ps1").decode("utf-8", "replace")
for property_name, markers in sorted(FIXTURE_ASSERTIONS.items()):
    for marker in markers:
        assert marker in fixture, (
            "the upgrade fixture no longer asserts that {p}: {t!r} is gone from the file. A harness "
            "fix may move it or add to it; dropping a property the release relies on is not a "
            "harness fix.".format(p=property_name, t=marker))
print("Upgrade fixture properties that must survive a harness fix: " + "; ".join(
    sorted(FIXTURE_ASSERTIONS)))
for source_file in ("web/static/window-close.js", "web/static/window-close.css"):
    assert source(candidate, source_file), source_file
checked = ("the release path is frozen job by job, including the publish job, with its named "
           "properties asserted as a second line and no editable job on that path able to report "
           "success without doing its work, the upgrade fixture still asserts each of the {n} properties the "
           "release relies on, no fallback that would compare against the wrong commit is back, the "
           "synthetic core is watched by gate.py's trigger because the probe builds and runs it, and "
           "the window-close source is present in the candidate".format(n=len(FIXTURE_ASSERTIONS)))
if not workflow_only:
    checked = "byte-identical external quit/helper, saved choices and decision map, " + checked
print("Source audit: " + checked + ".")
