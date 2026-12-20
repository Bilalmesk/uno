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
VERSION = re.compile(rb"0\.1\.\d+")


def normalised(text):
    return VERSION.sub(b"0.1.VERSION", text)


# A top-level permissions block sets the token scope for every job at once. It
# is a posture change, not an edit to a CI job: it changes what a job is allowed
# to touch, never what it runs. It is normalised on both sides with the same
# substitution, and the line this check prints says so - the same rule as the
# version literals above, for the same reason. Only a column-zero key matches:
# a job's own permissions block stays part of the job and is still compared.
TOP_PERMISSIONS = re.compile(rb"(?m)^permissions:\n(?:[ \t]+.*\n)*\n?")


def without_top_permissions(text):
    return TOP_PERMISSIONS.sub(b"", text)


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


base_workflow, draft_workflow = [source(ref, workflow) for ref in (baseline, candidate)]
base_text, draft_text = without_probe_jobs(base_workflow), without_probe_jobs(draft_workflow)
base_perms, draft_perms = TOP_PERMISSIONS.findall(base_text), TOP_PERMISSIONS.findall(draft_text)
base_text, draft_text = without_top_permissions(base_text), without_top_permissions(draft_text)
base_versions, draft_versions = VERSION.findall(base_text), VERSION.findall(draft_text)
# Printed before the comparison, not after it: on a failure this line is the
# first thing anyone needs, and a line printed only on success is missing
# exactly then. The counts matter too. When the app leaves the 0.1 series the
# pattern matches nothing, a release push goes red, and this says "0" rather
# than leaving the next person to work out why.
print(
    "Top-level permissions: normalised {b} on the baseline and {d} on the "
    "candidate, because a token-scope block is not an edit to a CI job.".format(
        b=len(base_perms), d=len(draft_perms),
    )
)
print(
    "Workflow comparison: normalised {b} version literals on the baseline and "
    "{d} on the candidate ({v}) before comparing, because a release bump is not "
    "a change to a CI job.".format(
        b=len(base_versions),
        d=len(draft_versions),
        v=", ".join(sorted({x.decode() for x in base_versions + draft_versions})) or "none",
    )
)
assert normalised(draft_text) == normalised(base_text), "existing workflow/jobs changed"
for untouched in ("test/windows/setup-upgrade.ps1", "test/pipe/stub/main.go"):
    assert source(baseline, untouched) == source(candidate, untouched), untouched
for source_file in ("web/static/window-close.js", "web/static/window-close.css"):
    assert source(candidate, source_file), source_file
checked = "existing CI jobs/setup Windows script, and synthetic core source"
if not workflow_only:
    checked = "byte-identical external quit/helper, saved choices and decision map, " + checked
print("Source audit: " + checked + ".")
