package tg

import (
	"encoding/base64"

	"github.com/gotd/td/tg"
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
