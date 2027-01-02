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
// The whole run gets ONE aggregate deadline, built from these two shares, and
// nothing enforces a share on its own: a slow start spends the media phases'
// room and a slow phase spends the start's. The names say share rather than
// limit because that is what they are, and a run that runs out has to be read
// as the sum expiring unless a phase's own timer is what fired.
const (
	callBrowserStartShare = 45 * time.Second
	callBrowserPhase      = 25 * time.Second
)

// errCallBrowserBudget is the cause this test attaches to its own timer, so the
// one deadline it owns can be told apart from a deadline it inherited. Both
// arrive as context.DeadlineExceeded, so the error's kind cannot distinguish
// them and only the cause can.
var errCallBrowserBudget = errors.New("this test's own outer budget expired")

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

// callBrowserStages enforces the phase deadline instead of inferring it from a
// total. A phase that was offered and has not reported its media inside
// callBrowserPhase is a stage that ran out, and the browser is stopped because
// of it - so "the audio phase had no media in 25s" is a fact the run knows
// rather than a guess made from how long the whole thing took.
type callBrowserStages struct {
	mu      sync.Mutex
	waiting map[string]*callBrowserStage
	expired string
}

// callBrowserStage is one phase's single token. Finishing and expiring both
// claim it, under the same lock, and only the claim that arrives first wins -
// so a phase cannot be recorded as finished after its deadline stopped the
// browser, and a deadline cannot be recorded after the media arrived.
type callBrowserStage struct {
	done    chan struct{}
	claimed bool
}

func newCallBrowserStages() *callBrowserStages {
	return &callBrowserStages{waiting: make(map[string]*callBrowserStage)}
}

func (s *callBrowserStages) begin(phase string) <-chan struct{} {
	s.mu.Lock()
	defer s.mu.Unlock()
	stage := &callBrowserStage{done: make(chan struct{})}
	s.waiting[phase] = stage
	return stage.done
}

// finish claims the phase for the media that arrived. It reports false when the
// deadline already claimed it, which is the case the caller must not read as a
// phase that completed.
func (s *callBrowserStages) finish(phase string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	stage, ok := s.waiting[phase]
	if !ok || stage.claimed {
		return false
	}
	stage.claimed = true
	close(stage.done)
	delete(s.waiting, phase)
	return true
}

// expire claims the phase for its deadline. It reports false when the media
// already claimed it, so the browser is not stopped for a phase that completed
// in the same moment its timer fired.
func (s *callBrowserStages) expire(phase string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	stage, ok := s.waiting[phase]
	if !ok || stage.claimed {
		return false
	}
	stage.claimed = true
	close(stage.done)
	delete(s.waiting, phase)
	if s.expired == "" {
		s.expired = phase
	}
	return true
}

func (s *callBrowserStages) expiredPhase() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.expired
}

// Why the browser stopped. The cases have different owners - this test's own
// outer budget is a bound to widen, a phase deadline is a stage that hung, a
// cancelled parent is the shard or go test stopping the package, and Chrome
// leaving on its own is a browser fault - so they are told apart here, in a
// function that can be tested without a browser.
type callBrowserExit int

const (
	callBrowserExitChrome callBrowserExit = iota
	callBrowserExitStage
	callBrowserExitBudget
	callBrowserExitParent
)

func classifyCallBrowserExit(cause, parentErr error, stage string) callBrowserExit {
	switch {
	case stage != "":
		return callBrowserExitStage
	case errors.Is(cause, errCallBrowserBudget):
		return callBrowserExitBudget
	case parentErr != nil:
		return callBrowserExitParent
	default:
		return callBrowserExitChrome
	}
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
	budget := callBrowserStartShare + 2*callBrowserPhase
	// The outer deadline is one number for the whole run, and it is the last
	// thing that stops the browser. Each phase has its own deadline below. The
	// cause is attached here rather than read off the error later: a package
	// deadline expiring sets DeadlineExceeded on the parent and, through it, on
	// this context, so the error alone cannot say whose deadline it was.
	parent := t.Context()
	ctx, cancel := context.WithTimeoutCause(parent, budget, errCallBrowserBudget)
	defer cancel()
	log := &callBrowserLog{}
	stages := newCallBrowserStages()
	result := make(chan string, 1)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		io.WriteString(w, callBrowserPage)
	})
	mux.HandleFunc("POST /progress", func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(io.LimitReader(r.Body, 300))
		line := string(body)
		log.add(line)
		// The page numbers its markers and sends them one at a time, so this
		// list is the order things happened in rather than a set of things that
		// happened. The counter is the page's; the order it arrives in is ours.
		if phase, ok := strings.CutSuffix(line, ": media received"); ok {
			if i := strings.Index(phase, ": "); i >= 0 {
				phase = phase[i+2:]
			}
			stages.finish(phase)
		}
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
		// The phase's own deadline, enforced rather than described: if its media
		// has not arrived inside callBrowserPhase the browser is stopped because
		// of this phase, and the failure below says so.
		finished := stages.begin(phase)
		go func() {
			timer := time.NewTimer(callBrowserPhase)
			defer timer.Stop()
			select {
			case <-timer.C:
				if stages.expire(phase) {
					log.add(phase + ": no media inside its own " + callBrowserPhase.String() + " deadline")
					cancel()
				}
			case <-finished:
			case <-ctx.Done():
			}
		}()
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
		// A phase that already ran out is not a pass, however cheerfully the page
		// reports afterwards: the browser was stopped because that phase had no
		// media, and the result path must not be able to report success for a run
		// whose deadline already ended it.
		expired := stages.expiredPhase()
		cancel()
		<-done
		if expired != "" {
			t.Fatalf("the %s phase received no media inside its own %s deadline, so this test stopped Chrome after %.2fs; the page reported %q afterwards, which is not a pass. Boundaries: %s. Browser stderr: %s",
				expired, callBrowserPhase, elapsed.Seconds(), message, log.String(), callBrowserTail(output.String()))
		}
		if message != "ok" {
			t.Fatalf("the browser media round trip failed after %.2fs: %s (boundaries: %s)", elapsed.Seconds(), message, log.String())
		}
		// Printed on every green run, so the next person reading a kill knows
		// what a normal run costs and which part of it moved.
		t.Logf("browser media round trip passed in %.2fs; boundaries: %s", elapsed.Seconds(), log.String())
	case err := <-done:
		elapsed := time.Since(log.t0)
		// Read both before stopping anything. cancel() below makes the cause and
		// ctx.Err() non-nil for every case, so a Chrome exit that happened while
		// the budget was still open would be reported as a cancellation from
		// outside - the four-way message failing in the one case it exists for.
		cause := context.Cause(ctx)
		parentErr := parent.Err()
		cancel()
		// Chrome is gone and the page never sent a result. Which case it is
		// decides who has to look at it, so the message says which one.
		phase := stages.expiredPhase()
		switch classifyCallBrowserExit(cause, parentErr, phase) {
		case callBrowserExitStage:
			t.Fatalf("the %s phase received no media inside its own %s deadline, so this test stopped Chrome after %.2fs (%v). Boundaries: %s. Browser stderr: %s",
				phase, callBrowserPhase, elapsed.Seconds(), err, log.String(), callBrowserTail(output.String()))
		case callBrowserExitBudget:
			t.Fatalf("this test's own outer %s budget expired after %.2fs, and it then stopped Chrome (%v). No single phase ran out; the whole run did. Boundaries: %s. Browser stderr: %s",
				budget, elapsed.Seconds(), err, log.String(), callBrowserTail(output.String()))
		case callBrowserExitParent:
			t.Fatalf("the test's parent context stopped it after %.2fs (%v), which is a deadline or cancellation from the package - the shard or go test's own timeout - and not this test's %s budget. Boundaries: %s. Browser stderr: %s",
				elapsed.Seconds(), parentErr, budget, log.String(), callBrowserTail(output.String()))
		default:
			t.Fatalf("Chrome exited on its own after %.2fs (%v) while this test's budget was still open, so this is a browser fault rather than a slow run. Boundaries: %s. Browser stderr: %s",
				elapsed.Seconds(), err, log.String(), callBrowserTail(output.String()))
		}
	}
}

// The classifier is the part of the failure message that can be wrong without a
// browser: it decides who has to look at a red. It is a table here so each case
// is settled without a run, including the one that used to be impossible to
// reach - a browser that leaves while the budget is still open.
func TestCallBrowserExitClassification(t *testing.T) {
	for _, tc := range []struct {
		name   string
		cause  error
		parent error
		stage  string
		want   callBrowserExit
	}{
		{"a phase that ran out is the phase's own deadline", context.Canceled, nil, "audio", callBrowserExitStage},
		{"a phase that ran out wins over everything else stopping too", context.Canceled, context.DeadlineExceeded, "video", callBrowserExitStage},
		{"this test's own budget expiring is its own deadline", errCallBrowserBudget, nil, "", callBrowserExitBudget},
		{"a cancelled parent is the package stopping us", context.Canceled, context.Canceled, "", callBrowserExitParent},
		{"Chrome leaving with the budget open is a browser fault", context.Canceled, nil, "", callBrowserExitChrome},
		{"Chrome leaving with everything open is a browser fault", nil, nil, "", callBrowserExitChrome},
	} {
		if got := classifyCallBrowserExit(tc.cause, tc.parent, tc.stage); got != tc.want {
			t.Errorf("%s: classified as %v, want %v", tc.name, got, tc.want)
		}
	}
}

// The pair the table cannot fake. A parent with a real deadline, and this test's
// own context derived from it the way the browser test derives it: when the
// parent's deadline is the one that expires, BOTH the parent and the derived
// context report DeadlineExceeded, so the error kind cannot say whose deadline
// fired and only the cause can. A fabricated pair of errors would test the
// precedence of two values the real code never produces.
func TestCallBrowserExitTellsItsOwnDeadlineFromThePackages(t *testing.T) {
	parent, stopParent := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer stopParent()
	inherited, stopInherited := context.WithTimeoutCause(parent, time.Hour, errCallBrowserBudget)
	defer stopInherited()
	<-inherited.Done()
	if !errors.Is(parent.Err(), context.DeadlineExceeded) {
		t.Fatalf("the parent deadline did not expire: %v", parent.Err())
	}
	if !errors.Is(inherited.Err(), context.DeadlineExceeded) {
		t.Fatalf("a parent deadline did not reach the derived context as DeadlineExceeded, so this case is not the one it claims: %v", inherited.Err())
	}
	if got := classifyCallBrowserExit(context.Cause(inherited), parent.Err(), ""); got != callBrowserExitParent {
		t.Errorf("a parent deadline that expired was classified as %v, want the parent: both errors are DeadlineExceeded, so only the cause separates them", got)
	}

	// And the other order, which must be named as this test's own budget: its
	// timer firing while the parent is still open.
	open := t.Context()
	own, stopOwn := context.WithTimeoutCause(open, 20*time.Millisecond, errCallBrowserBudget)
	defer stopOwn()
	<-own.Done()
	if open.Err() != nil {
		t.Fatalf("the parent was stopped too, so this is not the case it claims: %v", open.Err())
	}
	if !errors.Is(context.Cause(own), errCallBrowserBudget) {
		t.Fatalf("this test's own timer did not leave its cause behind: %v", context.Cause(own))
	}
	if got := classifyCallBrowserExit(context.Cause(own), open.Err(), ""); got != callBrowserExitBudget {
		t.Errorf("this test's own budget expiring was classified as %v, want its own budget", got)
	}
}

// One phase has one token. The media arriving and the deadline expiring claim
// the same one under the same lock, and only the first claim wins - so a phase
// whose deadline stopped the browser cannot then be recorded as finished, and a
// phase that finished cannot have its deadline reported as the reason the run
// ended.
func TestCallBrowserPhaseClaimsOneToken(t *testing.T) {
	stages := newCallBrowserStages()
	finished := stages.begin("audio")
	if !stages.finish("audio") {
		t.Fatalf("the media arriving first did not claim the phase")
	}
	select {
	case <-finished:
	default:
		t.Errorf("finishing the phase did not close its channel")
	}
	if stages.expire("audio") {
		t.Errorf("the deadline claimed a phase the media had already finished")
	}
	if got := stages.expiredPhase(); got != "" {
		t.Errorf("a phase that finished was recorded as expired: %q", got)
	}

	stages = newCallBrowserStages()
	expired := stages.begin("video")
	if !stages.expire("video") {
		t.Fatalf("the deadline arriving first did not claim the phase")
	}
	select {
	case <-expired:
	default:
		t.Errorf("expiring the phase did not close its channel")
	}
	if stages.finish("video") {
		t.Errorf("the media claimed a phase its own deadline had already ended")
	}
	if got := stages.expiredPhase(); got != "video" {
		t.Errorf("the expired phase was not recorded: %q", got)
	}
}

const callBrowserPage = `<!DOCTYPE html><body><script>
// Every boundary is numbered and sent one at a time: a marker that arrives after
// a later one would make this list a set rather than a sequence, and the order
// is the whole point of it.
let reportSeq = 0;
let reportChain = Promise.resolve();
const report = detail => {
  const n = ++reportSeq;
  reportChain = reportChain.then(() => fetch('/progress', {method:'POST', body: n + ': ' + detail}).catch(() => {}));
  return reportChain;
};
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
  .then(body => report('page: finished').then(() => fetch('/result', {method:'POST', body})));
</script>`
