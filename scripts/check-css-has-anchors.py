#!/usr/bin/env python3
"""A tripwire for expensive `:has()`, not a measurement of it.

`:has()` makes the engine look through a subtree, so its cost follows the size of
the subtree, not the size of the rule. Measured on a 10,000-message chat with 250
rows in the DOM, one rule anchored on `.chat-pane` - the ancestor of the whole
message list - spent about 45 of the 66 ms of style recalculation a scroll costs,
while every rule anchored on a single row added a millisecond or two. The rule
that did it read perfectly well; nothing in the repo would have caught it.

So this check sorts `:has()` by what it is anchored on, and fails on the shape
that is expensive by construction:

  fail    a `:has()` on a container that holds the message list, with an argument
          that reaches below that container's own children
  warn    the same anchor with an argument that only looks at direct children
  budget  a `:has()` anchored on a per-row selector; the budget is the number in
          the tree today, so the rule is "do not add another without saying why"

A `/* has-cost: <reason> */` comment directly above the rule silences the fail
tier. The reason is for the next person, and the self-test proves the check still
fails when the marker is missing, so a check that has stopped detecting anything
cannot pass here either.

It is a `:has()` check and not a cost check. "No `:has()`" is not the same as
"cheap": a selector with three `:not()` and a `:focus-within` is a different
thing for the engine to evaluate than two plain `:focus-within` rules, and a
selector that is expensive for a reason this file does not model will pass. A
green run here says the tree has no `:has()` in the shapes that have cost us
before. It does not say a selector is cheap, and it is not a measurement of
anything. The measurement is `test/ui/css-recalc-cost.js`.

What it cannot do: it does not know what a container actually holds, so the
anchor list below is curated rather than derived, and a rule that is expensive
for some other reason will pass. It also cannot tell whether a `:has()` matches
200 rows or none, which is why the row tier is a budget and not a verdict. When a
change touches the message list and the answer matters, measure it: the recalc
counter harness in `test/ui/css-recalc-cost.js` reports what the engine actually
spent over a scroll, and that is the number to trust.

It reads the `.css` files the page ships. A `:has()` written into an inline
`<style>` block or into a shadow root is not seen.

Usage: check-css-has-anchors.py [--root DIR] [--self-test]
"""

import argparse
import pathlib
import re
import sys

# Containers that hold the message list. A :has() here is asked on every style
# invalidation while the list is on screen.
CONTAINERS = (".chat-pane", ".messages", "#messages", ".chat-list", "#sidebar",
              ".sidebar", ".app", "body", "html")

# Selectors that match once per message row (or per conversation row in the
# list). A :has() here costs per row in the DOM, on every invalidation.
ROWS = (".msg", ".bubble", ".row")

# The number of row-anchored :has() selector parts in the tree when this check
# landed (21 across 19 rules, counted per part: a rule with two row selectors is
# two). Lower it as rules are replaced; raising it needs a reason in the commit.
ROW_BUDGET = 21

MARKER = "has-cost:"

# A :has() argument that only looks at direct children: "> .x", "> .x, > .y".
DIRECT_CHILD = re.compile(r"^\s*>\s*[^ >+~,]+\s*$")

CSS_FILES = "*.css"


def strip_comments(text):
    """The text with every comment replaced by spaces, so offsets are kept."""
    out = list(text)
    i = 0
    while True:
        start = text.find("/*", i)
        if start == -1:
            break
        end = text.find("*/", start + 2)
        if end == -1:
            end = len(text) - 2
        for k in range(start, min(end + 2, len(text))):
            if out[k] != "\n":
                out[k] = " "
        i = end + 2
    return "".join(out)


def line_of(text, index):
    return text.count("\n", 0, index) + 1


def rules(text):
    """Yield (start, selector) for every style rule, nested ones included.

    At-rule blocks are entered rather than skipped, because a `:has()` inside
    `@media` or `@supports` costs exactly the same as one outside it.
    """
    clean = strip_comments(text)
    i = 0
    n = len(clean)
    while i < n:
        brace = clean.find("{", i)
        if brace == -1:
            break
        selector = text[i:brace]
        depth = 0
        k = brace
        while k < n:
            if clean[k] == "{":
                depth += 1
            elif clean[k] == "}":
                depth -= 1
                if depth == 0:
                    break
            k += 1
        body = clean[brace + 1:k]
        head = selector.strip()
        if head.startswith("@"):
            # A block at-rule: walk its body for rules. A statement at-rule has
            # no braces of its own and never reaches here.
            yield from rules_in(text, brace + 1, k)
        else:
            yield i, selector
        i = k + 1


def rules_in(text, start, end):
    """Rules inside an at-rule's body, with the same shape as rules()."""
    clean = strip_comments(text)
    i = start
    while i < end:
        brace = clean.find("{", i)
        if brace == -1 or brace >= end:
            break
        selector = text[i:brace]
        depth = 0
        k = brace
        while k < end:
            if clean[k] == "{":
                depth += 1
            elif clean[k] == "}":
                depth -= 1
                if depth == 0:
                    break
            k += 1
        if selector.strip().startswith("@"):
            yield from rules_in(text, brace + 1, k)
        else:
            yield i, selector
        i = k + 1


def marked(head):
    """Whether the comment directly above the rule carries the marker.

    `head` is the text from the start of the file to the rule's opening brace, so
    the last comment in it is the one that sits directly above the selector.
    """
    close = head.rfind("*/")
    if close == -1:
        return False
    open_ = head.rfind("/*", 0, close)
    if open_ == -1:
        return False
    return MARKER in head[open_:close]


def split_selector(selector):
    """Split a selector list on its top-level commas only.

    A comma inside :is(), :not() or an attribute belongs to that argument, not to
    the list: counting `.bubble:has(.shot) > :is(.sender, .quote)` as two rules
    would inflate the row budget and report the same rule twice.
    """
    parts, depth, start = [], 0, 0
    for i, ch in enumerate(selector):
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
        elif ch == "," and depth == 0:
            parts.append(selector[start:i])
            start = i + 1
    parts.append(selector[start:])
    return [x for x in parts if x.strip()]


def bare(part):
    """The selector without the comments that were written above it."""
    trimmed = part
    while True:
        close = trimmed.find("*/")
        if close == -1:
            return trimmed.strip()
        opened = trimmed.rfind("/*", 0, close)
        if opened == -1 or trimmed[:opened].strip():
            return trimmed.strip()
        trimmed = trimmed[close + 2:]

def subject(part):
    """The compound selector that decides which element the rule styles.

    For `.msg > .bubble:has(> .quote)` that is `.bubble`; for
    `.chat-pane:has(> .messages > .bot-intro) > .composer` it is `.chat-pane`,
    the element the :has() is asked about, not the one it styles.
    """
    pieces = [p for p in re.split(r"\s*[>+~]\s*|\s+", part.strip()) if p]
    for piece in pieces:
        if ":has(" in piece:
            return piece
    return part.strip()


def has_argument(part):
    """The text inside the outermost :has(), for reading the argument shape."""
    start = part.find(":has(")
    if start == -1:
        return ""
    depth = 0
    i = start + 4
    while i < len(part):
        if part[i] == "(":
            depth += 1
        elif part[i] == ")":
            depth -= 1
            if depth == 0:
                return part[start + 5:i]
        i += 1
    return part[start + 5:]


def anchor_of(part):
    subj = subject(part)
    for token in CONTAINERS:
        if token in subj:
            return "container"
    for token in ROWS:
        if token in subj:
            return "row"
    return "other"


def check(root):
    """Every problem the tree has. Returns (failures, warnings, row_count)."""
    failures, warnings = [], []
    row_count = 0
    for path in sorted(pathlib.Path(root).glob("web/static/" + CSS_FILES)):
        text = path.read_text(encoding="utf-8")
        for start, selector in rules(text):
            if ":has(" not in strip_comments(selector):
                continue
            for part in split_selector(selector):
                if ":has(" not in part:
                    continue
                anchor = anchor_of(part)
                where = f"{path.name}:{line_of(text, start)}"
                shown = " ".join(bare(part).split())[:120]
                if anchor == "container":
                    if marked(text[:text.find("{", start)]):
                        continue
                    argument = has_argument(part)
                    if DIRECT_CHILD.match(argument):
                        warnings.append(f"{where} asks a container for its direct children: {shown}")
                    else:
                        failures.append(
                            f"{where} asks a container to search its subtree on every invalidation: {shown}")
                elif anchor == "row":
                    row_count += 1
    if row_count > ROW_BUDGET:
        failures.append(
            f"{row_count} row-anchored :has() rules, budget {ROW_BUDGET}: "
            "each one is checked against every row in the DOM on every invalidation")
    return failures, warnings, row_count


def mutations(text):
    """Trees with one fault each, to prove the check still detects them."""
    yield "a container asked to search its subtree", text + (
        '\n.chat-pane:has(> .messages > .probe) > .composer { display: none; }\n')
    yield "a container asked to search its subtree, through a descendant", text + (
        '\n#messages:has(.probe) { color: red; }\n')
    yield "the same rule with its marker", text + (
        '\n/* has-cost: probe */\n.chat-pane:has(> .messages > .probe) > .composer { display: none; }\n')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", default=".")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()

    if args.self_test:
        failures, warnings, rows = check(args.root)
        if failures:
            print("the check fails on the tree it ships with:")
            for problem in failures:
                print(f"  {problem}")
            return 1
        print(f"ok   the shipped tree: {rows} row-anchored rules, budget {ROW_BUDGET}")
        for warning in warnings:
            print(f"ok   noted: {warning}")

        bad = 0
        # A fault in one file must be caught in that file.
        target = pathlib.Path(args.root) / "web/static/app.css"
        if not target.exists():
            print(f"FAIL no {target}: the self-test has nothing to mutate")
            return 1
        original = target.read_text(encoding="utf-8")
        for name, mutated in mutations(original):
            if mutated == original:
                print(f"FAIL {name}: the mutation changed nothing, so it proves nothing")
                bad += 1
                continue
            target.write_text(mutated, encoding="utf-8")
            try:
                found, _, _ = check(args.root)
            finally:
                target.write_text(original, encoding="utf-8")
            if "with its marker" in name:
                if found:
                    print(f"FAIL {name}: a marked rule was still reported: {found[0]}")
                    bad += 1
                else:
                    print(f"ok   {name} -> passed, as a marked rule must")
            else:
                if not found:
                    print(f"FAIL {name}: the check passed a tree with that fault")
                    bad += 1
                else:
                    print(f"ok   {name} -> {found[0]}")
        # The row budget must bite when one more is added.
        target.write_text(original + "\n" + "\n".join(
            f".msg.probe-{i}:has(> .probe) {{ color: red; }}" for i in range(ROW_BUDGET + 1)),
            encoding="utf-8")
        try:
            found, _, rows = check(args.root)
        finally:
            target.write_text(original, encoding="utf-8")
        if not any("budget" in problem for problem in found):
            print("FAIL the row budget: adding rules past it was not reported")
            bad += 1
        else:
            print(f"ok   the row budget -> {rows} rules against a budget of {ROW_BUDGET}")
        return 1 if bad else 0

    failures, warnings, rows = check(args.root)
    for warning in warnings:
        print(f"css has-anchors: noted: {warning}")
    for problem in failures:
        print(f"css has-anchors: {problem}")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
