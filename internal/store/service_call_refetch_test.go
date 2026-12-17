package store

import "testing"

func TestServiceCallFactsSurviveRefetch(t *testing.T) {
	st := openTest(t)
	const peer, id = "user:5", 91
	started := Message{
		PeerKey: peer, MsgID: id, SenderKey: "user:12", TS: 100,
		MediaKind: "service", MediaJSON: `{"kind":"service","name":"callstarted","call_direction":"in"}`,
	}
	if err := st.InsertServiceMessage(started); err != nil {
		t.Fatal(err)
	}

	ended := started
	ended.MediaJSON = `{"kind":"service","name":"callended","call_direction":"in","duration":75}`
	refill := func(m Message) {
		t.Helper()
		ok, err := st.ApplyRefillIfCurrent(st.CollectRefillEpoch(), func(write func(Message) error) error { return write(m) })
		if !ok || err != nil {
			t.Fatalf("refill: applied=%v, error=%v", ok, err)
		}
	}
	refill(ended)
	want, err := st.GetMessage(peer, id)
	if err != nil || want.MediaJSON != ended.MediaJSON {
		t.Fatalf("ended call did not replace cached start: %+v, %v", want, err)
	}

	for _, stale := range []string{
		started.MediaJSON,                       // a late copy of the active call
		"",                                      // an incomplete reply
		`{"kind":"service","name":"callended"}`, // a legacy row with no facts
		`{"kind":"service","name":"callended","call_direction":"in","duration":10}`,
		ended.MediaJSON,
	} {
		partial := started
		partial.MediaJSON = stale
		refill(partial)
		if got, err := st.GetMessage(peer, id); err != nil || got != want {
			t.Fatalf("refetch of %q changed completed call: got %+v, want %+v, err=%v", stale, got, want, err)
		}
	}
}

func TestServiceCallRefetchEnrichesOnlyCallRows(t *testing.T) {
	for _, tc := range []struct {
		name, mediaKind, mediaJSON, text string
		enrich                           bool
	}{
		{"legacy call", "service", `{"kind":"service","name":"callended"}`, "", true},
		{"gift", "service", `{"kind":"service","name":"gift"}`, "", false},
		{"plain text", "", "", "synthetic nightingale", false},
		{"photo", "photo", `{"kind":"photo"}`, "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			st := openTest(t)
			old := Message{PeerKey: "user:19", MsgID: 8, TS: 100, MediaKind: tc.mediaKind, MediaJSON: tc.mediaJSON, Text: tc.text}
			if err := st.UpsertMessage(old); err != nil {
				t.Fatal(err)
			}
			incoming := Message{PeerKey: old.PeerKey, MsgID: old.MsgID, TS: 100, MediaKind: "service",
				MediaJSON: `{"kind":"service","name":"callended","call_direction":"in","call_reason":"missed"}`}
			if err := st.InsertServiceMessage(incoming); err != nil {
				t.Fatal(err)
			}
			got, err := st.GetMessage(old.PeerKey, old.MsgID)
			wantJSON := old.MediaJSON
			if tc.enrich {
				wantJSON = incoming.MediaJSON
			}
			if err != nil || got.MediaKind != old.MediaKind || got.MediaJSON != wantJSON || got.Text != old.Text {
				t.Fatalf("cached row = %+v, want kind %q, media %q, text %q; err=%v", got, old.MediaKind, wantJSON, old.Text, err)
			}
			if old.Text != "" {
				hits, err := st.SearchPeer("nightingale", old.PeerKey, 10)
				if err != nil || len(hits) != 1 || hits[0].Text != old.Text {
					t.Fatalf("text indexing changed: %+v, %v", hits, err)
				}
			}
		})
	}
}
