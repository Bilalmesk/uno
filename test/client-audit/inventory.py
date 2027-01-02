"""Index control references without distributing upstream source or executing it.

Every file's bytes are read once, hashed as a git blob and compared with the
blob id the tree reports. A mismatch means the working tree is not the revision
that was asked for - a stale sparse checkout, a dirty file, a symlink that was
followed - and it fails rather than producing a listing of something else.
"""
import collections
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess

# A hit is a lead for review, not evidence of a capability or its absence.
REFERENCE = re.compile(
    r"(?:\btr::|\bStrings\.|\bCustomResource\s+|\bAyuSettings::|\bktr::)([A-Za-z_]\w{1,100})"
    r"""|\b(?:lang|i18n|t|_i18n|LangKey)\(\s*['"]([A-Za-z_][\w .:/-]{1,100})['"]"""
    r"""|\b(?:langKey|textLangKey|i18nKey|labelKey|captionKey|id)\s*[:=]\s*['"]([a-zA-Z_][\w./-]{1,100})['"]"""
    r"|\b(?:x:Name|AutomationProperties\.AutomationId|AutomationProperties\.Name)"
    r'\s*=\s*"([A-Za-z_]\w{1,100})"'
    r'|(?:\.id|\bsetObjectName)\s*(?:=\s*u?"|\(u?")([A-Za-z_][\w/.-]{1,100})"'
)
GESTURE = re.compile(
    r"\b(?:mouseDoubleClickEvent|mousePressEvent|mouseReleaseEvent|keyPressEvent|"
    r"keyReleaseEvent|wheelEvent|contextMenuEvent|dragEnterEvent|dropEvent|"
    r"DoubleTapped|RightTapped|KeyboardAccelerators|KeyDown|KeyUp|PointerPressed|"
    r"PointerReleased|PointerWheelChanged|Holding|ManipulationCompleted|"
    r"onDoubleClick|onContextMenu|onKeyDown|onKeyUp|onSwipe|onTouchStart|"
    r"dblclick|contextmenu|pointerdown|pointerup|keydown|keyup|touchstart|touchend)\b"
)
SOURCE = frozenset((
    "cpp h hpp cc c cs xaml mm m qml swift kt java js ts css html rs go "
    "tsx jsx mjs cjs scss less sass py sh ps1 cmake glsl wgsl jinja vbs rc vb iss"
).split())


def index():
    root = Path("reference")
    output = Path("inventory")
    output.mkdir(exist_ok=True)
    meta = dict(repository=os.environ["PROJECT"], revision=os.environ["REVISION"])
    totals = collections.Counter()
    keys = collections.Counter()
    # Include zero-hit files and skip gitlinks and symlinks. Comparing the
    # tracked set to the workspace makes a missing sparse path a hard error.
    tree = subprocess.check_output(["git", "-C", str(root), "ls-tree", "-rz", "HEAD"])
    with (output / "files.jsonl").open("w", encoding="utf-8") as files, \
            (output / "references.jsonl").open("w", encoding="utf-8") as refs:
        for entry in tree.split(b"\0"):
            if not entry:
                continue
            attrs, raw_name = entry.split(b"\t", 1)
            mode, kind, blob = attrs.decode().split()
            name = os.fsdecode(raw_name)
            if kind != "blob" or mode == "120000" or Path(name).suffix[1:] not in SOURCE:
                continue
            source = root / name
            if not source.resolve().is_relative_to(root.resolve()) or source.is_symlink():
                raise ValueError(name)
            raw = source.read_bytes()
            # The tree says which blob this file should be. Hashing what was
            # actually read is what turns that claim into a checked one.
            digest = hashlib.sha1(b"blob %d\0" % len(raw) + raw).hexdigest()
            if digest != blob:
                raise ValueError(f"{name}: read bytes are {digest}, the tree says {blob}")
            encoding = "utf-16" if raw.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
            text = raw.decode(encoding, errors="replace")
            replacements = text.count("\ufffd")
            lines = hits = 0
            for lines, line in enumerate(text.splitlines(), 1):
                symbols = {m.group(m.lastindex) for m in REFERENCE.finditer(line)}
                symbols.update(GESTURE.findall(line))
                for key in sorted(symbols):
                    keys[key] += 1
                    hits += 1
                    print(json.dumps([name, lines, key]), file=refs)
            totals.update(files=1, lines=lines, references=hits, replacements=replacements)
            print(json.dumps([name, blob, lines, hits, replacements]), file=files)
    if not totals["files"] or not keys:
        raise ValueError("Empty client index")
    meta.update(totals, identifiers=len(keys))
    print(json.dumps(meta, sort_keys=True))
    (output / "summary.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    (output / "identifiers.json").write_text(json.dumps(keys, sort_keys=True) + "\n", encoding="utf-8")


if __name__ == "__main__":
    index()
