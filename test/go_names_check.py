"""Flag duplicate names in Go source: a type or func declared twice in a package,
and a field declared twice inside one struct.

Neither needs a compiler to find, and both reached CI twice because the check
lived in someone's head. Run it on the files a refresh touches, or on the whole
tree: `python3 test/go_names_check.py internal/`.
"""
import re
import sys
from pathlib import Path

DECL = re.compile(r"^(type|func)\s+(?:\(([^)]*)\)\s*)?([A-Za-z_][A-Za-z0-9_]*)")


def struct_fields(lines, start):
    """Yield the field names of the struct whose body begins after `start`."""
    depth = 0
    names = []
    for line in lines[start:]:
        stripped = line.split("//")[0].strip()
        if "{" in stripped:
            depth += stripped.count("{")
        if depth >= 1 and stripped and not stripped.startswith(("}", "//", "/*", "*")):
            field = stripped.split()
            if field and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", field[0]) and not field[0] in {"struct", "interface"}:
                names.append(field[0])
        if "}" in stripped:
            depth -= stripped.count("}")
            if depth <= 0:
                break
    return names


def check_file(path):
    problems = []
    lines = path.read_text().splitlines()
    for i, line in enumerate(lines):
        if re.match(r"^type\s+\w+\s+struct\s*\{", line):
            seen = {}
            for name in struct_fields(lines, i):
                if name in seen:
                    problems.append(f"{path}:{i + 1}: field {name!r} declared twice in the struct at line {i + 1}")
                seen[name] = True
    return problems


def check_package(directory):
    problems = []
    seen = {}
    for path in sorted(Path(directory).glob("*.go")):
        text = path.read_text().splitlines()
        for i, line in enumerate(text):
            match = DECL.match(line)
            if match:
                kind, receiver, name = match.group(1), (match.group(2) or "").strip(), match.group(3)
                # A method is scoped to its receiver, so two types may each have
                # one called Run. Only a repeat on the same receiver is a clash.
                owner = receiver.split()[-1].lstrip("*") if receiver else ""
                key = (kind, owner, name)
                if key in seen and seen[key][0] != path:
                    problems.append(f"{path}:{i + 1}: {name!r} already declared in {seen[key][0]}:{seen[key][1]}")
                seen.setdefault(key, (path, i + 1))
        problems.extend(check_file(path))
    return problems


def main(argv):
    targets = [Path(arg) for arg in argv[1:]] or [Path("internal")]
    problems = []
    for target in targets:
        if target.is_dir():
            problems.extend(check_package(target))
        elif target.suffix == ".go":
            problems.extend(check_file(target))
    for problem in problems:
        print(problem)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
