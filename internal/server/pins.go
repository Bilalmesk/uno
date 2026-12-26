package server

import (
	"context"
	"errors"
	"net/http"
	"time"

	"uno/internal/tg"
)

// pinListSource answers which messages a chat pins. A field rather than a
// direct call on mgr for the same reason as the rest: what the page shows for
// an offline core or a chat it cannot read is a contract.
type pinListSource interface {
	Pins(context.Context, string) (tg.PinList, error)
}

// handlePins answers a chat's pinned message ids, newest pin first.
//
// The ids only: the bar draws the message it already holds in the history, and
// one it does not hold is fetched by the around-history jump the banner already
// uses. An empty list is a 200 with no ids, because "nothing is pinned" is an
// answer rather than a failure.
func (s *Server) handlePins(w http.ResponseWriter, r *http.Request) {
	peer := r.URL.Query().Get("peer")
	if !validDialogActionPeer(peer) {
		fail(w, http.StatusBadRequest, errors.New("That pin request was not valid."))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	list, err := s.pins.Pins(ctx, peer)
	if err != nil {
		status := http.StatusBadGateway
		if errors.Is(err, tg.ErrPinsOffline) {
			status = http.StatusServiceUnavailable
		}
		fail(w, status, err)
		return
	}
	if list.IDs == nil {
		list.IDs = []int{}
	}
	// Total and complete travel with the ids: the bar names a position, and a
	// list cut short by the page guard must not be shown as the whole of it.
	writeJSON(w, http.StatusOK, list)
}
