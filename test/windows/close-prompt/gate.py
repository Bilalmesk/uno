#!/usr/bin/env python3
"""Select the native close probe and identify the exact tree it will test."""
import os
import re
import subprocess
import sys
from pathlib import Path

SHA = re.compile(r"[0-9a-f]{40}")
CLOSE_FILES = {
    ".github/workflows/build.yml",
    # The upgrade fixture and the synthetic core drive a real install on a
    # Windows runner, and audit.py already refuses to let either change under a
    # close probe. A push that touches only one of them used to select neither
    # the probe nor the audit, which is the one case where the frozen files
    # could move with nothing looking.
    "test/pipe/stub/main.go",
    "test/windows/setup-upgrade.ps1",
    "web/static/app.css",
    "web/static/app.js",
    "web/static/index.html",
}
CLOSE_PREFIXES = ("shell/", "test/windows/close-prompt/", "web/static/window-close.")


def valid_sha(value):
    return bool(SHA.fullmatch(value)) and value != "0" * 40


def close_paths(paths):
    return [name for name in paths if name in CLOSE_FILES or name.startswith(CLOSE_PREFIXES)]


def gate(event, expected, *, before="", pr_base="", pr_head="", cwd=None):
    def git(*args):
        return subprocess.run(["git", *args], cwd=cwd, check=True, stdout=subprocess.PIPE).stdout

    if not valid_sha(expected):
        raise ValueError("The event did not provide an exact candidate SHA")
    commit, tree, *parents = git("show", "-s", "--format=%H %T %P", "HEAD").decode("ascii").split()
    if commit != expected:
        raise ValueError("The checkout is not the event's exact candidate")
    if event == "pull_request":
        if not (valid_sha(pr_base) and valid_sha(pr_head) and len(parents) == 2 and parents[1] == pr_head):
            raise ValueError("The candidate is not the proposed merge of the event's base and head")
        # GitHub writes the test merge against the base branch as it stands when
        # the merge ref is cut, which can be later than the base the event
        # carried: on a busy main the two differ and this refused a merge that
        # was exactly right, leaving the probe with no result file at all. A
        # first parent that descends from the event's base is the same question
        # asked of a slightly newer base, and that first parent is the tree the
        # probe actually tested, so the diff and the audit use it.
        if parents[0] != pr_base:
            descendant = subprocess.run(
                ["git", "merge-base", "--is-ancestor", pr_base, parents[0]], cwd=cwd,
            )
            if descendant.returncode != 0:
                raise ValueError("The candidate's base does not descend from the event's base")
        base = parents[0]
    elif event == "push":
        if not valid_sha(before):
            raise ValueError("The main push did not provide an exact previous SHA")
        subprocess.run(["git", "merge-base", "--is-ancestor", before, commit], cwd=cwd, check=True)
        base = before
    else:
        raise ValueError("Not a pull request or a main push")

    changes = git("diff", "--name-only", "--no-renames", "-z", base, commit, "--")
    paths = close_paths(changes.decode("utf-8", errors="replace").rstrip("\0").split("\0"))
    return base, commit, tree, paths


def main():
    try:
        base, candidate, tree, paths = gate(
            os.getenv("GITHUB_EVENT_NAME", ""), os.getenv("GITHUB_SHA", ""),
            before=os.getenv("UNO_CLOSE_PUSH_BEFORE", ""),
            pr_base=os.getenv("UNO_CLOSE_PR_BASE", ""),
            pr_head=os.getenv("UNO_CLOSE_PR_HEAD", ""),
        )
    except (subprocess.CalledProcessError, ValueError) as error:
        print(f"Windows close probe preflight: {error}", file=sys.stderr)
        return 1

    event_base = os.getenv("UNO_CLOSE_PR_BASE", "") if os.getenv("GITHUB_EVENT_NAME") == "pull_request" else ""
    moved = f" event_base={event_base} (the merge was cut against a newer base)" if event_base and event_base != base else ""
    print(f"Windows close probe: base={base} candidate={candidate} tree={tree}{moved}")
    if paths:
        for path in paths:
            print(f"Close path: {path!r}")
    else:
        print("No changed close path: native probe not executed.")
    with Path(os.environ["GITHUB_OUTPUT"]).open("a", encoding="utf-8") as out:
        # `base` is the commit the diff and the audit are taken against, which is
        # the merge's own first parent and may be newer than the event's base.
        print(f"base={base}\ncandidate={candidate}\ntree={tree}\nchanged={'true' if paths else 'false'}", file=out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
