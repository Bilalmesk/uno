#!/usr/bin/env python3
"""Exercise only the exact selection receipt validator with dummy returned values."""
import ast
import contextlib
import io
import pathlib
import sys
from types import SimpleNamespace
path=pathlib.Path("test/windows/desktop-policy-proof/policy_probe.py")
source=path.read_text()
fn=next(n for n in ast.parse(source).body if isinstance(n,ast.FunctionDef) and n.name=="selection_in_shipped_engine")
fragment=ast.get_source_segment(source,fn)
assert fragment
def require(value,why):
    if not value: raise AssertionError(why)
namespace={"require":require}
exec(compile(fragment,str(path),"exec"),namespace)
exercise=namespace["selection_in_shipped_engine"]
valid={"control":"none","closed":"auto","open":"text","storyClosed":"auto","storyOpen":"auto"}
cases=[("valid",valid,None),("missing-notes",{k:v for k,v in valid.items() if k!="open"},"ReleaseNotes"),("null-notes",{**valid,"open":None},"ReleaseNotes"),("empty-caption",{**valid,"storyOpen":""},"StoryCaption"),("unknown-caption",{**valid,"storyOpen":"potato"},"StoryCaption"),("none-notes",{**valid,"open":"none"},"ReleaseNotes"),("bad-control",{**valid,"control":"text"},"ChromeControl")]
failures=[]
for label,read,bad in cases:
    out=io.StringIO();results={};accepted=True;reason=""
    try:
        with contextlib.redirect_stdout(out):
            exercise(SimpleNamespace(cdp=SimpleNamespace(js=lambda _:read)),results)
    except AssertionError as e:
        accepted=False;reason=str(e)
    log=out.getvalue()
    correct=(accepted if bad is None else not accepted)
    if bad in ("ReleaseNotes","StoryCaption"):
        correct=correct and f"W07 {bad}Selectable 0" in log and f"W07 {bad}Selectable 1" not in log
    if bad is None:
        correct=correct and results.get("notes_open")=="text" and results.get("caption_open")=="auto" and "W07 ReleaseNotesSelectable 1" in log and "W07 StoryCaptionSelectable 1" in log
    print(("PASS " if correct else "FAIL ")+label+" accepted="+str(accepted)+" reason="+reason+" result="+str(results)+" markers="+repr(log))
    if not correct: failures.append(label)
print(f"Summary: {len(cases)-len(failures)}/{len(cases)} pass")
sys.exit(bool(failures))
