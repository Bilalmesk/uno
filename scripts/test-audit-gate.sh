#!/usr/bin/env bash
# Check the release-gate dependency graph, not words in comments or steps.
# Only the workflow's simple job-level needs syntax (scalar or inline list) is
# supported. A change to that syntax fails closed instead of silently guessing.
set -euo pipefail

python3 - "$@" <<'PY'
import argparse
from pathlib import Path
import re
import sys

args = argparse.ArgumentParser(description="Check Uno release-gate dependencies")
args.add_argument("workflow", nargs="?", default=".github/workflows/build.yml")
args.add_argument("--self-test", action="store_true")
options = args.parse_args()
IDENT = r"[A-Za-z0-9_-]+"
REQUIRED = {
    "manifest": ("audit", "protection-bridge"),
    "publish": ("audit", "manifest"),
}


def parse(text):
    jobs, slots = {}, {}
    current = None
    inside = False
    for index, raw in enumerate(text.splitlines()):
        # All supported identifiers are unquoted ASCII. Strip YAML comments
        # before looking for job keys or dependency tokens.
        line = raw.split("#", 1)[0].rstrip()
        if not line:
            continue
        if not line.startswith(" "):
            inside = line == "jobs:"
            current = None
            continue
        if not inside:
            continue
        if re.fullmatch(r"  " + IDENT + ":", line):
            current = line[2:-1]
            if current in jobs:
                raise ValueError("duplicate job: " + current)
            jobs[current] = set()
            continue
        if current is None or re.match(r"^  \S", line):
            raise ValueError("unsupported jobs syntax")
        if re.match(r"^    \S", line) and not re.match(r"^    " + IDENT + r":", line):
            raise ValueError("unsupported job-level key: " + current)
        if line.startswith("    needs:"):
            if current in slots:
                raise ValueError("duplicate needs: " + current)
            slots[current] = index
            value = line[len("    needs:"):].strip()
            if re.fullmatch(IDENT, value):
                tokens = [value]
            elif re.fullmatch(r"\[\s*(?:" + IDENT + r"(?:\s*,\s*" + IDENT + r")*)?\s*\]", value):
                tokens = [token.strip() for token in value[1:-1].split(",") if token.strip()]
            else:
                raise ValueError("unsupported needs syntax: " + current)
            if len(tokens) != len(set(tokens)):
                raise ValueError("duplicate dependency: " + current)
            jobs[current] = set(tokens)
        elif re.match(r"^    needs\s*:", line):
            raise ValueError("unsupported needs key: " + current)
    for name in ("windows", "audit", "protection-bridge", *REQUIRED):
        if name not in jobs:
            raise ValueError("missing job: " + name)
    for job, needs in jobs.items():
        for need in needs:
            if need not in jobs:
                raise ValueError("unknown dependency: " + job + " -> " + need)
    return jobs, slots


def validate(text):
    try:
        jobs, _ = parse(text)
    except ValueError as error:
        return [str(error)]
    errors = []
    if "shell" not in jobs["windows"]:
        errors.append("windows does not require shell")
    for job, needs in REQUIRED.items():
        for need in needs:
            if need not in jobs[job]:
                errors.append(job + " does not require " + need)
    # The build must not wait for audit either directly or through another job.
    def upstream(job, visiting):
        if job in visiting:
            raise ValueError("cyclic dependencies: " + job)
        found = set(jobs[job])
        for need in jobs[job]:
            found.update(upstream(need, visiting | {job}))
        return found
    try:
        if "audit" in upstream("windows", set()):
            errors.append("windows waits for audit")
    except ValueError as error:
        errors.append(str(error))
    return errors


def replace_needs(text, job, dependencies, comment=""):
    jobs, slots = parse(text)
    lines = text.splitlines()
    next_line = "    needs: [" + ", ".join(sorted(dependencies)) + "]" + comment
    if job in slots:
        lines[slots[job]] = next_line
    else:
        index = next(i for i, line in enumerate(lines) if line.rstrip() == "  " + job + ":")
        lines.insert(index + 1, next_line)
    return "\n".join(lines) + "\n"


try:
    workflow = Path(options.workflow).read_text(encoding="utf-8")
except OSError as error:
    print("FAIL:", error, file=sys.stderr)
    sys.exit(1)
failures = validate(workflow)
if failures:
    for failure in failures:
        print("FAIL:", failure, file=sys.stderr)
    sys.exit(1)

if options.self_test:
    jobs, slots = parse(workflow)
    quoted = workflow.splitlines()
    quoted[slots["windows"]] = '    "needs": [shell, audit]'
    mutations = [
        ("quoted windows needs key", "\n".join(quoted), "unsupported job-level key: windows"),
        ("windows missing shell", replace_needs(workflow, "windows", jobs["windows"] - {"shell"}),
         "windows does not require shell"),
        ("windows direct audit", replace_needs(workflow, "windows", jobs["windows"] | {"audit"}),
         "windows waits for audit"),
        ("windows indirect audit", replace_needs(workflow, "shell", jobs["shell"] | {"audit"}),
         "windows waits for audit"),
    ]
    for job, needs in REQUIRED.items():
        for need in needs:
            expected = job + " does not require " + need
            mutations.append((job + " missing " + need,
                              replace_needs(workflow, job, jobs[job] - {need}), expected))
            mutations.append((job + " comment-only " + need,
                              replace_needs(workflow, job, jobs[job] - {need}, " # " + need), expected))
    for label, mutant, expected in mutations:
        if expected not in validate(mutant):
            print("FAIL: self-test missed " + label, file=sys.stderr)
            sys.exit(1)
        print("RED control:", label)
    print("All", len(mutations), "dependency controls rejected.")
print("OK: audit gates manifest and publish; protection bridge gates manifest and publish; windows does not wait for audit")
PY
