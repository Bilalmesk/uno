package tmdb

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSearchLocalizedTitleAndPrivacy(t *testing.T) {
	token := "header.payload.signature"
	const query = "اختبار + & title"
	stub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		if r.URL.Path != "/search/tv" || q.Get("query") != query || q.Get("language") != "ar" || q.Get("include_adult") != "false" || q.Get("year") != "2024" || r.Header.Get("Authorization") != "Bearer "+token || q.Has("api_key") {
			t.Errorf("wrong request: %s %v", r.URL.Path, q)
		}
		fmt.Fprint(w, `{"results":[{"id":1,"name":"Other"},{"id":2,"name":"Alternate","original_name":"اختبار title","first_air_date":"2024-01-03","overview":"summary"},{"id":3,"name":"Blocked","adult":true}]}`)
	}))
	defer stub.Close()
	c := New()
	c.base = stub.URL
	got, err := c.Search(context.Background(), token, "tv", query, "ar", 2024)
	if err != nil || len(got) != 2 || got[0].ID != 2 || got[0].Year != 2024 || got[0].Overview != "summary" {
		t.Fatalf("search = %+v, %v", got, err)
	}
}

func TestSearchFailureNeverEchoesQueryOrCredential(t *testing.T) {
	key := strings.Repeat("a", 32)
	calls := 0
	stub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if calls > 1 {
			t.Error("redirect followed")
			return
		}
		if r.URL.Path != "/search/movie" || r.URL.Query().Get("api_key") != key || r.Header.Get("Authorization") != "" {
			t.Error("wrong movie authentication")
		}
		http.Redirect(w, r, "/other?secret="+key, http.StatusFound)
	}))
	defer stub.Close()
	c := New()
	c.base = stub.URL
	_, err := c.Search(context.Background(), key, "movie", "private title", "en", 0)
	if err != ErrUnavailable || calls != 1 {
		t.Fatalf("redirect: %v, %d calls", err, calls)
	}
}
