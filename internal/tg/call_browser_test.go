package tg

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

// How long each part of the exchange gets. They are separate numbers because a
// failure has to say which part ran out. One 30-second bound used to cover
// Chrome's cold start and both media round trips, and when it expired the only
// thing the test could report was that Chrome had stopped - which reads as a
// crash and told whoever was looking at it nothing about what actually ran out.
// Under the race detector, on a runner that is also building other packages,
// the browser alone can take a large part of that budget before the first frame
// is encoded.
const (
	callBrowserStart = 45 * time.Second
	callBrowserPhase = 25 * time.Second
)

// callBrowserLog records the boundaries the page crossed, in order and against
// the moment Chrome was started, so a failure names the last one instead of
// reporting an absence - and so a passing run says how the budget was spent.
// Whether the browser start or the media exchange is the variable part cannot be
// settled from a total: a run that passes in 12 s and one that is killed at 30 s
// have the same total and different shapes.
type callBrowserLog struct {
	mu     sync.Mutex
	t0     time.Time
	events []string
}

func (l *callBrowserLog) add(event string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	at := time.Duration(0)
	if !l.t0.IsZero() {
		at = time.Since(l.t0)
	}
	l.events = append(l.events, fmt.Sprintf("+%.2fs %s", at.Seconds(), event))
}

func (l *callBrowserLog) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.events) == 0 {
		return "the page reported nothing at all, so it never started"
	}
	return strings.Join(l.events, "; ")
}

// The end of the browser's own output: the useful line is the last one, and a
// whole stderr dump buries it.
func callBrowserTail(output string) string {
	output = strings.TrimSpace(output)
	if output == "" {
		return "nothing on stderr"
	}
	if len(output) > 800 {
		output = "..." + output[len(output)-800:]
	}
	return output
}

// Exercise Chromium's actual codec negotiation with the core. Chrome for
// Linux is preinstalled on the hosted runner. No Telegram session, device or
// browser profile is used, and only synthetic audio and video leave the page.
func TestCallBrowserMedia(t *testing.T) {
	chrome, err := exec.LookPath("google-chrome")
	if err != nil {
		if runtime.GOOS == "linux" && os.Getenv("GITHUB_ACTIONS") == "true" {
			t.Fatalf("cannot exercise the browser media connection on the hosted runner: %v", err)
		}
		t.Skip("google-chrome is not installed")
	}
	budget := callBrowserStart + 2*callBrowserPhase
	ctx, cancel := context.WithTimeout(t.Context(), budget)
	defer cancel()
	log := &callBrowserLog{}
	result := make(chan string, 1)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		io.WriteString(w, callBrowserPage)
	})
	mux.HandleFunc("POST /progress", func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(io.LimitReader(r.Body, 300))
		log.add(string(body))
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("POST /answer", func(w http.ResponseWriter, r *http.Request) {
		offer, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 65536))
		if err != nil {
			log.add("the offer could not be read: " + err.Error())
			http.Error(w, "invalid offer", 400)
			return
		}
		phase := "audio"
		if r.URL.Query().Has("video") {
			phase = "video"
		}
		life, stop := context.WithCancel(ctx)
		media, sdp, err := newCallMedia(life, stop, string(offer), r.URL.Query().Has("video"))
		if err != nil {
			stop()
			log.add("the core refused the " + phase + " offer: " + err.Error())
			http.Error(w, err.Error(), 400)
			return
		}
		log.add("the core answered the " + phase + " offer")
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
	// The autoplay policy is pinned too: a muted player may be started without a
	// gesture, and a runner that decides otherwise would stall the receive side
	// for a reason that has nothing to do with the media path.
	cmd := exec.CommandContext(ctx, chrome, "--headless", "--no-first-run", "--disable-background-networking",
		"--user-data-dir="+t.TempDir(), "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
		"--autoplay-policy=no-user-gesture-required",
		"--disable-dev-shm-usage", "--no-sandbox", server.URL)
	var output strings.Builder
	cmd.Stderr = &output
	cmd.WaitDelay = 2 * time.Second
	log.t0 = time.Now()
	if err := cmd.Start(); err != nil {
		t.Fatalf("Chrome would not start: %v", err)
	}
	log.add("Chrome started, waiting for the page")
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	select {
	case message := <-result:
		elapsed := time.Since(log.t0)
		cancel()
		<-done
		if message != "ok" {
			t.Fatalf("the browser media round trip failed after %.2fs: %s (boundaries: %s)", elapsed.Seconds(), message, log.String())
		}
		// Printed on every green run, so the next person reading a kill knows
		// what a normal run costs and which part of it moved.
		t.Logf("browser media round trip passed in %.2fs; boundaries: %s", elapsed.Seconds(), log.String())
	case err := <-done:
		elapsed := time.Since(log.t0)
		cancel()
		// Chrome is gone and the page never sent a result. Which of these three
		// it is decides who has to look at it, so the message says which one.
		// The old message called all three "Chrome stopped", which is why two
		// runs that failed for different reasons read the same.
		switch {
		case errors.Is(ctx.Err(), context.DeadlineExceeded):
			t.Fatalf("this test's own %s budget expired after %.2fs, and it then stopped Chrome (%v). The media exchange had not finished; the boundaries below say which part was slow. Boundaries: %s. Browser stderr: %s",
				budget, elapsed.Seconds(), err, log.String(), callBrowserTail(output.String()))
		case ctx.Err() != nil:
			t.Fatalf("the test's parent context was cancelled after %.2fs (%v), which is the package being stopped from outside - the shard or go test's own timeout - and not this test's %s deadline. Boundaries: %s. Browser stderr: %s",
				elapsed.Seconds(), ctx.Err(), budget, log.String(), callBrowserTail(output.String()))
		default:
			t.Fatalf("Chrome exited on its own after %.2fs (%v) while this test's budget was still open, so this is a browser fault rather than a slow run. Boundaries: %s. Browser stderr: %s",
				elapsed.Seconds(), err, log.String(), callBrowserTail(output.String()))
		}
	}
}

const callBrowserPage = `<!DOCTYPE html><body><script>
const report = detail => fetch('/progress', {method:'POST', body: detail}).catch(() => {});
// A short description of where the connection actually is, so "no media" comes
// with numbers instead of an absence.
async function snapshot(pc) {
  const rows = [...(await pc.getStats()).values()];
  const inbound = rows.filter(r => r.type === 'inbound-rtp')
    .map(r => r.kind + ': packets=' + (r.packetsReceived || 0) + ' frames=' + (r.framesDecoded || 0));
  const pair = rows.find(r => r.type === 'candidate-pair' && r.state === 'succeeded');
  return 'connection=' + pc.connectionState + ' ice=' + pc.iceConnectionState +
    ' transport=' + (pair ? 'succeeded' : 'none') +
    ' inbound=[' + (inbound.join(', ') || 'none') + ']';
}
async function roundTrip(video) {
  const phase = video ? 'video' : 'audio';
  report(phase + ': starting');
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
    report(phase + ': offer sent');
    const answer = await fetch(video ? '/answer?video' : '/answer', {method:'POST', body:offer.sdp});
    if (!answer.ok) throw new Error(phase + ': the core refused the offer: ' + (await answer.text()));
    await pc.setRemoteDescription({ type:'answer', sdp:await answer.text() });
    for (let i=0; i<250; i++) {
      const packets = [...(await pc.getStats()).values()].filter(r => r.type === 'inbound-rtp');
      if (packets.some(r => r.kind === 'audio' && r.packetsReceived > 5) &&
          (!video || packets.some(r => r.kind === 'video' && r.framesDecoded > 0))) {
        report(phase + ': media received');
        return;
      }
      await new Promise(resolve => setTimeout(resolve,100));
    }
    throw new Error(phase + ': no media returned inside the page polling window (' + await snapshot(pc) + ', video=' + video + ')');
  } finally {
    stream.getTracks().forEach(t => t.stop());
    player.remove();
    pc.close();
  }
}
report('page: script started');
roundTrip(false).then(() => roundTrip(true)).then(() => 'ok', String)
  .then(body => { report('page: finished'); return fetch('/result', {method:'POST', body}); });
</script>`
