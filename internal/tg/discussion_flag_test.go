package tg

import (
	"testing"

	wire "github.com/gotd/td/tg"
)

// A post's reply count and a forum topic's reply count are the same number from
// Telegram and mean different things. Only the post's is a comments count, so
// only it may be cached as one.
func TestMessageForCacheTellsCommentsFromReplies(t *testing.T) {
	m := &Manager{}
	post := &wire.Message{ID: 17, Date: 100}
	post.SetReplies(wire.MessageReplies{Comments: true, Replies: 12})
	got := m.messageForCache("channel:10", post)
	if got.Replies != 12 || !got.Comments {
		t.Fatalf("a post's comments were not cached as comments: %+v", got)
	}

	topic := &wire.Message{ID: 18, Date: 100}
	topic.SetReplies(wire.MessageReplies{Replies: 12})
	got = m.messageForCache("group:10", topic)
	if got.Replies != 12 {
		t.Fatalf("a topic's reply count was not cached: %+v", got)
	}
	if got.Comments {
		t.Fatalf("a forum topic's replies were cached as comments: %+v", got)
	}

	// No counter at all is not a comments count either.
	if bare := m.messageForCache("user:4", &wire.Message{ID: 19, Date: 100}); bare.Comments || bare.Replies != 0 {
		t.Fatalf("inferred comments where Telegram said nothing: %+v", bare)
	}
}
