package tg

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Exercise Chromium's actual codec negotiation with the core. Chrome for
// Linux is preinstalled on the hosted runner. No Telegram session, device or
// browser profile is used, and only synthetic audio and video leave the page.
func TestCallBrowserMedia(t *testing.T) {
	chrome, err := exec.LookPath("google-chrome")
	if err != nil {
		// The browser comes from the runner image and nothing in the workflow
		// installs it, so a missing browser means the image changed. That is not a
		// failure of the media path, and a test should not be the thing that
		// reports it.
		t.Skipf("the browser media connection was not exercised: %v", err)
	}
	// Chrome starts its audio and dbus services before it negotiates anything. On
	// a runner VM with no sound card and no session bus it retries both first, and
	// that retry is where a slow run spends its time. A null PCM and a bus of its
	// own keep the startup out of the measurement.
	alsa := filepath.Join(t.TempDir(), "asound.conf")
	if err := os.WriteFile(alsa, []byte("pcm.!default {\n\ttype null\n}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	// The page does two round trips in sequence, and each one may poll 100 times
	// at 100ms for inbound media before it gives up, so the page alone can spend
	// 20s of this budget on a machine that is merely slow, and Chrome's start adds
	// more. The same test has finished in 1.85s, 15.61s and 30.09s on the same job
	// definition, so the bound sits well clear of that range: if it expires, the
	// machine stalled rather than the media path being broken.
	const bound = 2 * time.Minute
	ctx, cancel := context.WithTimeout(t.Context(), bound)
	defer cancel()
	result := make(chan string, 1)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		io.WriteString(w, callBrowserPage)
	})
	mux.HandleFunc("POST /answer", func(w http.ResponseWriter, r *http.Request) {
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
	args := []string{"--headless", "--no-first-run", "--disable-background-networking",
		"--user-data-dir=" + t.TempDir(), "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
		"--disable-dev-shm-usage", "--no-sandbox", server.URL}
	browser := chrome
	if bus, err := exec.LookPath("dbus-run-session"); err == nil {
		browser = bus
		args = append([]string{"--", chrome}, args...)
	}
	cmd := exec.CommandContext(ctx, browser, args...)
	cmd.Env = append(os.Environ(), "ALSA_CONFIG_PATH="+alsa)
	var output strings.Builder
	cmd.Stderr = &output
	cmd.WaitDelay = 2 * time.Second
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	select {
	case message := <-result:
		cancel()
		<-done
		// Printed on success as well, so the next green run says whether the
		// dbus and ALSA lines are ambient on this image or only appear when the
		// run is slow.
		t.Logf("the browser said %q; its stderr was %s", message, output.String())
		if message != "ok" {
			t.Fatal(message)
		}
	case err := <-done:
		// CommandContext stops the browser when the bound expires, so this branch
		// sees a killed process in that case too. Saying which of the two happened
		// is the difference between a red that reads as a broken media path and one
		// that reads as a machine that stalled.
		if ctx.Err() != nil {
			t.Fatalf("media did not arrive within %s and the browser was stopped at the bound (%v) %s", bound, err, output.String())
		}
		t.Fatalf("Chrome exited before media was received (%v) %s", err, output.String())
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
