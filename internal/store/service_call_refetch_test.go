package store

import "testing"

// A call's facts change while the call is happening: the service message
// arrives when it connects and is written again when it ends, so the same
// message ID is fetched twice with different content. The card can only be
// right if the second write replaces the first, and a fetch that arrives
// without the facts must not erase the ones already there.
func TestServiceCallFactsSurviveRefetch(t *testing.T) {
	st := openTest(t)
	const peer, id = "user:5", 91
	started := Message{
		PeerKey: peer, MsgID: id, SenderKey: "user:12", TS: 100,
		MediaKind: "service", MediaJSON: `{"kind":"service","name":"callstarted","call_direction":"in"}`,
	}
	if err := st.UpsertMessage(started); err != nil {
		t.Fatal(err)
	}

	// The same call, now ended and answered for 75 seconds.
	ended := started
	ended.MediaJSON = `{"kind":"service","name":"callended","call_direction":"in","duration":75}`
	if err := st.UpsertMessage(ended); err != nil {
		t.Fatal(err)
	}
	got, err := st.GetMessage(peer, id)
	if err != nil {
		t.Fatal(err)
	}
	if got.MediaJSON != ended.MediaJSON {
		t.Fatalf("a refetched call kept stale facts: got %q want %q", got.MediaJSON, ended.MediaJSON)
	}

	// A refetch that carries no facts at all leaves the ones already stored:
	// an empty payload is a partial copy, not a call that forgot what it was.
	partial := started
	partial.MediaJSON = ""
	if err := st.UpsertMessage(partial); err != nil {
		t.Fatal(err)
	}
	got, err = st.GetMessage(peer, id)
	if err != nil {
		t.Fatal(err)
	}
	if got.MediaJSON != ended.MediaJSON {
		t.Fatalf("a partial refetch erased the call: got %q want %q", got.MediaJSON, ended.MediaJSON)
	}

	// And the same call fetched again with the same facts renders the same
	// row, byte for byte: a call that is refetched must not drift.
	if err := st.UpsertMessage(ended); err != nil {
		t.Fatal(err)
	}
	again, err := st.GetMessage(peer, id)
	if err != nil {
		t.Fatal(err)
	}
	if again != got {
		t.Fatalf("a second identical refetch changed the row:\nfirst %+v\nagain %+v", got, again)
	}
}
