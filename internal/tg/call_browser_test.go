package tg

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"runtime"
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
		if runtime.GOOS == "linux" && os.Getenv("GITHUB_ACTIONS") == "true" {
			t.Fatalf("cannot exercise the browser media connection on the hosted runner: %v", err)
		}
		t.Skip("google-chrome is not installed")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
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
	cmd := exec.CommandContext(ctx, chrome, "--headless", "--no-first-run", "--disable-background-networking",
		"--user-data-dir="+t.TempDir(), "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
		"--disable-dev-shm-usage", "--no-sandbox", server.URL)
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
		if message != "ok" {
			t.Fatal(message)
		}
	case err := <-done:
		t.Fatalf("Chrome stopped before media was received (%v) %s", err, output.String())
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
