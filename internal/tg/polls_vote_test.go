package tg

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"
	"uno/internal/store"
)

type voteFake struct {
	calls   int
	options [][]byte
	err     error
}

func (f *voteFake) MessagesSendVote(_ context.Context, r *tg.MessagesSendVoteRequest) (tg.UpdatesClass, error) {
	f.calls++
	f.options = r.Options
	return &tg.Updates{}, f.err
}

// pollVoteFixture stores one poll message the way the ingest stores it, so the
// vote is checked against what Telegram sent rather than against the page.
func pollVoteFixture(t *testing.T, poll PollInfo) (*Manager, *voteFake) {
	t.Helper()
	m, _ := actionFixture(t, false)
	if err := m.st.UpsertPeer(store.Peer{Key: "user:4", ID: 4, Kind: store.KindUser, AccessHash: 44}); err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(MediaInfo{Kind: "poll", Poll: &poll})
	if err != nil {
		t.Fatal(err)
	}
	if err := m.st.UpsertMessage(store.Message{PeerKey: "user:4", MsgID: 11, TS: 20, MediaKind: "poll", MediaJSON: string(raw)}); err != nil {
		t.Fatal(err)
	}
	return m, &voteFake{}
}

func testPoll() PollInfo {
	return PollInfo{
		ID:       9001,
		Question: "Where do we eat?",
		Answers: []PollAnswerInfo{
			{Text: "Café", Option: base64.StdEncoding.EncodeToString([]byte{0x01, 0x02})},
			{Text: "Home", Option: base64.StdEncoding.EncodeToString([]byte{0x03})},
		},
		Results: &PollResultsInfo{Total: 0},
	}
}

func TestVotePollSendsTheOptionTokenDecoded(t *testing.T) {
	poll := testPoll()
	m, fake := pollVoteFixture(t, poll)
	if err := m.votePoll(t.Context(), fake, func() bool { return true }, "user:4", 11, []string{poll.Answers[0].Option}, time.Now()); err != nil {
		t.Fatalf("vote: %v", err)
	}
	if fake.calls != 1 || len(fake.options) != 1 || string(fake.options[0]) != string([]byte{0x01, 0x02}) {
		t.Fatalf("calls=%d options=%v", fake.calls, fake.options)
	}
}

func TestVotePollRetractsWithNoOptions(t *testing.T) {
	poll := testPoll()
	m, fake := pollVoteFixture(t, poll)
	if err := m.votePoll(t.Context(), fake, func() bool { return true }, "user:4", 11, nil, time.Now()); err != nil {
		t.Fatalf("retract: %v", err)
	}
	if fake.calls != 1 || len(fake.options) != 0 {
		t.Fatalf("calls=%d options=%v", fake.calls, fake.options)
	}
}

func TestVotePollRefusesAClosedPollBeforeCallingTelegram(t *testing.T) {
	for _, test := range []struct {
		name string
		poll PollInfo
		now  time.Time
	}{
		{name: "closed flag", poll: func() PollInfo { p := testPoll(); p.Closed = true; return p }()},
		{name: "close date passed", poll: func() PollInfo { p := testPoll(); p.CloseDate = 1_000; return p }(), now: time.Unix(2_000, 0)},
	} {
		t.Run(test.name, func(t *testing.T) {
			m, fake := pollVoteFixture(t, test.poll)
			now := test.now
			if now.IsZero() {
				now = time.Unix(500, 0)
			}
			err := m.votePoll(t.Context(), fake, func() bool { return true }, "user:4", 11, []string{test.poll.Answers[0].Option}, now)
			if !errors.Is(err, ErrPollClosed) || fake.calls != 0 {
				t.Fatalf("err=%v calls=%d", err, fake.calls)
			}
		})
	}
}

func TestVotePollRefusesAnOptionTheCoreNeverSent(t *testing.T) {
	poll := testPoll()
	m, fake := pollVoteFixture(t, poll)
	err := m.votePoll(t.Context(), fake, func() bool { return true }, "user:4", 11, []string{"not base64!"}, time.Now())
	if !errors.Is(err, ErrMessageActionStale) || fake.calls != 0 {
		t.Fatalf("err=%v calls=%d", err, fake.calls)
	}
}

func TestVotePollMapsTelegramsOwnRefusals(t *testing.T) {
	for _, test := range []struct {
		name string
		from error
		want error
	}{
		{name: "closed while voting", from: tgerr.New(400, "MESSAGE_POLL_CLOSED"), want: ErrPollClosed},
		{name: "gone", from: tgerr.New(400, "MESSAGE_ID_INVALID"), want: ErrMessageActionStale},
		{name: "private channel", from: tgerr.New(400, "CHANNEL_PRIVATE"), want: ErrPollVoteRejected},
	} {
		t.Run(test.name, func(t *testing.T) {
			poll := testPoll()
			m, fake := pollVoteFixture(t, poll)
			fake.err = test.from
			err := m.votePoll(t.Context(), fake, func() bool { return true }, "user:4", 11, []string{poll.Answers[0].Option}, time.Now())
			if !errors.Is(err, test.want) {
				t.Fatalf("err=%v, want %v", err, test.want)
			}
		})
	}
}

func TestVotePollDoesNotSendWhenTheAccountChanged(t *testing.T) {
	poll := testPoll()
	m, fake := pollVoteFixture(t, poll)
	err := m.votePoll(t.Context(), fake, func() bool { return false }, "user:4", 11, []string{poll.Answers[0].Option}, time.Now())
	if !errors.Is(err, ErrMessageActionStale) || fake.calls != 0 {
		t.Fatalf("err=%v calls=%d", err, fake.calls)
	}
}
