package tg

import (
	"testing"

	wire "github.com/gotd/td/tg"
)

// reply_to_top_id is the thread root Telegram sent, and nothing more. An
// ordinary comment thread has one too, the field is optional, and a forum topic
// is marked by messageReplyHeader's own forum_topic flag - which this does not
// read. What is cached is the raw id, so the value can never be mistaken for a
// verified forum topic.
func TestMessageForCacheKeepsTheRawThreadRoot(t *testing.T) {
	m := &Manager{}

	// An ordinary non-forum thread: a reply to message 10 whose thread started
	// at 5. It is stored as sent, and it is not a topic.
	thread := &wire.Message{ID: 12, Date: 100}
	thread.SetReplyTo(&wire.MessageReplyHeader{ReplyToMsgID: 10, ReplyToTopID: 5})
	got := m.messageForCache("group:10", thread)
	if got.ReplyTo != 10 || got.ReplyToTop != 5 {
		t.Fatalf("thread root = %d (reply %d), want the raw 5 and 10", got.ReplyToTop, got.ReplyTo)
	}

	// A direct reply to the message that started the thread: both ids are the
	// same, which is what a reply to a topic's root looks like.
	direct := &wire.Message{ID: 13, Date: 100}
	direct.SetReplyTo(&wire.MessageReplyHeader{ReplyToMsgID: 40, ReplyToTopID: 40})
	if got := m.messageForCache("group:10", direct); got.ReplyToTop != 40 || got.ReplyTo != 40 {
		t.Fatalf("a direct reply to the root = top %d reply %d, want 40 and 40", got.ReplyToTop, got.ReplyTo)
	}

	// The field is optional: a reply with no thread root carries none, and none
	// is what is cached - not the forum's General topic, which has no id of its
	// own either but means something else.
	bare := &wire.Message{ID: 14, Date: 100}
	bare.SetReplyTo(&wire.MessageReplyHeader{ReplyToMsgID: 10})
	if got := m.messageForCache("group:10", bare); got.ReplyToTop != 0 {
		t.Fatalf("a reply with no thread root cached %d, want 0", got.ReplyToTop)
	}

	// A message that replies to nothing carries nothing.
	if got := m.messageForCache("group:10", &wire.Message{ID: 15, Date: 100}); got.ReplyToTop != 0 || got.ReplyTo != 0 {
		t.Fatalf("a message with no reply = top %d reply %d, want 0 and 0", got.ReplyToTop, got.ReplyTo)
	}
}
