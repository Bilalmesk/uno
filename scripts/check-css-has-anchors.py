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

# The lexical correction counts two already-shipped row selector parts the
# original parser missed: .msg:has(> .bubble > .cinema-photo) and
# .msg .bubble.media:has(> .cinema-photo .shot.shaped). No new CSS is allowed
# by this recalibration. #750 removed one measured row rule; the current
# shipped tree has 22. Count per selector part, lower as rules are replaced.
ROW_BUDGET = 22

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
        head = clean[i:brace].strip()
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
        if clean[i:brace].strip().startswith("@"):
            yield from rules_in(text, brace + 1, k)
        else:
            yield i, selector
        i = k + 1


def marked(selector):
    """Only the final comment immediately preceding this rule can opt it out."""
    comments = re.match(r"\s*(?:(/\*.*?\*/)\s*)+", selector, re.S)
    return bool(comments and MARKER in comments.group(1))


def selector_tokens(text):
    """Yield unescaped positions outside strings/attributes, with paren depth.

    This is intentionally a limited lexical tripwire, not a CSS parser. Keep
    functional selector arguments intact when splitting top-level compounds.
    """
    depth = brackets = 0
    quote = None
    escape = False
    for i, ch in enumerate(text):
        if escape:
            escape = False
            continue
        if ch == "\\":
            escape = True
            continue
        if quote:
            if ch == quote:
                quote = None
            continue
        if ch in "\"'":
            quote = ch
            continue
        if ch == "[":
            brackets += 1
            continue
        if ch == "]":
            brackets -= 1
            continue
        if brackets:
            continue
        yield i, ch, depth
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1


def split_at_top(text, delimiter):
    parts, start = [], 0
    for i, ch, depth in selector_tokens(text):
        if depth == 0 and delimiter(ch):
            parts.append(text[start:i])
            start = i + 1
    parts.append(text[start:])
    return [x.strip() for x in parts if x.strip()]


def split_selector(selector):
    return split_at_top(selector, lambda ch: ch == ",")


def compounds(part):
    return split_at_top(part, lambda ch: ch.isspace() or ch in ">+~")


def has_ranges(part):
    """Every actual :has() in a compound, including chained/nested ones."""
    tokens = list(selector_tokens(part))
    for i, ch, depth in tokens:
        if ch != ":" or part[i:i + 5].lower() != ":has(":
            continue
        # A closing paren is yielded before its depth is decremented.
        end = next((k for k, c, d in tokens if k > i + 4 and c == ")" and d == depth + 1), len(part))
        yield i, min(end + 1, len(part)), part[i + 5:end]


def anchor_of(compound, ranges):
    # Do not classify the contents of a :has() argument as its anchor. Other
    # functional selectors (e.g. :is(.chat-pane, .other)) may select a container.
    anchor = list(compound)
    for start, end, _ in ranges:
        anchor[start:end] = " " * (end - start)
    masked = "".join(anchor)
    visible = [" "] * len(masked)
    for i, ch, _ in selector_tokens(masked):
        visible[i] = ch
    subj = "".join(visible)
    for token in CONTAINERS:
        prefix = r"(?<![\w.#-])" if token in ("body", "html") else ""
        if re.search(prefix + re.escape(token) + r"(?![\w-])", subj):
            return "container"
    for token in ROWS:
        if re.search(re.escape(token) + r"(?![\w-])", subj):
            return "row"
    return "other"


def direct_only(argument):
    parts = split_selector(argument)
    return bool(parts) and all(DIRECT_CHILD.fullmatch(p) and not list(has_ranges(p)) for p in parts)


def check(root):
    """Every problem the tree has. Returns (failures, warnings, row_count)."""
    failures, warnings = [], []
    row_count = 0
    for path in sorted(pathlib.Path(root).glob("web/static/" + CSS_FILES)):
        text = path.read_text(encoding="utf-8")
        for start, selector in rules(text):
            clean = strip_comments(selector)
            if ":has(" not in clean.lower():
                continue
            for part in split_selector(clean):
                row = False
                for compound in compounds(part):
                    ranges = list(has_ranges(compound))
                    if not ranges:
                        continue
                    anchor = anchor_of(compound, ranges)
                    where = f"{path.name}:{line_of(text, start)}"
                    shown = " ".join(part.split())[:120]
                    if anchor == "container":
                        if marked(selector):
                            continue
                        if all(direct_only(arg) for _, _, arg in ranges):
                            warnings.append(f"{where} asks a container for its direct children: {shown}")
                        else:
                            failures.append(
                                f"{where} asks a container to search its subtree on every invalidation: {shown}")
                    elif anchor == "row":
                        row = True
                if row:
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
    yield "a preceding marked rule must not exempt its neighbor", text + (
        '\n/* has-cost: justified first */\n.chat-pane:has(.first) {color:red}\n.chat-pane:has(.second) {color:blue}\n')
    yield "a commented at-rule still contains style rules", text + (
        '\n/* regression */\n@media (min-width:400px) {.chat-pane:has(.probe) {color:red}}\n')
    yield "a direct-child argument cannot hide a later subtree search", text + (
        '\n#messages:has(> .empty):has(.deep) {color:red}\n')
    yield "a functional selector may select a container", text + (
        '\n:is(.chat-pane, .other):has(.probe) {color:red}\n')
    yield "a container class after another class", text + (
        '\n.foo.chat-pane:has(.probe) {color:red}\n')
    yield "a container class before another class", text + (
        '\n.chat-pane.foo:has(.probe) {color:red}\n')
    yield "a direct-child-only positive control", text + (
        '\n#messages:has(> .empty, > .other) {color:red}\n')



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
                found, noted, _ = check(args.root)
            finally:
                target.write_text(original, encoding="utf-8")
            if "with its marker" in name or "positive control" in name:
                if found or ("positive control" in name and not noted):
                    print(f"FAIL {name}: expected no failure and a direct-child warning, got {found}, {noted}")
                    bad += 1
                else:
                    print(f"ok   {name} -> passed, as a permitted rule must")
            else:
                if not found:
                    print(f"FAIL {name}: the check passed a tree with that fault")
                    bad += 1
                else:
                    print(f"ok   {name} -> {found[0]}")
        # An extra row selector must count regardless of compound class order.
        # Inject exactly one more than the current cap (one on this tree).
        for label, shape in (("row class first", ".msg.probe-{}"),
                             ("row class second", ".probe-{}.msg")):
            additions = max(1, ROW_BUDGET - rows + 1)
            target.write_text(original + "\n" + "\n".join(
                shape.format(i) + ":has(> .probe) { color: red; }" for i in range(additions)),
                encoding="utf-8")
            try:
                found, _, count = check(args.root)
            finally:
                target.write_text(original, encoding="utf-8")
            if not any("budget" in problem for problem in found) or count != rows + additions:
                print(f"FAIL {label}: adding {additions} row selectors produced {count}, expected {rows + additions}")
                bad += 1
            else:
                print(f"ok   {label} -> {count} rules against a budget of {ROW_BUDGET}")
        return 1 if bad else 0

    failures, warnings, rows = check(args.root)
    for warning in warnings:
        print(f"css has-anchors: noted: {warning}")
    for problem in failures:
        print(f"css has-anchors: {problem}")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
