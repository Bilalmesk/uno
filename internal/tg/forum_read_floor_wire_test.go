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
		{"maximum signed wire floor", false, 1<<31 - 1, 0, true},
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
			if tc.short {
				if len(projected.Topics) != 0 || list.Complete {
					t.Fatalf("reduced row admitted or claimed complete: %s", raw)
				}
				return
			}
			if len(projected.Topics) != 1 {
				t.Fatalf("unexpected rows: %s", raw)
			}
			got := projected.Topics[0]
			floor, present := got["read_inbox"]
			known := present && string(floor) != "null"
			if !tc.wantKnown && (!present || string(floor) != "null") {
				t.Errorf("invalid full floor must be explicit null: %s", raw)
			}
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

func TestTopicReadFloorWireMixedReducedCursor(t *testing.T) {
	for _, recoverFull := range []bool{false, true} {
		name := "incomplete"
		if recoverFull {
			name = "recovered"
		}
		t.Run(name, func(t *testing.T) {
			m := forumManager(t)
			full := topicRow(11, 20, "Full", 1)
			full.ReadInboxMaxID = 105
			short := topicRow(12, 20, "Reduced", 9)
			short.SetShort(true)
			short.ReadInboxMaxID = 999
			full, short = topicFloorWireRoundTrip(t, full), topicFloorWireRoundTrip(t, short)
			page1 := &wire.MessagesForumTopics{Count: 2, Topics: []wire.ForumTopicClass{full, short}, Messages: witness(full, short)}
			page2 := &wire.MessagesForumTopics{Count: 2, Topics: []wire.ForumTopicClass{short}, Messages: witness(short)}
			if recoverFull {
				recovered := topicRow(12, 20, "Verified full", 3)
				recovered.ReadInboxMaxID = 0
				recovered = topicFloorWireRoundTrip(t, recovered)
				page2 = &wire.MessagesForumTopics{Count: 2, Topics: []wire.ForumTopicClass{recovered}, Messages: witness(recovered)}
			}
			api := &fakeTopicRPC{pages: []*wire.MessagesForumTopics{page1, page2}}
			list, err := m.topics(context.Background(), api, live(), "channel:20")
			if err != nil {
				t.Fatal(err)
			}
			raw, _ := json.Marshal(list)
			t.Logf("mixed list recoverFull=%v: %s", recoverFull, raw)
			if len(api.calls) != 2 || api.calls[1].OffsetTopic != 11 || api.calls[1].OffsetID != 110 || api.calls[1].OffsetDate != 2110 {
				t.Fatalf("cursor advanced using reduced row: %+v", api.calls)
			}
			if !recoverFull {
				if list.Complete || len(list.Topics) != 1 || list.Topics[0].ID != 11 {
					t.Fatalf("counted reduced topic falsely complete: %s", raw)
				}
			} else if !list.Complete || len(list.Topics) != 2 || list.Topics[1].ID != 12 ||
				list.Topics[1].ReadInbox == nil || *list.Topics[1].ReadInbox != 0 {
				t.Fatalf("later full row was not recovered: %s", raw)
			}
		})
	}
}

// Observations, not extra protocol assertions: a malformed count is still
// transported, and a read marker greater than the last message is retained.
// The latter is not assumed invalid (deletions can move the last message).
func TestTopicReadFloorWireBoundaryObservations(t *testing.T) {
	m := forumManager(t)
	row := topicRow(11, 20, "An observation", -1)
	row.ReadInboxMaxID = 125
	row = topicFloorWireRoundTrip(t, row)
	api := &fakeTopicRPC{pages: []*wire.MessagesForumTopics{{
		Count: 1, Topics: []wire.ForumTopicClass{row}, Messages: witness(row),
	}}}
	list, err := m.topics(context.Background(), api, live(), "channel:20")
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(list)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("malformed count and floor above top observation: %s", raw)
}
