package store

import (
	"database/sql"
	"path/filepath"
	"testing"
)

// A channel post keeps its view and comment counters through the cache, a
// partial copy without them does not blank them, and a live view update moves
// the counter forward only.
func TestMessageCountersSurvivePartialCopies(t *testing.T) {
	// A pre-upgrade cache has no counter columns yet.
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(schema + `INSERT INTO messages(peer_key,msg_id,sender_key,text) VALUES('channel:10',42,'channel:10','post')`); err != nil {
		t.Fatal(err)
	}
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	old, err := st.GetMessage("channel:10", 42)
	if err != nil || old.Views != 0 || old.Replies != 0 {
		t.Fatalf("legacy row counters: %+v, %v", old, err)
	}

	// Full copy from history: both counters.
	old.Views, old.Replies = 1234, 7
	if err := st.UpsertMessage(old); err != nil {
		t.Fatal(err)
	}
	got, err := st.GetMessage("channel:10", 42)
	if err != nil || got.Views != 1234 || got.Replies != 7 {
		t.Fatalf("stored counters: %+v, %v", got, err)
	}

	// A bare edit arrives without either counter. It must not erase them.
	partial := got
	partial.Text = "post, edited"
	partial.EditTS = 10
	partial.Views, partial.Replies = 0, 0
	if err := st.UpsertMessage(partial); err != nil {
		t.Fatal(err)
	}
	got, err = st.GetMessage("channel:10", 42)
	if err != nil || got.Text != "post, edited" || got.Views != 1234 || got.Replies != 7 {
		t.Fatalf("partial copy blanked counters: %+v, %v", got, err)
	}

	// A newer history copy with higher counters replaces them.
	got.Views, got.Replies = 1300, 9
	if err := st.UpsertMessage(got); err != nil {
		t.Fatal(err)
	}
	if fresh, err := st.GetMessage("channel:10", 42); err != nil || fresh.Views != 1300 || fresh.Replies != 9 {
		t.Fatalf("raised counters: %+v, %v", fresh, err)
	}

	// Live view update: moves up, never down, and reports what changed.
	if changed, err := st.SetMessageViews("channel:10", 42, 1350); err != nil || !changed {
		t.Fatalf("view increase: changed=%v err=%v", changed, err)
	}
	if changed, err := st.SetMessageViews("channel:10", 42, 1200); err != nil || changed {
		t.Fatalf("stale lower count must be ignored: changed=%v err=%v", changed, err)
	}
	if changed, err := st.SetMessageViews("channel:10", 99, 500); err != nil || changed {
		t.Fatalf("missing row must be a quiet no-op: changed=%v err=%v", changed, err)
	}
	if after, err := st.GetMessage("channel:10", 42); err != nil || after.Views != 1350 || after.Text != "post, edited" {
		t.Fatalf("after live views: %+v, %v", after, err)
	}

	// The shared projection carries the counters to every reader.
	rows, err := st.Messages("channel:10", 0, 50)
	if err != nil || len(rows) != 1 || rows[0].Views != 1350 || rows[0].Replies != 9 {
		t.Fatalf("Messages projection: %+v, %v", rows, err)
	}

	// A delayed history response may predate a live view update. Even a
	// higher edit revision can carry an old count or omit it altogether.
	for _, step := range []struct{ edit, views, want int }{
		{9, 1200, 1350},
		{10, 0, 1350},
		{11, 1250, 1350},
		{11, 1400, 1400},
	} {
		snapshot := got
		snapshot.EditTS, snapshot.Views, snapshot.Replies = int64(step.edit), step.views, 0
		if err := st.UpsertMessage(snapshot); err != nil {
			t.Fatal(err)
		}
		one, err := st.GetMessage("channel:10", 42)
		if err != nil || one.Views != step.want || one.Replies != 9 {
			t.Fatalf("GetMessage after %+v: %+v, %v", step, one, err)
		}
		page, err := st.Messages("channel:10", 0, 50)
		if err != nil || len(page) != 1 || page[0].Views != step.want || page[0].Replies != 9 {
			t.Fatalf("Messages after %+v: %+v, %v", step, page, err)
		}
	}
}

// The comments flag says what kind of count Replies holds, so it has to travel
// with the count: it survives a copy that carries no counter, and a copy that
// carries a counter decides it.
func TestMessageCommentsFlagFollowsTheCount(t *testing.T) {
	path := filepath.Join(t.TempDir(), "comments.db")
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	m := Message{PeerKey: "channel:10", MsgID: 42, SenderKey: "channel:10", Text: "post"}
	if err := st.UpsertMessage(m); err != nil {
		t.Fatal(err)
	}
	if got, err := st.GetMessage("channel:10", 42); err != nil || got.Comments {
		t.Fatalf("a post with no counter reports comments: %+v, %v", got, err)
	}

	m.Replies, m.Comments = 7, true
	if err := st.UpsertMessage(m); err != nil {
		t.Fatal(err)
	}
	got, err := st.GetMessage("channel:10", 42)
	if err != nil || got.Replies != 7 || !got.Comments {
		t.Fatalf("comments flag stored: %+v, %v", got, err)
	}

	// A copy with no counter keeps both, so a bare edit cannot turn a post's
	// comments into a forum topic's replies.
	bare := got
	bare.Text = "post, edited"
	bare.EditTS = 10
	bare.Replies, bare.Comments = 0, false
	if err := st.UpsertMessage(bare); err != nil {
		t.Fatal(err)
	}
	got, err = st.GetMessage("channel:10", 42)
	if err != nil || got.Replies != 7 || !got.Comments {
		t.Fatalf("a copy without a counter dropped the flag: %+v, %v", got, err)
	}

	// A copy that does carry a counter says what it is, so the same chat can
	// hold a forum topic whose replies are not comments.
	got.Replies, got.Comments = 9, false
	if err := st.UpsertMessage(got); err != nil {
		t.Fatal(err)
	}
	if fresh, err := st.GetMessage("channel:10", 42); err != nil || fresh.Replies != 9 || fresh.Comments {
		t.Fatalf("a counted copy did not clear the flag: %+v, %v", fresh, err)
	}
}
