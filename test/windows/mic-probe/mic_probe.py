#!/usr/bin/env python3
"""Does the microphone actually work in the built shell?

The browser harnesses fake capture, so they say nothing about whether WebView2
lets the page have a device at all. This launches the probe build of the shell
on a Windows runner with a synthetic microphone, drives the real page through
the debugger, and records for real.

What it proves: in this shell, with this build's permission handling, WebView2
grants the microphone to our page and a recording produces audio.

What it cannot prove: that a real microphone on a real machine works (the device
is synthetic), or that a note reaches Telegram (that needs an account).

It must also fail on a build where the answer is known to be no - the head
before the permission handler existed. Green alone is consistent with a probe
that cannot fail, so the negative control is part of the evidence, not a bonus.

The device is faked and the decision is not: --use-fake-device-for-media-stream
supplies the audio, and --use-fake-ui-for-media-stream is deliberately absent
because it answers the permission inside the runtime rather than through the
host's handler, which is the thing under test.
"""

import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "close-prompt"))

import verify as close_verify  # noqa: E402  the launch and CDP machinery, already proven

require = close_verify.require
sha = close_verify.sha

# The recording is short because a runner has no listener and nothing is being
# listened to: what matters is that bytes arrive, not how many.
RECORD_MS = 900

# How long a permission request may go unanswered before the probe calls it a
# hang. The page itself bounds it, because a promise that never settles cannot be
# told apart from a slow one by anything outside the page.
GRANT_TIMEOUT_MS = 15000

# Everything the page is asked, in one expression, so the answer is one object
# rather than four round trips that can disagree with each other.
PROBE_JS = """
(async () => {
  const started = performance.now();
  const answer = {audio_inputs: null, bytes: 0, error: null, tracks_stopped: false};
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    answer.audio_inputs = devices.filter(d => d.kind === 'audioinput').length;
    // A build with no permission handler never settles this promise: nothing
    // answers the request, so there is no grant and no refusal, only a wait.
    // Without a bound inside the page that wait outlives every bound outside it,
    // and the probe reports a harness fault instead of the fact it found. A
    // timeout here is an answer - the permission was never answered.
    const bound = (promise, ms, message) => Promise.race([
      promise,
      new Promise((_, reject) => setTimeout(() => {
        const error = new Error(message);
        error.name = 'TimeoutError';
        reject(error);
      }, ms)),
    ]);
    const stream = await bound(navigator.mediaDevices.getUserMedia({audio: true}), %d,
      'the permission was never answered');
    const chunks = [];
    const recorder = new MediaRecorder(stream);
    recorder.ondataavailable = event => { if (event.data && event.data.size) chunks.push(event.data); };
    recorder.start();
    await new Promise(resolve => setTimeout(resolve, %d));
    await new Promise(resolve => { recorder.onstop = resolve; recorder.stop(); });
    const blob = new Blob(chunks, {type: recorder.mimeType || 'audio/webm'});
    answer.bytes = await new Promise(resolve => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.byteLength);
      reader.onerror = () => resolve(0);
      reader.readAsArrayBuffer(blob);
    });
    stream.getTracks().forEach(track => track.stop());
    answer.tracks_stopped = true;
  } catch (error) {
    answer.error = (error && error.name ? error.name : 'Error') + ': ' + (error && error.message ? error.message : '');
  }
  answer.elapsed_ms = Math.round(performance.now() - started);
  return answer;
})()
""" % (RECORD_MS, GRANT_TIMEOUT_MS)


def record_launch(results, app, fixture):
    """What the fixture chose and what the runtime was told, side by side."""
    results["fixture_port"] = app.port
    children = fixture.LAST_WEBVIEW2 or []
    results["runtime_debug_ports"] = sorted({
        match.group(1)
        for line in children
        for match in [re.search(r"--remote-debugging-port=(\d+)", line)] if match
    })
    results["runtime_user_data_dirs"] = sorted({
        match.group(1)
        for line in children
        for match in [re.search(r'--user-data-dir="([^"]+)"', line)] if match
    })


def mask_token(line):
    """The page URL carries the IPC token; it is not evidence, it is a secret."""
    # Only a query parameter called t is the token. Matching a bare "t=" masked
    # the debugger port, because "remote-debugging-port=55179" ends with it.
    return re.sub(r"([?&]t=)[0-9a-fA-F]+", r"\1<masked>", line)


def evaluate(cdp):
    """Run the probe and return its answer, waiting for the promise to settle."""
    # Twenty-five seconds: a cold getUserMedia on a loaded runner waits for the
    # runtime to bring up its capture stack, and the recording itself is 900 ms.
    reply = cdp.call("Runtime.evaluate", expression=PROBE_JS, returnByValue=True,
                     awaitPromise=True, timeout=25)
    # Runtime.evaluate answers with an envelope, and reading the answer out of the
    # wrong level of it is how the first run reported "no audio input" for a page
    # that had just recorded 7170 bytes. The value is the value.
    value = (reply.get("result") or {}).get("value")
    require(isinstance(value, dict), "the page answered with something that is not an object")
    return value


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--root", required=True, type=Path, help="Uno source root with test/pipe/stub")
    p.add_argument("--shell", required=True, type=Path, help="probe build of uno-shell.exe")
    p.add_argument("--shell-sha", required=True, help="source commit the shell was built from")
    p.add_argument("--out", required=True, type=Path)
    p.add_argument("--expect", choices=("audio", "no-audio"), default="audio",
                   help="audio: the microphone must work. no-audio: the negative control, "
                        "run against a build whose answer is known to be no")
    p.add_argument("--execute", action="store_true")
    a = p.parse_args()
    if not a.execute:
        print("refusing to launch a shell without --execute", file=sys.stderr)
        return 2

    a.out.mkdir(parents=True, exist_ok=True)
    results = {"shell_source": a.shell_sha, "shell_exe_sha256": sha(a.shell), "expect": a.expect}

    win = close_verify.Win()
    with tempfile.TemporaryDirectory(prefix="uno-mic-probe-", ignore_cleanup_errors=True) as folder:
        work = Path(folder)
        stub = work / "synthetic-core.exe"
        build_env = os.environ.copy()
        build_env.update(GOPROXY="off", GOSUMDB="off", GOTOOLCHAIN="local")
        subprocess.run(["go", "build", "-trimpath", "-o", str(stub), "./test/pipe/stub"],
                       cwd=a.root, env=build_env, timeout=180, check=True)

        # One directory per run. Sharing it between the build and the control
        # meant the second launch found the first run's WebView2 profile still
        # there, never opened a target, and the control failed as "the page could
        # not be asked" - a harness fault wearing the costume of a result.
        app = close_verify.App(win, work / ("mic-" + a.expect), a.shell, stub)
        # Before start(): the fixture builds its environment there, and the
        # synthetic microphone has to be in it from the first launch.
        app.env["UNO_DEV_PROBE_MEDIA"] = "1"
        answer = None
        try:
            app.start()
            started = time.monotonic()
            answer = evaluate(app.cdp)
            results["observed_ms"] = int((time.monotonic() - started) * 1000)
            results["answer"] = answer
            # What the shell actually asked WebView2 for, from its own log. The
            # claim and the evidence cannot drift apart if the artifact carries
            # the arguments the run was given rather than the arguments the job
            # meant to give it.
            try:
                log_text = app.log.read_text(encoding="utf-8", errors="replace")
            except OSError:
                log_text = ""
            results["browser_arguments"] = next(
                (line.strip() for line in log_text.splitlines() if "probe: asked WebView2" in line), "")
        except Exception as exc:
            # The failure text can carry a URL, and the URL carries the IPC
            # token, so only the type is recorded.
            # The message, not only the type: the fixture's own waits raise
            # TimeoutError for three different reasons ("synthetic core PID not
            # recorded", "main Uno window absent", "real WebView2 CDP fixture
            # target did not start") and the message is the one that says which.
            results["failure"] = type(exc).__name__
            results["failure_detail"] = mask_token(str(exc))
            # The shell's own log is the only witness when the page never comes
            # up, and it dies with the temporary directory. Keep the last lines,
            # with the token-bearing URL masked, so "the page could not be asked"
            # can be told apart from "the shell exited" and from "the runtime
            # never started".
            try:
                tail = app.log.read_text(encoding="utf-8", errors="replace").splitlines()[-40:]
            except OSError:
                tail = []
            results["shell_log_tail"] = [mask_token(line) for line in tail]
            # The connect record, when the failure was a connect: which bound was
            # used, and what the platform said was listening at the moment it
            # expired. "Nothing listening" and "listening just after the bound"
            # are different faults, and only one of them is a reason to wait
            # longer.
            results["connect_attempts"] = list(getattr(app.cdp, "connect_attempts", []) or [])
            if app.port:
                results["listener_at_failure"] = close_verify.listeners(app.port)
            results["shell_exited"] = app.proc.poll() if app.proc is not None else None
        finally:
            # Recorded on every path, not only the successful one: a run that
            # could not ask the page is exactly the run where the ports and the
            # folders are the evidence.
            record_launch(results, app, close_verify)
            app.cleanup()

    # What the run means, in the words of the thing being asked. A recording
    # that produced no bytes is not the same fault as a permission that was
    # refused, and neither is the same as a device that never appeared, so each
    # gets its own sentence rather than one "the probe failed".
    verdict, detail, code = judge(a.expect, answer)
    results["verdict"], results["detail"] = verdict, detail
    # Named, so a reader does not have to parse the sentence to find out whether
    # the control failed for a reason about audio or about the harness.
    results["control_failure" if a.expect == "no-audio" else "outcome"] = code
    (a.out / "mic-probe.json").write_text(json.dumps(results, indent=2), encoding="utf-8")
    print(f"mic probe: {verdict} - {detail}")
    return 0 if verdict == "PASS" else 1


def judge(expect, answer):
    """Return (verdict, detail, code).

    The code is the part a reader or a grep can use without reading prose.
    For the control it names why the build could not record, and the four
    answers mean different things: `permission_denied` would mean the handler
    broke, `no_device` would mean the synthetic device never reached the shell,
    `hung` is a request that neither succeeded nor failed, and `harness` means
    the page could not be asked at all - try again, nothing was learned.
    """
    if answer is None:
        return "FAIL", "the page could not be asked: the debugger or the document never came up", "harness"
    error = answer.get("error") or ""
    if expect == "no-audio":
        if answer.get("bytes", 0) > 0:
            return ("FAIL",
                    "a build with no permission handling recorded audio, so the probe cannot tell the difference",
                    "recorded_anyway")
        if not error:
            return "FAIL", "no audio and no error: the request neither succeeded nor failed, which is a hang", "hung"
        return "PASS", f"the negative control could not record: {error}", code_for(error)
    if error:
        return "FAIL", f"the microphone was refused in the shell: {error}", code_for(error)
    if answer.get("audio_inputs", 0) < 1:
        return "FAIL", "no audio input was listed, so the synthetic device never reached the page", "no_device"
    if answer.get("bytes", 0) <= 0:
        return "FAIL", "the recording produced no bytes, so capture started and delivered nothing", "no_bytes"
    if not answer.get("tracks_stopped"):
        return "FAIL", "the microphone was not released after the recording", "not_released"
    return "PASS", f"recorded {answer['bytes']} bytes from a listed input and released it", "recorded"


def code_for(error):
    if error.startswith("TimeoutError"):
        return "hung"
    if error.startswith("NotAllowedError") or error.startswith("SecurityError"):
        return "permission_denied"
    if error.startswith("NotFoundError") or error.startswith("OverconstrainedError"):
        return "no_device"
    if error.startswith("NotReadableError") or error.startswith("AbortError"):
        return "device_unavailable"
    return "harness"


if __name__ == "__main__":
    sys.exit(main())
