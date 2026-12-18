package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"testing"
)

func putPoll(t *testing.T, st *Store, peerKey string, msgID int, pollID int64) {
	t.Helper()
	media, err := json.Marshal(map[string]any{
		"kind": "poll",
		"poll": map[string]any{"id": pollID, "question": "Where do we eat?"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertMessage(Message{PeerKey: peerKey, MsgID: msgID, TS: 20, MediaKind: "poll", MediaJSON: string(media)}); err != nil {
		t.Fatalf("upsert poll message: %v", err)
	}
}

func replacePoll(existing string) (string, error) {
	info := map[string]any{}
	if err := json.Unmarshal([]byte(existing), &info); err != nil {
		return "", err
	}
	info["poll"] = map[string]any{"id": 9001, "question": "Where do we eat?", "results": map[string]any{"total": 4}}
	out, err := json.Marshal(info)
	return string(out), err
}

func TestUpdateMessagePollAppliesToALiveRow(t *testing.T) {
	st := openTest(t)
	putPoll(t, st, "user:4", 11, 9001)
	merged, ok, err := st.UpdateMessagePoll("user:4", 11, replacePoll)
	if err != nil || !ok {
		t.Fatalf("update: ok=%v err=%v", ok, err)
	}
	stored, err := st.GetMessage("user:4", 11)
	if err != nil {
		t.Fatal(err)
	}
	if stored.MediaJSON != merged {
		t.Fatalf("stored media = %q, want the merged write", stored.MediaJSON)
	}
}

// A message deleted between the vote and its answer stays deleted: the write
// must not resurrect the row the reader had already seen go.
func TestUpdateMessagePollDoesNotRestoreADeletedRow(t *testing.T) {
	st := openTest(t)
	putPoll(t, st, "user:4", 11, 9001)
	if err := st.DeleteMessage("user:4", 11); err != nil {
		t.Fatal(err)
	}
	if _, ok, err := st.UpdateMessagePoll("user:4", 11, replacePoll); ok || err != nil {
		t.Fatalf("update on a deleted row: ok=%v err=%v", ok, err)
	}
	if _, err := st.GetMessage("user:4", 11); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("the deleted message came back: %v", err)
	}
}

func TestUpdateMessagePollIgnoresAMessageThatIsNotAPoll(t *testing.T) {
	st := openTest(t)
	putMessage(t, st, "user:4", 12, "just text")
	if _, ok, err := st.UpdateMessagePoll("user:4", 12, replacePoll); ok || err != nil {
		t.Fatalf("update on a text message: ok=%v err=%v", ok, err)
	}
}
