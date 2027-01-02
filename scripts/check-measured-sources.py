#!/usr/bin/env python3
"""The code under test is still in the code that is being committed.

Three times in one day a commit carried the tests without the change they
measure, because a measurement had swapped or reverted the file and the restore
was never staged. Reading the diff does not catch it: the diff looks like a test
commit, and the tests pass because the behaviour they assert is what the old code
already did.

So a branch declares what its tests measure, and this refuses to commit without
it. Each line of the declaration is a path and a marker that must appear in that
file:

    web/static/app.js	resyncJournal

The check reads the staged copy when there is one, so it runs from the pre-commit
hook as well as from a shell.
"""
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DECLARATION = ROOT / "test" / "measured-sources.txt"


def staged_text(path):
    """The content that would be committed, or None when the path is not staged."""
    try:
        out = subprocess.run(["git", "show", f":{path}"], cwd=ROOT,
                             capture_output=True, check=True)
    except (subprocess.CalledProcessError, FileNotFoundError):
        return None
    return out.stdout.decode("utf-8", "replace")


def working_text(path):
    try:
        return (ROOT / path).read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None


def unrun_harnesses():
    """A new harness the launcher never runs is a harness that never runs.

    run-all.sh already refuses at run time when a test/ui/*.js is not named in
    it, but that answer arrives in CI. Asking here means the commit is refused
    instead, and the file that decides whether the suite can run at all is not
    the one thing nobody invokes.
    """
    launcher = ROOT / "test" / "ui" / "run-all.sh"
    try:
        named = launcher.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return []
    staged = subprocess.run(["git", "diff", "--cached", "--name-only", "--diff-filter=ACMR"],
                            cwd=ROOT, capture_output=True, text=True)
    if staged.returncode != 0:
        return []
    missing = []
    for path in staged.stdout.splitlines():
        if not path.startswith("test/ui/") or not path.endswith(".js"):
            continue
        name = path.rsplit("/", 1)[-1]
        if f"test/ui/{name}" not in named:
            missing.append(name)
    return missing


def main():
    failures = 0
    for name in unrun_harnesses():
        print(f"check-measured-sources: test/ui/{name} is a harness run-all.sh never runs.",
              file=sys.stderr)
        failures += 1
    if not DECLARATION.exists():
        return 1 if failures else 0
    for line in DECLARATION.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split("\t") if "\t" in line else line.split(None, 1)
        if len(parts) != 2:
            print(f"check-measured-sources: cannot read the declaration line {line!r}",
                  file=sys.stderr)
            failures += 1
            continue
        path, marker = parts[0].strip(), parts[1].strip()
        text = staged_text(path)
        where = "staged"
        if text is None:
            text = working_text(path)
            where = "working tree"
        if text is None:
            print(f"check-measured-sources: {path} is declared but missing", file=sys.stderr)
            failures += 1
            continue
        if marker not in text:
            print(f"check-measured-sources: {path} ({where}) does not contain {marker!r}.",
                  file=sys.stderr)
            print("check-measured-sources: a test that measures this marker is being "
                  "committed without the code it measures.", file=sys.stderr)
            failures += 1
    if failures:
        print(f"check-measured-sources: {failures} declaration(s) failed.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
