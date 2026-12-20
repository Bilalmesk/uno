#!/usr/bin/env python3
"""Report version drift before tagging a Windows release. Python 3.11+."""
import argparse
from pathlib import Path
import re
import sys
import tomllib
import xml.etree.ElementTree as ET


def check(root, version):
    errors = []

    def read(path):
        return (root / path).read_text(encoding="utf-8")

    def expect(label, found, expected=version):
        if found != expected:
            errors.append(f"{label}: expected {expected!r}, found {found!r}")

    def go_value(path, pattern):
        matches = re.findall(pattern, read(path), re.MULTILINE)
        expect(path, matches[0] if len(matches) == 1 else matches)

    def wix_value(path, tag, attr, expected=version):
        elements = list(ET.fromstring(read(path)).iterfind(f".//{{*}}{tag}"))
        values = [el.get(attr) for el in elements]
        expect(f"{path} {tag}.{attr}", values[0] if len(values) == 1 else values, expected)

    go_value("internal/server/server.go", r'^\s*Version\s*=\s*"([^"]+)"')
    go_value("internal/tg/manager.go", r'^\s*AppVersion:\s*"([^"]+)"')
    expect("shell/Cargo.toml", tomllib.loads(read("shell/Cargo.toml"))["package"].get("version"))
    packages = tomllib.loads(read("shell/Cargo.lock"))["package"]
    locked = [p.get("version") for p in packages if p.get("name") == "uno-shell"]
    expect("shell/Cargo.lock uno-shell", locked[0] if len(locked) == 1 else locked)
    wix_value("packaging/uno.wxs", "Package", "Version")
    # The downgrade guard compares against the package's own version, so it is a
    # copy of the version like the rest of these. A bump that misses it leaves
    # the guard refusing a legitimate reinstall of the current build and missing
    # a real downgrade from the next one.
    wix_value("packaging/uno.wxs", "UpgradeVersion", "Minimum")
    wix_value("packaging/bundle.wxs", "Bundle", "Version")
    wix_value("packaging/bundle.wxs", "MsiPackage", "SourceFile", fr"dist\uno-{version}-x64.msi")

    workflow = ".github/workflows/build.yml"
    for stem, suffix in (("uno-", "-x64.msi"), ("Uno-Setup-", ".exe")):
        pattern = r"dist[/\\]" + stem + r"([0-9]+\.[0-9]+\.[0-9]+)" + re.escape(suffix)
        versions = re.findall(pattern, read(workflow))
        if not versions:
            errors.append(f"{workflow}: no versioned {stem} artifacts found")
        for found in dict.fromkeys(versions):
            expect(f"{workflow} {stem}{found}{suffix}", found)

    notes = f"releases/v{version}.md"
    if not (root / notes).is_file():
        errors.append(f"{notes}: missing")
    if f"../{notes}" not in "\n".join(read("docs/PARITY.md").splitlines()[:15]):
        errors.append(f"docs/PARITY.md: header does not link to {notes}")
    return errors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("version", help="expected version, for example 0.1.68")
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1],
                        help="checkout to inspect; defaults to this script's repository")
    args = parser.parse_args()
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", args.version):
        parser.error("version must be MAJOR.MINOR.PATCH")
    try:
        errors = check(args.root, args.version)
    except (OSError, UnicodeError, ValueError, KeyError, ET.ParseError) as exc:
        print(f"Could not read release inputs: {exc}", file=sys.stderr)
        return 1
    if errors:
        print("\n".join(errors), file=sys.stderr)
        return 1
    print(f"Windows release inputs agree on {args.version}. No build or publication performed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
