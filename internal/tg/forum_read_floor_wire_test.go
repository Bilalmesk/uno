package tg

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/gotd/td/bin"
	wire "github.com/gotd/td/tg"
)

// Synthetic round trip through the pinned TL encoder/decoder. The actual
// constructor requires the floor int even when it is zero, and the Short
// flag is separate. No Telegram connection is made.
func topicFloorWireRoundTrip(t *testing.T, src *wire.ForumTopic) *wire.ForumTopic {
	t.Helper()
	src.FromID = &wire.PeerUser{UserID: 9}
	var buf bin.Buffer
	if err := src.Encode(&buf); err != nil {
		t.Fatal(err)
	}
	var dst wire.ForumTopic
	if err := dst.Decode(&buf); err != nil {
		t.Fatal(err)
	}
	if dst.ReadInboxMaxID != src.ReadInboxMaxID || dst.Short != src.Short || dst.UnreadCount != src.UnreadCount || dst.ID != src.ID {
		t.Fatalf("TL changed floor or provenance: %+v", dst)
	}
	return &dst
}

func TestTopicReadFloorWireContract(t *testing.T) {
	for _, tc := range []struct {
		name      string
		short     bool
		floor     int
		unread    int
		wantKnown bool
	}{
		{"full positive unread", false, 105, 3, true},
		{"full positive no unread", false, 105, 0, true},
		{"full zero with unread", false, 0, 3, true},
		{"full zero no unread", false, 0, 0, true},
		{"short stale positive floor and count", true, 105, 3, false},
		{"short stale positive floor no count", true, 105, 0, false},
		{"short stale count only", true, 0, 3, false},
		{"short zero fields", true, 0, 0, false},
		{"malformed negative floor", false, -1, 3, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := forumManager(t)
			row := topicRow(11, 20, "Fixture topic", tc.unread)
			row.SetShort(tc.short)
			row.ReadInboxMaxID = tc.floor
			decoded := topicFloorWireRoundTrip(t, row)
			api := &fakeTopicRPC{pages: []*wire.MessagesForumTopics{{
				Count: 1, Topics: []wire.ForumTopicClass{decoded}, Messages: witness(decoded),
			}}}
			list, err := m.topics(context.Background(), api, live(), "channel:20")
			if err != nil {
				t.Fatal(err)
			}
			raw, err := json.Marshal(list)
			if err != nil {
				t.Fatal(err)
			}
			t.Logf("wire short=%v floor=%d unread=%d; JSON %s", decoded.Short, decoded.ReadInboxMaxID, decoded.UnreadCount, raw)
			if len(api.calls) != 1 {
				t.Fatalf("unexpected RPC calls: %d", len(api.calls))
			}
			var projected struct {
				Topics []map[string]json.RawMessage
			}
			if err := json.Unmarshal(raw, &projected); err != nil {
				t.Fatal(err)
			}
			if tc.short && len(projected.Topics) == 0 {
				return // Dropping an untrusted reduced row is safe.
			}
			if len(projected.Topics) != 1 {
				t.Fatalf("unexpected rows: %s", raw)
			}
			got := projected.Topics[0]
			floor, present := got["read_inbox"]
			known := present && string(floor) != "null"
			if known != tc.wantKnown {
				t.Errorf("floor knowledge: got %v want %v (read_inbox=%s)", known, tc.wantKnown, floor)
			} else if known {
				var n int
				if json.Unmarshal(floor, &n) != nil || n != tc.floor {
					t.Errorf("floor mismatch: got %s want %d", floor, tc.floor)
				}
			}
			if tc.short {
				unread, present := got["unread"]
				if present && string(unread) != "null" {
					t.Errorf("reduced topic advertised unverified unread count: %s", unread)
				}
			} else if tc.unread > 0 {
				var unread int
				if json.Unmarshal(got["unread"], &unread) != nil || unread != tc.unread {
					t.Errorf("positive unread count lost: %s", got["unread"])
				}
			}
		})
	}
}

func TestTopicReadFloorWireRejectsForeignPeer(t *testing.T) {
	m := forumManager(t)
	own := topicRow(11, 20, "Own topic", 3)
	own.ReadInboxMaxID = 105
	foreign := topicRow(12, 77, "Foreign topic", 7)
	foreign.ReadInboxMaxID = 777
	own, foreign = topicFloorWireRoundTrip(t, own), topicFloorWireRoundTrip(t, foreign)
	api := &fakeTopicRPC{pages: []*wire.MessagesForumTopics{{
		Count: 1, Topics: []wire.ForumTopicClass{foreign, own}, Messages: witness(own),
	}}}
	list, err := m.topics(context.Background(), api, live(), "channel:20")
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(list)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("foreign positive floor and own positive floor: %s", raw)
	var data struct {
		Topics []struct {
			ID        int  `json:"id"`
			ReadInbox *int `json:"read_inbox"`
		} `json:"topics"`
	}
	if err := json.Unmarshal(raw, &data); err != nil {
		t.Fatal(err)
	}
	if len(data.Topics) != 1 || data.Topics[0].ID != 11 || data.Topics[0].ReadInbox == nil || *data.Topics[0].ReadInbox != 105 {
		t.Fatalf("foreign row admitted or own floor lost: %s", raw)
	}
}
