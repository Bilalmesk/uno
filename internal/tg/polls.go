package tg

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"time"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/store"
)

// PollInfo is the poll a message carries, in the shape the page draws.
//
// Telegram sends each answer's vote token as opaque bytes and the page cannot
// send bytes back, so an option is base64'd the same way a file reference is:
// the page echoes the string, and the core decodes it again before
// messages.sendVote. Without this the poll was reduced to a bare kind, so a
// card said "Poll" and nothing else, a cached poll showed nothing at all, and
// there was no path to vote.
type PollInfo struct {
	ID               int64 `json:"id"`
	Closed           bool  `json:"closed,omitempty"`
	PublicVoters     bool  `json:"public_voters,omitempty"`
	MultipleChoice   bool  `json:"multiple_choice,omitempty"`
	Quiz             bool  `json:"quiz,omitempty"`
	RevotingDisabled bool  `json:"revoting_disabled,omitempty"`
	// HideResultsUntilClose is Telegram's "hide results until the poll closes":
	// until it closes, a voter sees no counts, and a non-voter may not even
	// see the own-answer mark. Without this flag the card read a withheld
	// result as zero votes.
	HideResultsUntilClose bool             `json:"hide_results_until_close,omitempty"`
	SubscribersOnly       bool             `json:"subscribers_only,omitempty"`
	OpenAnswers           bool             `json:"open_answers,omitempty"`
	CountriesISO2         []string         `json:"countries_iso2,omitempty"`
	Question              string           `json:"question"`
	QuestionEntities      string           `json:"question_entities,omitempty"`
	CloseDate             int              `json:"close_date,omitempty"`
	Hash                  int64            `json:"hash"`
	Answers               []PollAnswerInfo `json:"answers"`
	Results               *PollResultsInfo `json:"results,omitempty"`
}

// PollAnswerInfo is one answer: what it says, and the token that votes for it.
type PollAnswerInfo struct {
	Text     string `json:"text"`
	Entities string `json:"entities,omitempty"`
	Option   string `json:"option"`
}

// PollAnswerResult is what one answer has collected.
type PollAnswerResult struct {
	Option  string `json:"option"`
	Voters  int    `json:"voters"`
	Chosen  bool   `json:"chosen,omitempty"`
	Correct bool   `json:"correct,omitempty"`
}

// PollResultsInfo is the vote state. Min marks the results Telegram sends when
// the option this account chose is not in the media; the page then asks the
// core once for the full results rather than drawing a poll with no choice.
type PollResultsInfo struct {
	Total            int                `json:"total"`
	Min              bool               `json:"min,omitempty"`
	Answers          []PollAnswerResult `json:"answers"`
	Solution         string             `json:"solution,omitempty"`
	SolutionEntities string             `json:"solution_entities,omitempty"`
}

// pollInfoFromTG keeps the question, the answers, the votes and the hash. The
// question and every answer keep their entities, so the card draws the same
// styled text the bubble would.
func pollInfoFromTG(media *tg.MessageMediaPoll) *PollInfo {
	if media == nil {
		return nil
	}
	poll := media.Poll
	info := &PollInfo{
		ID:                    poll.ID,
		Closed:                poll.Closed,
		PublicVoters:          poll.PublicVoters,
		MultipleChoice:        poll.MultipleChoice,
		Quiz:                  poll.Quiz,
		RevotingDisabled:      poll.RevotingDisabled,
		HideResultsUntilClose: poll.HideResultsUntilClose,
		SubscribersOnly:       poll.SubscribersOnly,
		OpenAnswers:           poll.OpenAnswers,
		CountriesISO2:         append([]string(nil), poll.CountriesISO2...),
		Question:              poll.Question.Text,
		QuestionEntities:      entitiesToJSON(poll.Question.Entities),
		CloseDate:             poll.CloseDate,
		Hash:                  poll.Hash,
		Answers:               make([]PollAnswerInfo, 0, len(poll.Answers)),
	}
	for _, answer := range poll.Answers {
		v, ok := answer.(*tg.PollAnswer)
		if !ok || v == nil {
			continue
		}
		info.Answers = append(info.Answers, PollAnswerInfo{
			Text:     v.Text.Text,
			Entities: entitiesToJSON(v.Text.Entities),
			Option:   base64.StdEncoding.EncodeToString(v.Option),
		})
	}
	results := &PollResultsInfo{
		Total:            media.Results.TotalVoters,
		Min:              media.Results.Min,
		Solution:         media.Results.Solution,
		SolutionEntities: entitiesToJSON(media.Results.SolutionEntities),
		Answers:          make([]PollAnswerResult, 0, len(media.Results.Results)),
	}
	for _, r := range media.Results.Results {
		results.Answers = append(results.Answers, PollAnswerResult{
			Option:  base64.StdEncoding.EncodeToString(r.Option),
			Voters:  r.Voters,
			Chosen:  r.Chosen,
			Correct: r.Correct,
		})
	}
	info.Results = results
	return info
}

// ErrPollClosed is the answer to a vote on a poll that no longer takes one.
var ErrPollClosed = errors.New("This poll is closed.")

// ErrPollVoteRejected covers the restrictions a poll can carry that this build
// can name: a vote from someone who is not a subscriber, and a vote Telegram
// refused for a reason of its own.
var ErrPollVoteRejected = errors.New("Telegram refused this vote.")

// ErrPollUnsupported is a poll this build cannot answer yet: multiple choice,
// quizzes, open answers and the restricted audiences are display-only until
// their controls exist.
var ErrPollUnsupported = errors.New("This kind of poll cannot be answered in Uno yet.")

// ErrPollVoteUnconfirmed is a vote Uno would not send because the cached result
// did not say whether an answer is already cast. On a poll that cannot take a
// second answer, an unknown state is not permission to spend the only one.
var ErrPollVoteUnconfirmed = errors.New("Uno could not confirm whether you already answered this poll.")

// Unanswerable reports a poll this build can draw but not answer. The control
// is hidden on the page and the boundary refuses the call, so a kind whose
// rules this build does not implement cannot be voted in by accident.
func (p *PollInfo) Unanswerable() bool {
	if p == nil {
		return true
	}
	return p.MultipleChoice || p.Quiz || p.OpenAnswers || p.SubscribersOnly || len(p.CountriesISO2) > 0
}

// HasOption reports whether bytes are one of this poll's own answer tokens.
func (p *PollInfo) HasOption(option []byte) bool {
	if p == nil || len(option) == 0 {
		return false
	}
	for _, answer := range p.Answers {
		decoded, err := base64.StdEncoding.DecodeString(answer.Option)
		if err == nil && bytes.Equal(decoded, option) {
			return true
		}
	}
	return false
}

// ResultsKnown reports whether the cached results are the full ones. A partial
// result omits the account's own answer, so "nothing is marked" cannot be read
// as "no answer was cast".
func (p *PollInfo) ResultsKnown() bool {
	return p != nil && p.Results != nil && !p.Results.Min
}

// Voted reports an answer already cast. It is not the same question as "is the
// choice known": a full, empty result knows there is no vote, which is what a
// poll that forbids revoting needs before it allows the first one.
func (p *PollInfo) Voted() bool {
	option, known := p.ChosenOption()
	return known && option != ""
}

// ChosenOption returns the answer this account picked. A partial result omits
// the account's choice entirely, so the second return says whether the choice
// is known at all rather than reading "no marks" as "no vote".
func (p *PollInfo) ChosenOption() (string, bool) {
	if p == nil || p.Results == nil {
		return "", false
	}
	for _, answer := range p.Results.Answers {
		if answer.Chosen {
			// A partial result can still mark the answer this account chose; the
			// mark is evidence even when the counts around it are not final.
			return answer.Option, true
		}
	}
	if p.Results.Min {
		return "", false
	}
	return "", true
}

// pollFromMediaJSON reads the poll back out of a stored message, so a vote is
// checked against what Telegram sent rather than against what the page claims.
func pollFromMediaJSON(raw string) *PollInfo {
	if raw == "" {
		return nil
	}
	var info struct {
		Poll *PollInfo `json:"poll"`
	}
	if err := json.Unmarshal([]byte(raw), &info); err != nil {
		return nil
	}
	if info.Poll == nil || info.Poll.ID == 0 || len(info.Poll.Answers) == 0 {
		return nil
	}
	return info.Poll
}

// pollIsClosed is the same rule the page applies, checked again here: a poll
// that is closed, or whose close date has passed, takes no vote.
func pollIsClosed(poll *PollInfo, now time.Time) bool {
	if poll == nil {
		return true
	}
	if poll.Closed {
		return true
	}
	return poll.CloseDate > 0 && !now.Before(time.Unix(int64(poll.CloseDate), 0))
}

// pollVoteRPC is only what a vote needs, so a test can drive it without a
// session.
type pollVoteRPC interface {
	MessagesSendVote(context.Context, *tg.MessagesSendVoteRequest) (tg.UpdatesClass, error)
}

// VotePoll sends one answer, or retracts with no options. The page paints the
// answer before the request and holds one vote per message; this is the side
// that has to be true.
func (m *Manager) VotePoll(ctx context.Context, key string, id int, options []string) error {
	client, current := m.linkReadSession(ctx)
	if !current() {
		return ErrMessageActionOffline
	}
	return m.votePoll(ctx, client.API(), current, key, id, options, time.Now())
}

func (m *Manager) votePoll(ctx context.Context, api pollVoteRPC, current func() bool, key string, id int, options []string, now time.Time) error {
	if !current() || id <= 0 || id > 1<<31-1 {
		return ErrMessageActionStale
	}
	peer, err := m.inputPeer(key)
	if err != nil || folderPeerKey(peer, 0) != key {
		return ErrMessageActionStale
	}
	stored, err := m.st.GetMessage(key, id)
	if err != nil || stored.Deleted || stored.TTL > 0 {
		return ErrMessageActionStale
	}
	poll := pollFromMediaJSON(stored.MediaJSON)
	if poll == nil {
		return ErrMessageActionStale
	}
	if pollIsClosed(poll, now) {
		return ErrPollClosed
	}
	// A poll this build cannot answer stays display-only here too: the page hides
	// the control, and the boundary refuses the call rather than trusting it.
	if poll.Unanswerable() {
		return ErrPollUnsupported
	}
	// "A vote is already cast" is the question a no-revote poll asks, and it is
	// not the same as "the choice is known": a full, empty result knows there is
	// no vote and must allow the first one. A partial result knows neither, and
	// an irreversible answer is not spent on a guess.
	option, choiceKnown := poll.ChosenOption()
	voted := choiceKnown && option != ""
	if poll.RevotingDisabled {
		if voted {
			// One answer, and it cannot be changed or taken back.
			return ErrPollVoteRejected
		}
		if !choiceKnown {
			return ErrPollVoteUnconfirmed
		}
	}
	// Every option has to be one of this poll's own tokens, not merely bytes
	// that decode: anything else is a page that made one up.
	raw := make([][]byte, 0, len(options))
	for _, option := range options {
		decoded, err := base64.StdEncoding.DecodeString(option)
		if err != nil || len(decoded) == 0 {
			return ErrMessageActionStale
		}
		if !poll.HasOption(decoded) {
			return ErrMessageActionStale
		}
		raw = append(raw, decoded)
	}
	if len(raw) == 0 && !voted {
		// Retracting a vote this account never cast would be a silent no-op on
		// Telegram's side and a lie on the page's.
		return ErrMessageActionStale
	}
	request := &tg.MessagesSendVoteRequest{Peer: peer, MsgID: id, Options: raw}
	result, err := api.MessagesSendVote(ctx, request)
	if err != nil {
		switch {
		case tgerr.Is(err, "MESSAGE_POLL_CLOSED"):
			return ErrPollClosed
		case tgerr.Is(err, "MESSAGE_ID_INVALID"):
			return ErrMessageActionStale
		case tgerr.Is(err, "CHANNEL_PRIVATE"):
			return ErrPollVoteRejected
		}
		return humanError(err)
	}
	if !current() || ctx.Err() != nil {
		return ErrMessageActionUnconfirmed
	}
	// Telegram answers a vote with the authoritative poll, and that is the state
	// the next click has to be based on. Discarding it left the page showing a
	// guess until something else refreshed the message.
	updated := pollUpdateFromUpdates(result, poll, key, id)
	if updated == nil {
		// The vote may well have landed, but nothing Telegram sent proves it.
		// Reporting the outcome as unconfirmed is the honest state; keeping the
		// optimistic answer would present a guess as fact.
		return ErrMessageActionUnconfirmed
	}
	published, err := m.storePollResults(key, id, updated)
	if err != nil {
		return ErrMessageActionUnconfirmed
	}
	m.hub.Publish(Event{Type: "message", Data: map[string]any{"peer_key": key, "message": published, "edited": true}})
	return nil
}

// pollUpdateFromUpdates picks the poll Telegram sent back for this exact
// account, peer and message. An update naming another peer or message is not
// ours to apply.
//
// The poll definition in the update is optional in the protocol: Telegram also
// answers with results alone. Those results are merged into the definition this
// build already verified from the cached message rather than being dropped,
// because dropping them left the page with nothing to show for the vote.
func pollUpdateFromUpdates(result tg.UpdatesClass, cached *PollInfo, peerKey string, msgID int) *PollInfo {
	if cached == nil {
		return nil
	}
	updates, _, _ := actionUpdates(result)
	for _, update := range updates {
		u, ok := update.(*tg.UpdateMessagePoll)
		if !ok || u == nil || u.PollID != cached.ID {
			continue
		}
		// The flags are positional: 0 is the poll, 1 the peer, 2 the message id.
		// Reading them by number here is what let an update for this very poll
		// be skipped as if it named another peer.
		if peer, ok := u.GetPeer(); ok {
			key, ok := PeerKey(peer)
			if !ok || key != peerKey {
				continue
			}
		}
		if id, ok := u.GetMsgID(); ok && id != msgID {
			continue
		}
		if poll, ok := u.GetPoll(); ok {
			media := &tg.MessageMediaPoll{Poll: poll, Results: u.GetResults()}
			return pollInfoFromTG(media)
		}
		return mergePollResults(cached, u.GetResults())
	}
	return nil
}

// mergePollResults applies a results-only update to the definition already in
// the cache. A partial result may omit the account's own answer entirely; the
// choice known before the update is kept, with the count it had, so the page
// still knows a vote was cast instead of offering a second one.
func mergePollResults(cached *PollInfo, results tg.PollResults) *PollInfo {
	merged := *cached
	merged.Answers = append([]PollAnswerInfo(nil), cached.Answers...)
	previous := map[string]PollAnswerResult{}
	if cached.Results != nil {
		for _, answer := range cached.Results.Answers {
			if answer.Chosen {
				previous[answer.Option] = answer
			}
		}
	}
	next := &PollResultsInfo{
		Total:            results.TotalVoters,
		Min:              results.Min,
		Solution:         results.Solution,
		SolutionEntities: entitiesToJSON(results.SolutionEntities),
		Answers:          make([]PollAnswerResult, 0, len(results.Results)),
	}
	kept := false
	for _, r := range results.Results {
		option := base64.StdEncoding.EncodeToString(r.Option)
		chosen := r.Chosen
		if !chosen && results.Min {
			// A partial result is not evidence that the vote went away.
			_, chosen = previous[option]
		}
		kept = kept || chosen
		next.Answers = append(next.Answers, PollAnswerResult{Option: option, Voters: r.Voters, Chosen: chosen, Correct: r.Correct})
	}
	if results.Min && !kept {
		for _, answer := range previous {
			answer.Chosen = true
			next.Answers = append(next.Answers, answer)
		}
	}
	merged.Results = next
	return &merged
}

// storePollResults rewrites the cached message's poll and returns the message to
// publish, so a reopened chat shows what Telegram said rather than what the
// click guessed.
//
// The write is an update, not an upsert: a message deleted while the vote was in
// flight stays deleted, and results only land while the row still holds the
// media they were merged from. When the row moved on, the vote's outcome is
// reported as unconfirmed rather than repaired behind the reader's back.
func (m *Manager) storePollResults(key string, id int, poll *PollInfo) (store.Message, error) {
	merged, ok, err := m.st.UpdateMessagePoll(key, id, func(existing string) (string, error) {
		info := map[string]any{}
		if existing != "" {
			if err := json.Unmarshal([]byte(existing), &info); err != nil {
				info = map[string]any{}
			}
		}
		info["kind"] = "poll"
		info["poll"] = poll
		encoded, err := json.Marshal(info)
		return string(encoded), err
	})
	if err != nil {
		return store.Message{}, err
	}
	if !ok {
		return store.Message{}, ErrMessageActionStale
	}
	stored, err := m.st.GetMessage(key, id)
	if err != nil {
		return store.Message{}, err
	}
	stored.MediaJSON = merged
	return stored, nil
}
