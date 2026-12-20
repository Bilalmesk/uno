package ipc

import (
	"context"
	"net/http"
	"net/url"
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
		if len(values) != 1 || (key != "peer" && key != "open" && key != "limit" && key != "cached" && key != "around") {
			return false, false
		}
	}
	// A first-unread landing uses the local bounded window.
	return params.Get("cached") == "1" || params.Get("around") != "", true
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
