#!/usr/bin/env python3
"""A tripwire for the desktop policy, not a proof that the keys are off.

The browser keys and the engine's right-click menu are turned off per webview,
by two settings calls on the CoreWebView2 that the shell creates. Both settings
belong to that object: they survive reloads and navigation inside the app, and
they do not survive a new webview, which arrives with the defaults. So the thing
that matters is how many webviews are created and whether the one that is
created gets the policy.

What a person would actually meet: the window is up while the page is starting
to load, so a key pressed in that first moment could reach the engine before the
switches land. This check pins the switches and the order the policy is installed
in; it does not close that moment. Two attempts to close it were made and both
broke a probe on the installed build - loading the page after the policy (the
app came up with no page: "the page never reached the shell with its token") and
creating the window hidden and showing it afterwards (the close-confirmation
probe failed case 03-themed-title-quit). So the moment is documented rather than
fixed, and re-trying either of those two is not the next step: the Windows
keystroke test is what would close it.

It also cannot see a reordering that moves the policy into a different function
called late, or a navigation that happens somewhere the text does not show.

Usage: check-desktop-policy.py [--root DIR] [--source PATH]
       check-desktop-policy.py --self-test
"""

import argparse
import pathlib
import re
import sys

CONSTRUCT = re.compile(r"WebViewBuilder::new\(\)")
BUILD = re.compile(r"\.build\(&window\)")
POLICY_CALL = re.compile(r"^\s*install_desktop_policy\(&webview\);\s*$", re.M)
SHOWN = re.compile(r"set_visible\(true\)")
LOAD = re.compile(r"\.load_url\(")
SWITCHES = [
    ("the context menu", "SetAreDefaultContextMenusEnabled", re.compile(r"SetAreDefaultContextMenusEnabled\(false\)")),
    ("the browser keys", "SetAreBrowserAcceleratorKeysEnabled", re.compile(r"SetAreBrowserAcceleratorKeysEnabled\(false\)")),
]
CFG = re.compile(r"^\s*#\[cfg\(")


def line_of(text, index):
    return text.count("\n", 0, index) + 1


def inside_cfg(text, index):
    """Whether the line at index sits under a #[cfg( ... )] attribute.

    A switch behind a feature is a switch that may not be there, which reads in
    the source as if it were always applied.
    """
    start = text.rfind("\n", 0, index) + 1
    before = text[:start].splitlines()
    for line in reversed(before[-3:]):
        if CFG.match(line):
            return True
    return False


def check(source):
    """Every reason the desktop policy is not in force. Empty means it is."""
    problems = []
    constructions = list(CONSTRUCT.finditer(source))
    if len(constructions) != 1:
        where = ", ".join(str(line_of(source, m.start())) for m in constructions) or "none"
        problems.append(
            f"{len(constructions)} places build a webview (line {where}): a new one arrives with the browser keys on"
        )

    builds = list(BUILD.finditer(source))
    if not builds:
        problems.append("no webview build found: this check does not know where the policy belongs")
        return problems
    build = builds[0]

    calls = list(POLICY_CALL.finditer(source))
    if not calls:
        problems.append("the desktop policy is never installed on the webview that is built")
    elif len(calls) > 1:
        problems.append(f"the desktop policy is installed {len(calls)} times")
    else:
        call = calls[0]
        if call.start() < build.start():
            problems.append("the desktop policy is installed before the webview exists")
        shown = SHOWN.search(source, build.end())
        if shown and call.start() > shown.start():
            problems.append(
                f"the desktop policy is installed at line {line_of(source, call.start())}, "
                f"after the window is shown at line {line_of(source, shown.start())}: a switch set that late does not apply"
            )

    loads = list(LOAD.finditer(source))
    if loads and calls:
        first = loads[0]
        if calls[0].start() > first.start():
            problems.append(
                f"the page is loaded at line {line_of(source, first.start())}, before the policy is installed "
                f"at line {line_of(source, calls[0].start())}"
            )

    for what, call_name, pattern in SWITCHES:
        found = pattern.search(source)
        if not found:
            problems.append(f"{what} is not turned off: {call_name}(false) is missing")
            continue
        if inside_cfg(source, found.start()):
            problems.append(f"{what} switch is behind a #[cfg]: it is only off in some builds")
    return problems


def mutations(source):
    """Text edits that each break one thing the check exists to catch."""
    yield "a second construction site", source.replace(
        "let mut webview_builder = WebViewBuilder::new();",
        "let mut webview_builder = WebViewBuilder::new();\n    let _second = WebViewBuilder::new();",
        1,
    )
    yield "the policy not installed", source.replace("    install_desktop_policy(&webview);\n", "", 1)
    yield "the browser keys left on", source.replace(
        "SetAreBrowserAcceleratorKeysEnabled(false)", "SetAreBrowserAcceleratorKeysEnabled(true)", 1
    )
    yield "the context menu left on", source.replace(
        "SetAreDefaultContextMenusEnabled(false)", "SetAreDefaultContextMenusEnabled(true)", 1
    )
    yield "the policy installed after the window is shown", re.sub(
        r"(set_visible\(true\);)", r"\1\n    install_desktop_policy(&webview);", source, count=1
    ).replace("    install_desktop_policy(&webview);\n", "", 1)
    yield "the keys switch behind a cfg", source.replace(
        "        if let Err(err) = third.SetAreBrowserAcceleratorKeysEnabled(false) {",
        '        #[cfg(feature = "browser-keys")]\n        if let Err(err) = third.SetAreBrowserAcceleratorKeysEnabled(false) {',
        1,
    )


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", default=".")
    parser.add_argument("--source", default="shell/src/main.rs")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    path = pathlib.Path(args.root) / args.source
    source = path.read_text(encoding="utf-8")

    if args.self_test:
        problems = check(source)
        if problems:
            print("the check fails on the tree it ships with:")
            for problem in problems:
                print(f"  {problem}")
            return 1
        bad = 0
        for name, mutated in mutations(source):
            if mutated == source:
                print(f"FAIL {name}: the mutation changed nothing, so it proves nothing")
                bad += 1
                continue
            found = check(mutated)
            if not found:
                print(f"FAIL {name}: the check passed a source with that fault")
                bad += 1
            else:
                print(f"ok   {name} -> {found[0]}")
        return 1 if bad else 0

    problems = check(source)
    for problem in problems:
        print(f"desktop policy: {problem}")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
