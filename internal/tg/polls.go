package tg

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"time"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"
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
	ID               int64            `json:"id"`
	Closed           bool             `json:"closed,omitempty"`
	PublicVoters     bool             `json:"public_voters,omitempty"`
	MultipleChoice   bool             `json:"multiple_choice,omitempty"`
	Quiz             bool             `json:"quiz,omitempty"`
	RevotingDisabled bool             `json:"revoting_disabled,omitempty"`
	SubscribersOnly  bool             `json:"subscribers_only,omitempty"`
	Question         string           `json:"question"`
	QuestionEntities string           `json:"question_entities,omitempty"`
	CloseDate        int              `json:"close_date,omitempty"`
	Hash             int64            `json:"hash"`
	Answers          []PollAnswerInfo `json:"answers"`
	Results          *PollResultsInfo `json:"results,omitempty"`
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
		ID:               poll.ID,
		Closed:           poll.Closed,
		PublicVoters:     poll.PublicVoters,
		MultipleChoice:   poll.MultipleChoice,
		Quiz:             poll.Quiz,
		RevotingDisabled: poll.RevotingDisabled,
		SubscribersOnly:  poll.SubscribersOnly,
		Question:         poll.Question.Text,
		QuestionEntities: entitiesToJSON(poll.Question.Entities),
		CloseDate:        poll.CloseDate,
		Hash:             poll.Hash,
		Answers:          make([]PollAnswerInfo, 0, len(poll.Answers)),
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
	// The tokens are opaque bytes that travelled base64'd. Anything else is a
	// page that made one up, and Telegram would only refuse it.
	raw := make([][]byte, 0, len(options))
	for _, option := range options {
		decoded, err := base64.StdEncoding.DecodeString(option)
		if err != nil || len(decoded) == 0 {
			return ErrMessageActionStale
		}
		raw = append(raw, decoded)
	}
	request := &tg.MessagesSendVoteRequest{Peer: peer, MsgID: id, Options: raw}
	if _, err := api.MessagesSendVote(ctx, request); err != nil {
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
	return nil
}
