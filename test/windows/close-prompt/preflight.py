"""The close probe's start-up process check, with a bounded retry.

verify.py refuses to run while another Uno process owns the fixed singleton
names, so the check launches Windows PowerShell and asks it for the process
list. On a loaded Windows runner that launch alone can take longer than the
check itself: the first attempt at this on pull request 217 raised
TimeoutExpired after 8 seconds, before any of the eleven cases ran, and turned
a slow runner into a red gate on a change that never touched the close path.

The check is now attempted a bounded number of times and fails closed with a
message that says what happened when it never answers. A check that answers
with a non-zero code is not retried: an existing Uno process is a fact about
the session, not a slow runner, and retrying it would only delay the refusal.
"""
from __future__ import annotations

import subprocess
import time

ATTEMPTS = 3
PER_ATTEMPT_SECONDS = 8.0
PAUSE_SECONDS = 1.0


def check(run, attempts=ATTEMPTS, timeout=PER_ATTEMPT_SECONDS, pause=PAUSE_SECONDS, sleep=time.sleep):
    """Return the completed check, retrying only a check that did not answer.

    run(timeout) is expected to return a completed process or to raise
    subprocess.TimeoutExpired. The caller still decides what a non-zero exit
    code means.
    """
    unanswered = 0
    for attempt in range(1, attempts + 1):
        try:
            return run(timeout)
        except subprocess.TimeoutExpired:
            unanswered = attempt
            if attempt < attempts:
                sleep(pause)
    raise AssertionError(
        "the process check did not answer within %gs on any of %d attempts; "
        "a runner that slow cannot host a trustworthy close probe"
        % (timeout, unanswered)
    )
