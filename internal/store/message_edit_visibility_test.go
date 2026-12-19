package store

import "testing"

func TestEditVisibilityTravelsWithTheExactRevision(t *testing.T) {
	st := openTest(t)
	hide, show := true, false
	m := Message{PeerKey: "user:4", MsgID: 17, EditTS: 120, Text: "only this content"}
	check := func(want *bool) {
		t.Helper()
		must := func(got Message) {
			t.Helper()
			if got.EditTS != m.EditTS || (got.EditHide == nil) != (want == nil) ||
				(want != nil && *got.EditHide != *want) {
				t.Fatalf("edit revision %d visibility = %v, want %v", got.EditTS, got.EditHide, want)
			}
		}
		one, err := st.GetMessage(m.PeerKey, m.MsgID)
		if err != nil {
			t.Fatal(err)
		}
		must(one)
		list, err := st.Messages(m.PeerKey, 0, 4)
		if err != nil || len(list) != 1 {
			t.Fatalf("history: %v, %v", list, err)
		}
		must(list[0])
		around, err := st.MessagesAround(m.PeerKey, m.MsgID, 1)
		if err != nil || len(around) != 1 {
			t.Fatalf("around: %v, %v", around, err)
		}
		must(around[0])
		hits, err := st.SearchPeer("content", m.PeerKey, 4)
		if err != nil || len(hits) != 1 {
			t.Fatalf("search: %v, %v", hits, err)
		}
		must(hits[0].Message)
	}
	putEditFixture(t, st, m)
	check(nil)
	m.EditHide = &hide
	putEditFixture(t, st, m)
	check(&hide)
	for _, rev := range []int64{110, 120} {
		older := m
		older.EditTS, older.EditHide = rev, &show
		putEditFixture(t, st, older)
		check(&hide)
	}
	m.EditTS, m.EditHide = 130, &show
	putEditFixture(t, st, m)
	check(&show)
}
