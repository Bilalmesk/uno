package store

import "testing"

// The same word, written the two ways a person writes it. Every pair has to find
// the other: a tokenizer treats them as different words, and the default search
// scope is this index, so a miss here is a search that answers "no messages".
func TestArabicSearchFindsTheOtherSpelling(t *testing.T) {
	cases := []struct{ name, sent, typed string }{
		{"the article, typed without it", "الكتاب على الطاولة", "كتاب"},
		{"hamza on the alef, typed bare", "أحمد وصل", "احمد"},
		{"bare alef, typed with hamza", "احمد وصل", "أحمد"},
		{"ta marbuta, typed as ha", "مدرسة كبيرة", "مدرسه"},
		{"the short vowels, typed without", "مُحَمَّد كتب", "محمد"},
		{"tatweel, typed plain", "كتـــاب جديد", "كتاب"},
		{"Arabic-Indic digits, typed as ASCII", "الحلقة ٧ جاهزة", "7"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			st := openTest(t)
			putMessage(t, st, "user:1", 401, c.sent)
			hits, err := st.Search(c.typed, 10)
			if err != nil {
				t.Fatalf("search %q: %v", c.typed, err)
			}
			if len(hits) != 1 || hits[0].Text != c.sent {
				t.Fatalf("typed %q against %q: got %d hits", c.typed, c.sent, len(hits))
			}
		})
	}
}

// The other direction is not symmetric and is not meant to be: typing the
// article does not find a message that does not have it. Telegram's search
// behaves the same way, so this is a decision, not a gap - and it is written
// down here so a later change to the fold does not make it one by accident.
func TestArabicSearchDoesNotInventAWordThatWasNotSent(t *testing.T) {
	st := openTest(t)
	putMessage(t, st, "user:1", 402, "كتاب على الطاولة")

	hits, err := st.Search("الكتاب", 10)
	if err != nil {
		t.Fatalf("search: %v", err)
	}
	if len(hits) != 0 {
		t.Fatalf("typing the article found a message without it: %d hits", len(hits))
	}
}

// Folding is the index's business. The bubble shows what was sent, and a hit has
// to carry that, not the folded copy.
func TestSearchFoldingLeavesTheMessageTextAlone(t *testing.T) {
	st := openTest(t)
	const sent = "مُحَمَّد كتب كتـــاب"
	putMessage(t, st, "user:1", 403, sent)

	hits, err := st.Search("محمد", 10)
	if err != nil {
		t.Fatalf("search: %v", err)
	}
	if len(hits) != 1 {
		t.Fatalf("got %d hits, want 1", len(hits))
	}
	if hits[0].Text != sent {
		t.Fatalf("the hit carries %q, want the text exactly as it was sent", hits[0].Text)
	}
	msgs, err := st.Messages("user:1", 0, 10)
	if err != nil {
		t.Fatalf("messages: %v", err)
	}
	if len(msgs) != 1 || msgs[0].Text != sent {
		t.Fatalf("the stored message is %q, want it untouched", msgs[0].Text)
	}
}

// A word glued to a prefix no fold can undo - the conjunction, the preposition
// and the article at once - is not a word the index holds, so the scan has to
// find it. This is the case a prefix index cannot answer at any fold.
func TestArabicSearchFindsAWordInsideALongerOne(t *testing.T) {
	st := openTest(t)
	putMessage(t, st, "user:1", 404, "وبالكتاب خبر")

	hits, err := st.Search("كتاب", 10)
	if err != nil {
		t.Fatalf("search: %v", err)
	}
	if len(hits) != 1 {
		t.Fatalf("got %d hits for a word inside another, want 1", len(hits))
	}
}

// The result set must not shrink when a message arrives. With one message the
// word index found nothing and the scan found it; with two the index found one,
// and returning only that dropped the hit the search had just started finding.
func TestArabicSearchKeepsEveryHitWhenAnotherMessageArrives(t *testing.T) {
	st := openTest(t)
	putMessage(t, st, "user:1", 409, "وبالكتاب خبر")
	first, err := st.Search("كتاب", 10)
	if err != nil {
		t.Fatalf("search with one message: %v", err)
	}
	if len(first) != 1 || first[0].MsgID != 409 {
		t.Fatalf("with one message: got %d hits, want the one that was sent", len(first))
	}

	putMessage(t, st, "user:1", 410, "كتاب على الطاولة")
	both, err := st.Search("كتاب", 10)
	if err != nil {
		t.Fatalf("search with two messages: %v", err)
	}
	if len(both) != 2 {
		t.Fatalf("a second message removed a hit: got %d hits, want 2", len(both))
	}
	seen := map[int]bool{}
	for _, hit := range both {
		if seen[hit.MsgID] {
			t.Fatalf("message %d came back twice", hit.MsgID)
		}
		seen[hit.MsgID] = true
	}
	if !seen[409] || !seen[410] {
		t.Fatalf("hits are %v, want both 409 and 410", seen)
	}
	// Newest first, the order both queries return and the order the list shows.
	if both[0].MsgID != 410 || both[1].MsgID != 409 {
		t.Fatalf("hits are %d then %d, want newest first", both[0].MsgID, both[1].MsgID)
	}
}

// A page the word index can fill still comes back with no message twice in it,
// now that the scan runs on top of it.
func TestAFullPageComesBackWithoutDuplicates(t *testing.T) {
	st := openTest(t)
	for i := 0; i < 45; i++ {
		putMessage(t, st, "user:1", 500+i, "كتاب رقم")
	}
	hits, err := st.Search("كتاب", 40)
	if err != nil {
		t.Fatalf("search: %v", err)
	}
	if len(hits) != 40 {
		t.Fatalf("got %d hits, want a full page of 40", len(hits))
	}
	seen := map[int]bool{}
	for _, hit := range hits {
		if seen[hit.MsgID] {
			t.Fatalf("message %d came back twice in a full page", hit.MsgID)
		}
		seen[hit.MsgID] = true
	}
}

// A full page of word-index hits plus one newer message only the scan finds: the
// newer one belongs on the page and the oldest index hit does not. Returning the
// index's full page and skipping the scan passes every test above and loses
// exactly this row, so this is the test that keeps the bound from coming back.
func TestAFullPageStillFindsANewerHitTheIndexMissed(t *testing.T) {
	st := openTest(t)
	putMessage(t, st, "user:1", 600, "كتاب رقم واحد")
	putMessage(t, st, "user:1", 601, "كتاب رقم اثنين")
	putMessage(t, st, "user:1", 602, "كتاب رقم ثلاثة")
	// The article is attached, so the tokenizer sees one word and the index has
	// nothing to say about it; the scan finds it inside the text.
	putMessage(t, st, "user:1", 603, "وبالكتاب خبر")

	hits, err := st.Search("كتاب", 3)
	if err != nil {
		t.Fatalf("search: %v", err)
	}
	if len(hits) != 3 {
		t.Fatalf("got %d hits, want a page of 3", len(hits))
	}
	if hits[0].MsgID != 603 {
		t.Fatalf("the newest hit is %d, want 603: the scan's hit was dropped because the index filled the page", hits[0].MsgID)
	}
	if hits[1].MsgID != 602 || hits[2].MsgID != 601 {
		t.Fatalf("hits are %d, %d after the newest, want 602 then 601", hits[1].MsgID, hits[2].MsgID)
	}
}

// The answer is the union, so a word inside a longer word is found even when the
// word index has something to say: "deploy" finds "redeploy" as well as
// "deploy". That is what Telegram does, and it is the visible behaviour now that
// the two answers are merged.
func TestASearchFindsAWordInsideAnotherWord(t *testing.T) {
	st := openTest(t)
	putMessage(t, st, "user:1", 405, "deploy is green")
	putMessage(t, st, "user:1", 406, "the redeploy finished")

	hits, err := st.Search("deploy", 10)
	if err != nil {
		t.Fatalf("search: %v", err)
	}
	if len(hits) != 2 {
		t.Fatalf("got %d hits, want both the word and the longer word it sits in", len(hits))
	}
}

// The two layers are pinned apart: the word index is the fast path and matches
// from the start of a word, the scan is what widens it. An index that quietly
// started matching substrings would be a silent cost, so it is a test.
func TestTheWordIndexMatchesFromTheStartOfAWord(t *testing.T) {
	st := openTest(t)
	putMessage(t, st, "user:1", 407, "deploy is green")
	putMessage(t, st, "user:1", 408, "the redeploy finished")

	hits, err := st.searchPeerWords("deploy", "", 10)
	if err != nil {
		t.Fatalf("index search: %v", err)
	}
	if len(hits) != 1 || hits[0].MsgID != 407 {
		t.Fatalf("the word index returned %d hits, want only the one whose word starts with it", len(hits))
	}
}

// A cache written before the index was folded has to be rebuilt on open, or the
// fix only helps messages that arrive after the upgrade.
func TestAnExistingIndexIsFoldedOnOpen(t *testing.T) {
	path := t.TempDir() + "/uno.db"
	st, err := Open(path)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	putMessage(t, st, "user:1", 407, "مُحَمَّد كتب")
	// Put the index back the way an older build left it: raw text, no marker.
	if _, err := st.db.Exec(`UPDATE messages_fts SET text = ? WHERE msg_id = 407`, "مُحَمَّد كتب"); err != nil {
		t.Fatalf("restore the raw index: %v", err)
	}
	if _, err := st.db.Exec(`DELETE FROM kv WHERE k = 'search_fold'`); err != nil {
		t.Fatalf("clear the marker: %v", err)
	}
	var raw string
	if err := st.db.QueryRow(`SELECT text FROM messages_fts WHERE msg_id = 407`).Scan(&raw); err != nil {
		t.Fatalf("read the raw index: %v", err)
	}
	if raw != "مُحَمَّد كتب" {
		t.Fatalf("the fixture is not raw: %q", raw)
	}
	if err := st.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}

	st, err = Open(path)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer st.Close()
	var folded string
	if err := st.db.QueryRow(`SELECT text FROM messages_fts WHERE msg_id = 407`).Scan(&folded); err != nil {
		t.Fatalf("read the rebuilt index: %v", err)
	}
	if folded != "محمد كتب" {
		t.Fatalf("the index was not folded on open: %q", folded)
	}
	hits, err := st.Search("محمد", 10)
	if err != nil {
		t.Fatalf("search after the rebuild: %v", err)
	}
	if len(hits) != 1 || hits[0].Text != "مُحَمَّد كتب" {
		t.Fatalf("the rebuilt index did not find the message: %d hits", len(hits))
	}
}

// A second open must not reindex: the marker is what makes this a one-time cost.
func TestTheIndexIsNotRebuiltTwice(t *testing.T) {
	path := t.TempDir() + "/uno.db"
	st, err := Open(path)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	putMessage(t, st, "user:1", 408, "مرحبا")
	if _, err := st.db.Exec(`INSERT INTO messages_fts (text, peer_key, msg_id) VALUES ('sentinel', 'user:9', 900)`); err != nil {
		t.Fatalf("insert the sentinel: %v", err)
	}
	if err := st.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}
	st, err = Open(path)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer st.Close()
	// The sentinel exists only in the index, not in messages: a rebuild would
	// drop it, and the marker is what says there is nothing to rebuild.
	var count int
	if err := st.db.QueryRow(`SELECT COUNT(*) FROM messages_fts WHERE msg_id = 900`).Scan(&count); err != nil {
		t.Fatalf("count the sentinel: %v", err)
	}
	if count != 1 {
		t.Fatalf("the index was rebuilt again on a cache that already matched")
	}
}
