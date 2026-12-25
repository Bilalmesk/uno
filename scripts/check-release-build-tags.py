#!/usr/bin/env python3
"""A tripwire for the obvious edit, not the guarantee.

The untagged normal build is distinct from the manual calls_on and explicit
calls_hold builds. The installer must carry neither tag. This catches the plain case: a tag written
next to `go build` on one line. It does not catch a `run: |` block that puts the
tag on its own line, or GOFLAGS, or a script that adds it - and it is not meant
to. The guarantee is the artifact check in the same job, which reads the bytes
that would ship and fails unless they carry the normal-enabled stamp and neither exceptional stamp.

The manual calls build is the one job allowed to carry a tag. It is named here,
so allowing it is a decision written down rather than a hole in a pattern.
"""

import pathlib
import re
import sys

MANUAL_CALLS_JOB = "calls-build"
WORKFLOW = pathlib.Path(__file__).resolve().parent.parent / ".github" / "workflows" / "build.yml"
JOB = re.compile(r"^  ([a-z0-9][a-z0-9-]*):\s*$")
BUILD = re.compile(r"\bgo build\b.*(?:^|\s)-tags\b")


def jobs(text):
    """Every job in the workflow, as its name and the lines it owns."""
    found, current, lines = {}, None, []
    for line in text.splitlines():
        match = JOB.match(line)
        if match:
            if current:
                found[current] = lines
            current, lines = match.group(1), [line]
            continue
        if current:
            lines.append(line)
    if current:
        found[current] = lines
    return found


def main():
    text = WORKFLOW.read_text(encoding="utf-8")
    problems = []
    for name, lines in jobs(text).items():
        if name == MANUAL_CALLS_JOB:
            continue
        for line in lines:
            stripped = line.strip()
            if stripped.startswith("#") or "check-release-build-tags" in stripped:
                continue
            if BUILD.search(stripped):
                problems.append("{job}: {line}".format(job=name, line=stripped))
    if problems:
        for problem in problems:
            print("a build that ships carries build tags - " + problem, file=sys.stderr)
        return 1
    print("no build that ships writes -tags next to go build (tripwire only; the artifact check is the guarantee)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
