package ipc

import (
	"bytes"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"uno/internal/nativeexport"
	"uno/internal/tg"
)

func TestNativeVideoPickerContextIsBoundToExactPipeRoute(t *testing.T) {
	const input = `
{"id":1,"path":"/api/video/save","method":"POST","account_scope":"fixture","picked_video":true}
{"id":2,"path":"/api/video/save","method":"POST","account_scope":"fixture"}
{"id":3,"path":"/api/video/save","method":"POST","picked_video":true}
{"id":4,"path":"/%61pi/video/save","method":"POST","account_scope":"fixture","picked_video":true}
{"id":5,"path":"/api/video/save","method":"GET","account_scope":"fixture","picked_video":true}
`
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(nativeexport.FromPicker(r.Context()))
	})
	var out bytes.Buffer
	if err := Serve(h, tg.NewHub(), strings.NewReader(input), &out); err != nil {
		t.Fatal(err)
	}
	decoder := json.NewDecoder(&out)
	count := 0
	for decoder.More() {
		var reply Response
		if err := decoder.Decode(&reply); err != nil {
			t.Fatal(err)
		}
		if got, want := string(reply.Body) == "true", reply.ID == 1; got != want {
			t.Fatalf("invalid picker authority: %+v", reply)
		}
		count++
	}
	if count != 5 {
		t.Fatalf("received %d responses", count)
	}
}
