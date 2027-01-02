package ipc

import (
	"context"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
)

// Only selecting a conversation may replace a previous open. Paging,
// search results and access verification retain their own request lifetimes.
func chatOpen(req Request) (local, ok bool) {
	if req.Scope == "" || methodOf(req) != http.MethodGet || len(req.Path) > 512 ||
		!strings.HasPrefix(req.Path, "/api/messages?") || (len(req.Body) != 0 && string(req.Body) != "null") {
		return false, false
	}
	params, err := url.ParseQuery(strings.TrimPrefix(req.Path, "/api/messages?"))
	if err != nil || params.Get("open") != "1" || params.Get("peer") == "" {
		return false, false
	}
	for key, values := range params {
		if len(values) != 1 {
			return false, false
		}
		switch key {
		case "peer", "open", "limit", "cached":
		case "around", "topic":
			if id, err := strconv.ParseInt(values[0], 10, 32); err != nil || id <= 0 {
				return false, false
			}
		case "refill":
			if values[0] != "1" || !params.Has("around") || params.Has("cached") {
				return false, false
			}
		default:
			return false, false
		}
	}
	// An unread refill and a forum topic can wait on Telegram. Never let
	// either block a later selection's disk-only preview.
	if params.Has("refill") || params.Has("topic") {
		return false, true
	}
	return params.Get("cached") == "1" || params.Get("around") != "", true
}

// Only the visible conversation requests this list. Keep it independent
// of the history reader so one cannot supersede the other.
func chatPins(req Request) bool {
	if req.Scope == "" || methodOf(req) != http.MethodGet || len(req.Path) > 512 ||
		!strings.HasPrefix(req.Path, "/api/pins?") || (len(req.Body) != 0 && string(req.Body) != "null") {
		return false
	}
	q, err := url.ParseQuery(strings.TrimPrefix(req.Path, "/api/pins?"))
	return err == nil && len(q) == 1 && len(q["peer"]) == 1 && q.Get("peer") != ""
}

type chatRead struct {
	req    Request
	ctx    context.Context
	cancel context.CancelFunc
}

// One worker, one waiting request. Only the pipe reader changes latest or
// offers work. A slow handler can delay one refresh but cannot fill the
// ordinary request pool with history for chats the reader already left.
type chatReader struct {
	next       chan chatRead
	latest     chatRead
	superseded func(Request)
}

func newChatReader(wg *sync.WaitGroup, handle func(context.Context, Request), superseded func(Request)) *chatReader {
	q := &chatReader{next: make(chan chatRead, 1), superseded: superseded}
	wg.Add(1)
	go func() {
		defer wg.Done()
		for job := range q.next {
			handle(job.ctx, job.req)
			job.cancel()
		}
	}()
	return q
}

func (q *chatReader) offer(req Request) bool {
	if old := q.latest; old.cancel != nil {
		if old.req.Scope != req.Scope && old.ctx.Err() == nil {
			return false // A different profile cannot cancel this one.
		}
		old.cancel()
	}
	select {
	case skipped := <-q.next:
		q.superseded(skipped.req)
	default:
	}
	ctx, cancel := context.WithCancel(context.Background())
	q.latest = chatRead{req: req, ctx: ctx, cancel: cancel}
	q.next <- q.latest
	return true
}
