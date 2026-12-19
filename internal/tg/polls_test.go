package tg

import (
	"encoding/base64"
	"encoding/json"
	"testing"

	"github.com/gotd/td/tg"
)

// A poll used to arrive as a bare kind, so nothing downstream could draw its
// question, its answers or its votes. This pins what the card is given: the
// question with its entities, each answer with its own vote token, and the
// results keyed by the same tokens, with a chosen answer and a quiz's correct
// answer both marked.
func TestPollMediaKeepsQuestionAnswersAndVotes(t *testing.T) {
	media := &tg.MessageMediaPoll{
		Poll: tg.Poll{
			ID:               4242,
			Closed:           false,
			PublicVoters:     true,
			RevotingDisabled: true,
			Question: tg.TextWithEntities{
				Text: "Where do we eat?",
				Entities: []tg.MessageEntityClass{
					&tg.MessageEntityBold{Offset: 0, Length: 5},
				},
			},
			Answers: []tg.PollAnswerClass{
				&tg.PollAnswer{Text: tg.TextWithEntities{Text: "Café"}, Option: []byte{0x01, 0x02}},
				&tg.PollAnswer{Text: tg.TextWithEntities{Text: "Home"}, Option: []byte{0x03}},
			},
			CloseDate: 1_800_000_000,
			Hash:      987,
		},
		Results: tg.PollResults{
			TotalVoters: 3,
			Results: []tg.PollAnswerVoters{
				{Option: []byte{0x01, 0x02}, Voters: 2, Chosen: true},
				{Option: []byte{0x03}, Voters: 1},
			},
		},
	}

	kind, info := mediaFromTG(media)
	if kind != "poll" {
		t.Fatalf("kind = %q, want poll", kind)
	}
	if info.Poll == nil {
		t.Fatal("the poll was dropped from the media")
	}

	raw, err := json.Marshal(info)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	var page struct {
		Kind string `json:"kind"`
		Poll struct {
			ID               int64  `json:"id"`
			Question         string `json:"question"`
			QuestionEntities string `json:"question_entities"`
			PublicVoters     bool   `json:"public_voters"`
			RevotingDisabled bool   `json:"revoting_disabled"`
			CloseDate        int    `json:"close_date"`
			Hash             int64  `json:"hash"`
			Answers          []struct {
				Text   string `json:"text"`
				Option string `json:"option"`
			} `json:"answers"`
			Results struct {
				Total   int `json:"total"`
				Answers []struct {
					Option string `json:"option"`
					Voters int    `json:"voters"`
					Chosen bool   `json:"chosen"`
				} `json:"answers"`
			} `json:"results"`
		} `json:"poll"`
	}
	if err := json.Unmarshal(raw, &page); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}

	if page.Kind != "poll" || page.Poll.ID != 4242 {
		t.Fatalf("kind/id = %q/%d", page.Kind, page.Poll.ID)
	}
	if page.Poll.Question != "Where do we eat?" {
		t.Fatalf("question = %q", page.Poll.Question)
	}
	if page.Poll.QuestionEntities == "" {
		t.Fatal("the question lost its entities, so the card cannot style it")
	}
	if !page.Poll.PublicVoters || !page.Poll.RevotingDisabled {
		t.Fatalf("flags lost: public=%v revoting_disabled=%v", page.Poll.PublicVoters, page.Poll.RevotingDisabled)
	}
	if page.Poll.CloseDate != 1_800_000_000 || page.Poll.Hash != 987 {
		t.Fatalf("close_date/hash = %d/%d", page.Poll.CloseDate, page.Poll.Hash)
	}
	if len(page.Poll.Answers) != 2 || page.Poll.Answers[0].Text != "Café" {
		t.Fatalf("answers = %+v", page.Poll.Answers)
	}
	// The page echoes the option string back, so it has to be the base64 of the
	// bytes Telegram sent, not an index.
	wantOption := base64.StdEncoding.EncodeToString([]byte{0x01, 0x02})
	if page.Poll.Answers[0].Option != wantOption {
		t.Fatalf("option = %q, want %q", page.Poll.Answers[0].Option, wantOption)
	}
	if page.Poll.Results.Total != 3 {
		t.Fatalf("total voters = %d", page.Poll.Results.Total)
	}
	if len(page.Poll.Results.Answers) != 2 {
		t.Fatalf("result rows = %+v", page.Poll.Results.Answers)
	}
	if page.Poll.Results.Answers[0].Option != wantOption || page.Poll.Results.Answers[0].Voters != 2 || !page.Poll.Results.Answers[0].Chosen {
		t.Fatalf("first result row = %+v", page.Poll.Results.Answers[0])
	}
	if page.Poll.Results.Answers[1].Chosen {
		t.Fatal("an answer nobody chose is marked chosen")
	}
}

// A poll whose results arrived in the min form still keeps the question and the
// answers: the card draws them and asks the core once for the full results.
func TestPollMinResultsKeepThePollDrawable(t *testing.T) {
	media := &tg.MessageMediaPoll{
		Poll: tg.Poll{
			ID:       7,
			Question: tg.TextWithEntities{Text: "Tea or coffee?"},
			Answers: []tg.PollAnswerClass{
				&tg.PollAnswer{Text: tg.TextWithEntities{Text: "Tea"}, Option: []byte{0x09}},
			},
		},
		Results: tg.PollResults{Min: true},
	}
	_, info := mediaFromTG(media)
	if info.Poll == nil || info.Poll.Results == nil {
		t.Fatal("a min poll lost its poll or its results")
	}
	if !info.Poll.Results.Min {
		t.Fatal("min is not marked, so the page would trust an incomplete result")
	}
	if info.Poll.Question != "Tea or coffee?" || len(info.Poll.Answers) != 1 {
		t.Fatalf("poll = %+v", info.Poll)
	}
}

// A poll told to hide its results until it closes must carry that flag to the
// page: without it a withheld result was drawn as zero votes.
func TestPollHiddenResultsFlagTravels(t *testing.T) {
	media := &tg.MessageMediaPoll{
		Poll: tg.Poll{
			ID:                    8,
			HideResultsUntilClose: true,
			Question:              tg.TextWithEntities{Text: "Hidden?"},
			Answers: []tg.PollAnswerClass{
				&tg.PollAnswer{Text: tg.TextWithEntities{Text: "Yes"}, Option: []byte{0x01}},
			},
		},
		Results: tg.PollResults{},
	}
	_, info := mediaFromTG(media)
	if info.Poll == nil || !info.Poll.HideResultsUntilClose {
		t.Fatalf("hide_results_until_close was dropped: %+v", info.Poll)
	}
	// A normal poll keeps the flag off.
	open := &tg.MessageMediaPoll{Poll: tg.Poll{ID: 9, Question: tg.TextWithEntities{Text: "Open?"}}}
	_, openInfo := mediaFromTG(open)
	if openInfo.Poll == nil || openInfo.Poll.HideResultsUntilClose {
		t.Fatalf("an ordinary poll claimed hidden results: %+v", openInfo.Poll)
	}
}
