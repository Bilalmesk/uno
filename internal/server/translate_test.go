package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"uno/internal/tg"
)

type fakeTranslator struct {
	peer    string
	ids     []int
	lang    string
	sources map[int]tg.TranslateRevision
	texts   []string
	err     error
	calls   int
}

func (f *fakeTranslator) TranslateMessages(_ context.Context, peer string, ids []int, toLang string, sources map[int]tg.TranslateRevision) ([]string, error) {
	f.calls++
	f.peer, f.ids, f.lang, f.sources = peer, ids, toLang, sources
	if f.err != nil {
		return nil, f.err
	}
	return f.texts, nil
}

func postTranslate(t *testing.T, f *fakeTranslator, body string) *httptest.ResponseRecorder {
	t.Helper()
	s := &Server{translate: f}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/translate", s.handleTranslate)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/translate", strings.NewReader(body)))
	return rec
}

func translatedTexts(t *testing.T, rec *httptest.ResponseRecorder) map[string]string {
	t.Helper()
	var body struct {
		Texts map[string]string `json:"texts"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("answer %q: %v", rec.Body.String(), err)
	}
	return body.Texts
}

func TestTranslateRouteAnswersEachMessage(t *testing.T) {
	f := &fakeTranslator{texts: []string{"bonjour", "au revoir"}}
	rec := postTranslate(t, f, `{"peer":"channel:7","ids":[11,12],"to_lang":"fr","sources":{"11":{"text":"hello","edit_ts":5},"12":{"text":"goodbye","edit_ts":0}}}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("translate: %d %s", rec.Code, rec.Body.String())
	}
	if f.peer != "channel:7" || f.lang != "fr" || len(f.ids) != 2 || f.ids[0] != 11 || f.ids[1] != 12 || f.sources[11].Text != "hello" || f.sources[11].EditTS != 5 {
		t.Fatalf("asked %q %v %q", f.peer, f.ids, f.lang)
	}
	texts := translatedTexts(t, rec)
	if texts["11"] != "bonjour" || texts["12"] != "au revoir" {
		t.Fatalf("texts = %v", texts)
	}
}

func TestTranslateRouteAsksOncePerMessage(t *testing.T) {
	f := &fakeTranslator{texts: []string{"once", "twice"}}
	rec := postTranslate(t, f, `{"peer":"user:1","ids":[5,5,6],"to_lang":"ar","sources":{"5":{"text":"one","edit_ts":0},"6":{"text":"two","edit_ts":1}}}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("translate: %d %s", rec.Code, rec.Body.String())
	}
	if len(f.ids) != 2 || f.ids[0] != 5 || f.ids[1] != 6 {
		t.Fatalf("asked for %v, want one call per message", f.ids)
	}
	texts := translatedTexts(t, rec)
	if texts["5"] != "once" || texts["6"] != "twice" {
		t.Fatalf("texts = %v", texts)
	}
}

func TestTranslateRouteRefusesWhatTheCoreWould(t *testing.T) {
	f := &fakeTranslator{texts: []string{"x"}}
	cases := []struct{ name, body string }{
		{name: "no peer", body: `{"ids":[1],"to_lang":"ar"}`},
		{name: "a peer that is not a chat", body: `{"peer":"nonsense","ids":[1],"to_lang":"ar"}`},
		{name: "no ids", body: `{"peer":"user:1","ids":[],"to_lang":"ar"}`},
		{name: "a zero id", body: `{"peer":"user:1","ids":[0],"to_lang":"ar"}`},
		{name: "more ids than one call carries", body: `{"peer":"user:1","ids":[1,2,3,4,5,6,7,8,9,10,11],"to_lang":"ar"}`},
		{name: "missing source", body: `{"peer":"user:1","ids":[1],"to_lang":"ar"}`},
		{name: "source for another id", body: `{"peer":"user:1","ids":[1],"to_lang":"ar","sources":{"2":{"text":"one","edit_ts":0}}}`},
		{name: "source too long", body: `{"peer":"user:1","ids":[1],"to_lang":"ar","sources":{"1":{"text":"` + strings.Repeat("x", 16385) + `"}}}`},
		{name: "a field the route does not know", body: `{"peer":"user:1","ids":[1],"to_lang":"ar","extra":true}`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := postTranslate(t, f, tc.body)
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("%s: %d %s", tc.name, rec.Code, rec.Body.String())
			}
			if f.calls != 0 {
				t.Fatalf("%s reached the core", tc.name)
			}
		})
	}
}

func TestTranslateRouteSaysWhyItCouldNot(t *testing.T) {
	// An offline core is a 503: the page offers the action again rather than
	// showing a failure that looks permanent.
	rec := postTranslate(t, &fakeTranslator{err: tg.ErrTranslateOffline}, `{"peer":"user:1","ids":[1],"to_lang":"ar","sources":{"1":{"text":"one","edit_ts":0}}}`)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("offline: %d %s", rec.Code, rec.Body.String())
	}
	// A language the core refuses is the page's own mistake, so it is a 400.
	rec = postTranslate(t, &fakeTranslator{err: tg.ErrTranslateTarget}, `{"peer":"user:1","ids":[1],"to_lang":"ar","sources":{"1":{"text":"one","edit_ts":0}}}`)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("language: %d %s", rec.Code, rec.Body.String())
	}
	stale := postTranslate(t, &fakeTranslator{err: tg.ErrTranslateSource}, `{"peer":"user:1","ids":[1],"to_lang":"ar","sources":{"1":{"text":"one","edit_ts":0}}}`)
	if stale.Code != http.StatusConflict || strings.Contains(stale.Body.String(), `"texts"`) {
		t.Fatalf("stale source: %d %s", stale.Code, stale.Body.String())
	}
	// The service refusing the account is nobody's mistake here: it is reported
	// with the sentence the core wrote.
	f := &fakeTranslator{err: tg.ErrTranslateUnavailable}
	rec = postTranslate(t, f, `{"peer":"user:1","ids":[1],"to_lang":"ar","sources":{"1":{"text":"one","edit_ts":0}}}`)
	if rec.Code != http.StatusBadGateway || !strings.Contains(rec.Body.String(), "translate for this account") {
		t.Fatalf("refusal: %d %s", rec.Code, rec.Body.String())
	}
	// A short answer is refused rather than mapped onto the wrong messages.
	short := &fakeTranslator{texts: []string{"only one"}}
	rec = postTranslate(t, short, `{"peer":"user:1","ids":[1,2],"to_lang":"ar","sources":{"1":{"text":"one","edit_ts":0},"2":{"text":"two","edit_ts":0}}}`)
	if rec.Code != http.StatusBadGateway {
		t.Fatalf("short answer: %d %s", rec.Code, rec.Body.String())
	}
}

func TestTranslateRouteAcceptsOnlyCanonicalVisibleCaptionProvenance(t *testing.T) {
	f := &fakeTranslator{texts: []string{"translated"}}
	rec := postTranslate(t, f, `{"peer":"channel:7","ids":[11],"to_lang":"fr","sources":{"11":{"text":"hello","edit_ts":5,"entities":"[{\"t\":\"bold\",\"o\":0,\"l\":5}]","media_kind":"file"}}}`)
	if rec.Code != http.StatusOK || f.calls != 1 || f.sources[11].MediaKind != "file" ||
		f.sources[11].Entities != `[{"t":"bold","o":0,"l":5}]` {
		t.Fatalf("caption source: %d %s", rec.Code, rec.Body.String())
	}
	for _, raw := range []string{
		`{"text":"hello","edit_ts":5,"entities":"[{\"t\":\"spoiler\",\"o\":0,\"l\":5}]","media_kind":"file"}`,
		`{"text":"hello","edit_ts":5,"entities":"[]","media_kind":"poll"}`,
		`{"text":"hello","edit_ts":5,"entities":"[]","media_kind":"file","media_json":"DUMMY-REF"}`,
	} {
		rec := postTranslate(t, f, `{"peer":"channel:7","ids":[11],"to_lang":"fr","sources":{"11":`+raw+`}}`)
		if rec.Code != http.StatusBadRequest || f.calls != 1 {
			t.Fatalf("invalid source reached core: %d %s", rec.Code, rec.Body.String())
		}
	}
}
