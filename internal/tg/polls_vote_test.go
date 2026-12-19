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
	updates []tg.UpdateClass
}

func (f *voteFake) MessagesSendVote(_ context.Context, r *tg.MessagesSendVoteRequest) (tg.UpdatesClass, error) {
	f.calls++
	f.options = r.Options
	return &tg.Updates{Updates: f.updates}, f.err
}

// pollResultsOnly is the answer Telegram gives when it leaves the poll
// definition out: results for this account, peer and message, and nothing else.
func pollResultsOnly(pollID int64, voters []int, chosen int, min bool) *tg.UpdateMessagePoll {
	results := tg.PollResults{Min: min}
	if voters != nil {
		for i, option := range [][]byte{{0x01, 0x02}, {0x03}} {
			results.TotalVoters += voters[i]
			results.Results = append(results.Results, tg.PollAnswerVoters{Option: option, Voters: voters[i], Chosen: i == chosen})
		}
	}
	return &tg.UpdateMessagePoll{PollID: pollID, Results: results}
}

func storedPoll(t *testing.T, m *Manager) *PollInfo {
	t.Helper()
	stored, err := m.st.GetMessage("user:4", 11)
	if err != nil {
		t.Fatal(err)
	}
	after := pollFromMediaJSON(stored.MediaJSON)
	if after == nil {
		t.Fatal("the stored message lost its poll")
	}
	return after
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
	return m, &voteFake{updates: []tg.UpdateClass{pollResultsOnly(poll.ID, nil, -1, false)}}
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
	poll.Results = &PollResultsInfo{Total: 1, Answers: []PollAnswerResult{{Option: poll.Answers[0].Option, Voters: 1, Chosen: true}}}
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

func pollUpdate(pollID int64, chosen int, voters []int) *tg.UpdateMessagePoll {
	poll := tg.Poll{
		ID:       pollID,
		Question: tg.TextWithEntities{Text: "Where do we eat?"},
		Answers: []tg.PollAnswerClass{
			&tg.PollAnswer{Text: tg.TextWithEntities{Text: "Café"}, Option: []byte{0x01, 0x02}},
			&tg.PollAnswer{Text: tg.TextWithEntities{Text: "Home"}, Option: []byte{0x03}},
		},
	}
	results := tg.PollResults{TotalVoters: voters[0] + voters[1]}
	for i, option := range [][]byte{{0x01, 0x02}, {0x03}} {
		results.Results = append(results.Results, tg.PollAnswerVoters{Option: option, Voters: voters[i], Chosen: i == chosen})
	}
	// The poll is optional in the protocol and only present when its flag is
	// set, so it goes in through SetPoll; the results are a plain field.
	update := &tg.UpdateMessagePoll{PollID: pollID, Results: results}
	update.SetPoll(poll)
	return update
}

func TestVotePollStoresWhatTelegramAnswered(t *testing.T) {
	poll := testPoll()
	m, _ := pollVoteFixture(t, poll)
	fake := &voteFake{updates: []tg.UpdateClass{pollUpdate(poll.ID, 1, []int{1, 3})}}
	if err := m.votePoll(t.Context(), fake, func() bool { return true }, "user:4", 11, []string{poll.Answers[1].Option}, time.Now()); err != nil {
		t.Fatalf("vote: %v", err)
	}
	stored, err := m.st.GetMessage("user:4", 11)
	if err != nil {
		t.Fatal(err)
	}
	after := pollFromMediaJSON(stored.MediaJSON)
	if after == nil {
		t.Fatal("the stored message lost its poll")
	}
	if after.Results == nil || after.Results.Total != 4 {
		t.Fatalf("results = %+v", after.Results)
	}
	chosen, known := after.ChosenOption()
	if !known || chosen != poll.Answers[1].Option {
		t.Fatalf("chosen = %q known=%v, want the option just voted for", chosen, known)
	}
}

// An update that names another poll, another message or another peer is not
// this account's answer to store.
func TestVotePollIgnoresAnUpdateForSomethingElse(t *testing.T) {
	cases := map[string]*tg.UpdateMessagePoll{
		"another poll":    pollUpdate(9999, 1, []int{1, 3}),
		"another message": func() *tg.UpdateMessagePoll { u := pollUpdate(9001, 1, []int{1, 3}); u.SetMsgID(12); return u }(),
		"another peer": func() *tg.UpdateMessagePoll {
			u := pollUpdate(9001, 1, []int{1, 3})
			u.SetPeer(&tg.PeerUser{UserID: 99})
			return u
		}(),
	}
	for name, update := range cases {
		t.Run(name, func(t *testing.T) {
			poll := testPoll()
			m, _ := pollVoteFixture(t, poll)
			fake := &voteFake{updates: []tg.UpdateClass{update}}
			err := m.votePoll(t.Context(), fake, func() bool { return true }, "user:4", 11, []string{poll.Answers[0].Option}, time.Now())
			if !errors.Is(err, ErrMessageActionUnconfirmed) {
				t.Fatalf("err=%v, want an unconfirmed outcome for someone else's update", err)
			}
			stored, err := m.st.GetMessage("user:4", 11)
			if err != nil {
				t.Fatal(err)
			}
			after := pollFromMediaJSON(stored.MediaJSON)
			if after == nil {
				t.Fatal("the stored message lost its poll")
			}
			if _, known := after.ChosenOption(); known {
				chosen, _ := after.ChosenOption()
				if chosen != "" {
					t.Fatalf("an update for something else was applied: chosen=%q", chosen)
				}
			}
		})
	}
}

// A partial result omits the account's own answer, so the choice is unknown
// rather than "no vote", and the card must not offer a retract on a guess.
func TestPollPartialResultLeavesTheChoiceUnknown(t *testing.T) {
	poll := testPoll()
	poll.Results = &PollResultsInfo{Total: 6, Min: true, Answers: []PollAnswerResult{{Option: poll.Answers[0].Option, Voters: 4}}}
	m, fake := pollVoteFixture(t, poll)
	if err := m.votePoll(t.Context(), fake, func() bool { return true }, "user:4", 11, nil, time.Now()); !errors.Is(err, ErrMessageActionStale) || fake.calls != 0 {
		t.Fatalf("retract on an unknown choice: err=%v calls=%d", err, fake.calls)
	}
}

func TestPollUnsupportedKindsAreRefusedAtTheBoundary(t *testing.T) {
	for _, test := range []struct {
		name string
		set  func(*PollInfo)
	}{
		{name: "quiz", set: func(p *PollInfo) { p.Quiz = true }},
		{name: "multiple choice", set: func(p *PollInfo) { p.MultipleChoice = true }},
		{name: "revoting disabled after a vote", set: func(p *PollInfo) {
			p.RevotingDisabled = true
			p.Results = &PollResultsInfo{Total: 1, Answers: []PollAnswerResult{{Option: p.Answers[0].Option, Voters: 1, Chosen: true}}}
		}},
	} {
		t.Run(test.name, func(t *testing.T) {
			poll := testPoll()
			test.set(&poll)
			m, fake := pollVoteFixture(t, poll)
			err := m.votePoll(t.Context(), fake, func() bool { return true }, "user:4", 11, []string{poll.Answers[1].Option}, time.Now())
			if !errors.Is(err, ErrPollUnsupported) && !errors.Is(err, ErrPollVoteRejected) {
				t.Fatalf("err=%v", err)
			}
			if fake.calls != 0 {
				t.Fatalf("a refused poll still called Telegram: %d", fake.calls)
			}
		})
	}
}

func TestVotePollRefusesAnOptionFromAnotherPoll(t *testing.T) {
	poll := testPoll()
	m, fake := pollVoteFixture(t, poll)
	// Bytes that decode but belong to no answer of this poll.
	err := m.votePoll(t.Context(), fake, func() bool { return true }, "user:4", 11, []string{base64.StdEncoding.EncodeToString([]byte{0x7f})}, time.Now())
	if !errors.Is(err, ErrMessageActionStale) || fake.calls != 0 {
		t.Fatalf("err=%v calls=%d", err, fake.calls)
	}
}

// Telegram may answer a vote with results alone. The definition the cache
// already verified stays, and the counts are merged into it.
func TestVotePollMergesAResultsOnlyUpdate(t *testing.T) {
	poll := testPoll()
	poll.CloseDate = int(time.Now().Add(24 * time.Hour).Unix())
	poll.Hash = 77
	m, fake := pollVoteFixture(t, poll)
	fake.updates = []tg.UpdateClass{pollResultsOnly(poll.ID, []int{1, 3}, 1, false)}
	if err := m.votePoll(t.Context(), fake, func() bool { return true }, "user:4", 11, []string{poll.Answers[1].Option}, time.Now()); err != nil {
		t.Fatalf("vote: %v", err)
	}
	after := storedPoll(t, m)
	if after.Question != poll.Question || len(after.Answers) != len(poll.Answers) || after.Hash != poll.Hash || after.CloseDate != poll.CloseDate {
		t.Fatalf("the definition was replaced by the results-only update: %+v", after)
	}
	if after.Results == nil || after.Results.Total != 4 {
		t.Fatalf("results = %+v", after.Results)
	}
	if chosen, known := after.ChosenOption(); !known || chosen != poll.Answers[1].Option {
		t.Fatalf("chosen = %q known=%v, want the option just voted for", chosen, known)
	}
}

// A partial result can leave the chosen answer out entirely. A vote that was
// already known does not disappear because the count arrived without it.
func TestVotePollKeepsAChoiceAPartialUpdateOmits(t *testing.T) {
	poll := testPoll()
	poll.Results = &PollResultsInfo{Total: 1, Answers: []PollAnswerResult{{Option: poll.Answers[0].Option, Voters: 1, Chosen: true}}}
	m, fake := pollVoteFixture(t, poll)
	partial := &tg.UpdateMessagePoll{PollID: poll.ID, Results: tg.PollResults{TotalVoters: 5, Min: true,
		Results: []tg.PollAnswerVoters{{Option: []byte{0x03}, Voters: 4}}}}
	fake.updates = []tg.UpdateClass{partial}
	if err := m.votePoll(t.Context(), fake, func() bool { return true }, "user:4", 11, []string{poll.Answers[0].Option}, time.Now()); err != nil {
		t.Fatalf("vote: %v", err)
	}
	after := storedPoll(t, m)
	chosen, known := after.ChosenOption()
	if !known || chosen != poll.Answers[0].Option {
		t.Fatalf("chosen = %q known=%v, want the choice the partial result omitted", chosen, known)
	}
}

// A poll that forbids revoting allows the first vote when the result is full
// and empty: "the choice is known" is not the same as "a vote was cast".
func TestVotePollAllowsAFirstVoteOnANoRevotePoll(t *testing.T) {
	poll := testPoll()
	poll.RevotingDisabled = true
	m, fake := pollVoteFixture(t, poll)
	if err := m.votePoll(t.Context(), fake, func() bool { return true }, "user:4", 11, []string{poll.Answers[0].Option}, time.Now()); err != nil {
		t.Fatalf("first vote on a no-revote poll: %v", err)
	}
	if fake.calls != 1 {
		t.Fatalf("calls=%d", fake.calls)
	}
}

// The same poll refuses to spend its one answer when the cached result is
// partial: an irreversible vote is not authorized by an unknown state.
func TestVotePollRefusesANoRevotePollWhenTheResultIsUnknown(t *testing.T) {
	poll := testPoll()
	poll.RevotingDisabled = true
	poll.Results = &PollResultsInfo{Total: 3, Min: true, Answers: []PollAnswerResult{{Option: poll.Answers[0].Option, Voters: 2}}}
	m, fake := pollVoteFixture(t, poll)
	err := m.votePoll(t.Context(), fake, func() bool { return true }, "user:4", 11, []string{poll.Answers[1].Option}, time.Now())
	if !errors.Is(err, ErrPollVoteUnconfirmed) || fake.calls != 0 {
		t.Fatalf("err=%v calls=%d", err, fake.calls)
	}
}

// The restricted modes are drawn and never answered, and the cached model keeps
// them so the page can say why there is no control.
func TestPollRestrictedModesStayDisplayOnly(t *testing.T) {
	for name, set := range map[string]func(*PollInfo){
		"open answers":     func(p *PollInfo) { p.OpenAnswers = true },
		"subscribers only": func(p *PollInfo) { p.SubscribersOnly = true },
		"country list":     func(p *PollInfo) { p.CountriesISO2 = []string{"MA"} },
	} {
		t.Run(name, func(t *testing.T) {
			poll := testPoll()
			set(&poll)
			m, fake := pollVoteFixture(t, poll)
			err := m.votePoll(t.Context(), fake, func() bool { return true }, "user:4", 11, []string{poll.Answers[0].Option}, time.Now())
			if !errors.Is(err, ErrPollUnsupported) || fake.calls != 0 {
				t.Fatalf("err=%v calls=%d", err, fake.calls)
			}
		})
	}
	media := &tg.MessageMediaPoll{
		Poll:    tg.Poll{ID: 5, OpenAnswers: true, SubscribersOnly: true, CountriesISO2: []string{"MA"}},
		Results: tg.PollResults{},
	}
	info := pollInfoFromTG(media)
	if !info.OpenAnswers || !info.SubscribersOnly || len(info.CountriesISO2) != 1 || !info.Unanswerable() {
		t.Fatalf("the restricted flags were dropped: %+v", info)
	}
}

// Nothing Telegram sent proves the vote landed, so the outcome is reported as
// unconfirmed and no guessed result is written.
func TestVotePollReportsAnUnconfirmedOutcomeWithoutAnAnswer(t *testing.T) {
	poll := testPoll()
	m, fake := pollVoteFixture(t, poll)
	fake.updates = nil
	err := m.votePoll(t.Context(), fake, func() bool { return true }, "user:4", 11, []string{poll.Answers[0].Option}, time.Now())
	if !errors.Is(err, ErrMessageActionUnconfirmed) {
		t.Fatalf("err=%v, want an unconfirmed outcome", err)
	}
	after := storedPoll(t, m)
	if after.Results == nil || after.Results.Total != 0 {
		t.Fatalf("a guess was written: %+v", after.Results)
	}
}
