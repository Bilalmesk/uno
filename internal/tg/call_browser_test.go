package tg

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// Exercise Chromium's actual codec negotiation with the core. Chrome for
// Linux is preinstalled on the hosted runner. No Telegram session, device or
// browser profile is used, and only synthetic audio and video leave the page.
func TestCallBrowserMedia(t *testing.T) {
	chrome, err := exec.LookPath("google-chrome")
	if err != nil {
		// On the hosted Linux runner this test is the gate that proves the call
		// path negotiates real codecs with a real browser. The browser comes from
		// the image and nothing in the workflow installs it, so its absence there
		// is a lost gate: it has to fail rather than pass quietly. Everywhere else
		// the browser is optional and the test skips with the reason.
		if hostedLinux() {
			t.Fatalf("cannot exercise the browser media connection on the hosted runner: %v", err)
		}
		t.Skipf("the browser media connection was not exercised: %v", err)
	}
	// A null PCM stops Chrome's audio service retrying a sound card that is not
	// there. Whether that retry is what made one run slow is not known: the
	// 30.09s red proves the deadline expired, not what filled it, and Chrome's
	// stderr is only printed when the test fails, so no green run could say.
	alsa := filepath.Join(t.TempDir(), "asound.conf")
	if err := os.WriteFile(alsa, []byte("pcm.!default {\n\ttype null\n}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	// The page does two round trips in sequence and each may poll 100 times at
	// 100ms for inbound media, so the page alone can spend 20s of this budget
	// before Chrome's start is counted. The same test has finished in 1.85s,
	// 15.61s and 30.09s on this job definition, so the bound sits well clear of
	// that range: a red here should mean the machine stalled, not that the media
	// path broke, and the message says which bound it hit.
	const bound = 2 * time.Minute
	ctx, cancel := context.WithTimeout(t.Context(), bound)
	defer cancel()
	start := time.Now()
	var offers atomic.Int32
	result := make(chan string, 1)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		io.WriteString(w, callBrowserPage)
	})
	mux.HandleFunc("POST /answer", func(w http.ResponseWriter, r *http.Request) {
		offers.Add(1)
		offer, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 65536))
		if err != nil {
			http.Error(w, "invalid offer", 400)
			return
		}
		life, stop := context.WithCancel(ctx)
		media, sdp, err := newCallMedia(life, stop, string(offer), r.URL.Query().Has("video"))
		if err != nil {
			stop()
			http.Error(w, err.Error(), 400)
			return
		}
		media.outAudio.Store(media.audio)
		media.outVideo.Store(media.video)
		go func() { <-life.Done(); media.pc.Close() }()
		io.WriteString(w, sdp)
	})
	mux.HandleFunc("POST /result", func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(io.LimitReader(r.Body, 500))
		select {
		case result <- string(body):
		default:
		}
	})
	server := httptest.NewServer(mux)
	defer server.Close()
	// A fresh profile and fake devices make a permission prompt unnecessary.
	cmd := exec.CommandContext(ctx, chrome, "--headless", "--no-first-run", "--disable-background-networking",
		"--user-data-dir="+t.TempDir(), "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
		"--disable-dev-shm-usage", "--no-sandbox", server.URL)
	// Chromium's own way of saying there is no session bus, so it stops trying to
	// autolaunch one. No wrapper process between the test and the browser: a
	// wrapper would be the only thing the stop reached.
	cmd.Env = append(os.Environ(), "ALSA_CONFIG_PATH="+alsa, "DBUS_SESSION_BUS_ADDRESS=disabled:")
	var output strings.Builder
	cmd.Stderr = &output
	cmd.WaitDelay = 2 * time.Second
	startBrowserGroup(cmd)
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	// The browser's exit is signalled by closing a channel, not by sending an
	// error: a clean exit sends a nil, and a nil read out of a channel cannot be
	// told apart from "nothing has happened yet", so a collector waiting on the
	// value would wait for an exit that has already happened.
	exited := make(chan struct{})
	var waitErr error
	go func() {
		waitErr = cmd.Wait()
		close(exited)
	}()
	// Both channels can be ready at once - a result and the browser's exit, or a
	// result and the deadline - and a bare select would let the runtime decide
	// which one the test sees. The same run could then pass or fail on scheduling
	// alone, which is the flakiness this test exists to remove, moved one level up
	// into the test. So the facts are collected first and the verdict is computed
	// from them rather than from which case happened to fire. A result is read
	// once and kept, never consumed by a branch that then ignores it.
	var (
		message       string
		gotResult     bool
		browserExited bool
	)
	// The collector carries a bound of its own, so a fault in it reports itself
	// instead of hanging the package until go test's own timeout kills the job.
	guard := time.After(bound + 30*time.Second)
	for !gotResult && !browserExited {
		select {
		case message = <-result:
			gotResult = true
		case <-exited:
			browserExited = true
		case <-guard:
			t.Fatalf("the result collector did not settle within %s of the %s bound", bound+30*time.Second, bound)
		}
	}
	if !gotResult {
		// A result can be in flight when the browser exits, so the failure path
		// waits briefly for one. This cannot turn a timeout into a pass: the
		// deadline check below still decides.
		select {
		case message = <-result:
			gotResult = true
		case <-time.After(250 * time.Millisecond):
		}
	}
	elapsed := time.Since(start).Round(time.Millisecond)
	// The context is the admission, and it is read before the test cancels
	// anything of its own: a result that arrives after the bound expired was
	// produced by a run that had already failed it, and reading it as a pass would
	// turn a timeout into a green.
	ctxErr := ctx.Err()
	if !browserExited {
		cancel()
		// Waiting for the exit is bounded too: the sweep below must not be the
		// thing that discovers the browser never stopped.
		select {
		case <-exited:
			browserExited = true
		case <-time.After(10 * time.Second):
			t.Fatalf("the browser did not stop within 10s of the test asking it to (waited %s, %d offers)",
				elapsed, offers.Load())
		}
	}
	// Whatever the browser started goes with it. The group is the one this test
	// created, so this reaches nothing else.
	if survived, checked := stopBrowserGroup(cmd.Process.Pid); checked && survived {
		t.Fatalf("a process the browser started outlived it (group %d) %s", cmd.Process.Pid, output.String())
	}
	switch {
	case gotResult && message != "ok":
		t.Fatalf("%s", message)
	case gotResult && ctxErr != nil:
		t.Fatalf("the browser answered %q after the context had already ended (%v), which is not a pass (waited %s, %d offers) %s",
			message, ctxErr, elapsed, offers.Load(), output.String())
	case gotResult:
		// Logged on success as well, so the next green run says whether the dbus
		// and ALSA lines are ambient on this image or only appear when a run is
		// slow. Without this the question cannot be answered from a green log.
		t.Logf("the browser said %q after %s with %d offers; its stderr was %s",
			message, elapsed, offers.Load(), output.String())
	case errors.Is(ctxErr, context.DeadlineExceeded):
		t.Fatalf("media did not arrive within %s (waited %s, %d offers) and the browser was stopped at the bound (%v) %s",
			bound, elapsed, offers.Load(), waitErr, output.String())
	case ctxErr != nil:
		t.Fatalf("the browser was stopped by the test before media was received (waited %s, %d offers) (%v) %s",
			elapsed, offers.Load(), waitErr, output.String())
	default:
		t.Fatalf("Chrome exited before media was received (waited %s, %d offers) (%v) %s",
			elapsed, offers.Load(), waitErr, output.String())
	}
}

// hostedLinux reports whether this is the hosted Linux runner, where the browser
// media coverage is a precondition of the call path rather than an optional
// extra. It is a function so the gate can be tested without a runner.
func hostedLinux() bool {
	return runtime.GOOS == "linux" && os.Getenv("GITHUB_ACTIONS") == "true"
}

// TestTheHostedMediaGateFailsClosed proves the gate instead of assuming it. The
// media test is run again in a child process with no browser on PATH and
// GITHUB_ACTIONS set, which is the hosted runner's shape, and the child has to
// fail with the gate's own message. A gate that quietly skipped would look
// identical to a passing run in every log we keep.
func TestTheHostedMediaGateFailsClosed(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("the fail-closed gate is the hosted Linux gate")
	}
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(self, "-test.run=^TestCallBrowserMedia$", "-test.v")
	cmd.Env = append(os.Environ(), "GITHUB_ACTIONS=true", "PATH="+t.TempDir())
	out, err := cmd.CombinedOutput()
	if err == nil {
		t.Fatalf("TestCallBrowserMedia passed with no browser on PATH on a hosted runner, so the gate does not fail closed: %s", out)
	}
	if !strings.Contains(string(out), "cannot exercise the browser media connection on the hosted runner") {
		t.Fatalf("the child failed for a reason other than the gate (%v): %s", err, out)
	}
}

const callBrowserPage = `<!DOCTYPE html><body><script>
async function roundTrip(video) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video });
  const pc = new RTCPeerConnection({ iceServers: [] });
  const player = document.createElement('video');
  player.autoplay = player.muted = true;
  document.body.append(player);
  const incoming = new MediaStream();
  player.srcObject = incoming;
  pc.ontrack = e => { incoming.addTrack(e.track); player.play().catch(() => {}); };
  try {
    for (const track of stream.getTracks()) pc.addTrack(track, stream);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    const answer = await fetch(video ? '/answer?video' : '/answer', {method:'POST', body:offer.sdp});
    if (!answer.ok) throw new Error(await answer.text());
    await pc.setRemoteDescription({ type:'answer', sdp:await answer.text() });
    for (let i=0; i<100; i++) {
      const packets = [...(await pc.getStats()).values()].filter(r => r.type === 'inbound-rtp');
      if (packets.some(r => r.kind === 'audio' && r.packetsReceived > 5) &&
          (!video || packets.some(r => r.kind === 'video' && r.framesDecoded > 0))) return;
      await new Promise(resolve => setTimeout(resolve,100));
    }
    throw new Error('No media returned (' + pc.connectionState + ', video=' + video + ')');
  } finally {
    stream.getTracks().forEach(t => t.stop());
    player.remove();
    pc.close();
  }
}
roundTrip(false).then(() => roundTrip(true)).then(() => 'ok', String)
  .then(body => fetch('/result', {method:'POST', body}));
</script>`
