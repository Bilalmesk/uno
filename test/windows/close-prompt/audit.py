#!/usr/bin/env python3
"""Read-only audit of exact baseline/candidate source; no app launch."""
import subprocess
import sys

assert len(sys.argv) == 4, "usage: audit.py repo baseline candidate"
repo, baseline, candidate = sys.argv[1:]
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
inputs = [source(ref, f) for ref in (baseline, candidate)]
for start, stop in pairs:
    parts = [data[data.index(start):data.index(stop, data.index(start))] for data in inputs]
    assert parts[0] == parts[1], start.decode()
workflow = ".github/workflows/build.yml"
base_workflow, draft_workflow = [source(ref, workflow) for ref in (baseline, candidate)]
start = draft_workflow.index(b"  # Isolated proof for this draft only.")
end = draft_workflow.index(b"  # The setup window", start)
assert draft_workflow[:start] + draft_workflow[end:] == base_workflow, "existing workflow/jobs changed"
for untouched in ("test/windows/setup-upgrade.ps1", "test/pipe/stub/main.go"):
    assert source(baseline, untouched) == source(candidate, untouched), untouched
for source_file in ("web/static/window-close.js", "web/static/window-close.css"):
    assert source(candidate, source_file), source_file
print("Source audit: byte-identical external quit/helper, saved choices and decision map, existing CI jobs/setup Windows script, and synthetic core source.")
