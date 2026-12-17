package server

import (
	"encoding/json"
	"errors"
	"net/http/httptest"
	"testing"

	"uno/internal/tg"
)

func TestChannelJoinRefusalCodes(t *testing.T) {
	for err, code := range map[error]string{
		tg.ErrJoinLimit:                 "join_limit",
		tg.ErrJoinRestricted:            "join_restricted",
		tg.ErrJoinUnconfirmed:           "join_unconfirmed",
		errors.New("temporary failure"): "",
	} {
		w := httptest.NewRecorder()
		failChannelJoin(w, err)
		var reply map[string]string
		if w.Code != 502 || json.Unmarshal(w.Body.Bytes(), &reply) != nil || reply["code"] != code || reply["error"] != err.Error() {
			t.Fatalf("unexpected %d: %s", w.Code, w.Body.String())
		}
	}
}
