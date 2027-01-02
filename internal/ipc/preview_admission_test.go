package ipc

import "testing"

// The overflow slots exist for the thumbnail a visible row asks for. Anything
// else - a full-media read, a malformed request, a repeated parameter - has to
// wait in the ordinary pool, or two such requests can starve every preview the
// slots were reserved for.
func TestPreviewOverflowAdmitsOnlyVisibleThumbnails(t *testing.T) {
	for _, tc := range []struct {
		path string
		want bool
	}{
		{"/api/media-b64?peer=user:7&id=42&thumb=1", true},
		{"/api/media-b64?peer=channel:901&id=9&thumb=1&rev=17", true},
		{"/api/media-b64?peer=chat:12&id=1&thumb=1", true},
		// A full-media read is not a preview.
		{"/api/media-b64?peer=user:7&id=42", false},
		{"/api/media-b64?peer=user:7&id=42&auto=1", false},
		{"/api/media-b64?peer=user:7&id=42&thumb=0", false},
		{"/api/media-b64?peer=user:7&id=42&thumb=2", false},
		// A repeated parameter is not the request any row makes.
		{"/api/media-b64?peer=user:7&id=42&thumb=1&thumb=1", false},
		{"/api/media-b64?peer=user:7&peer=user:8&id=42&thumb=1", false},
		// Off-shape keys and values.
		{"/api/media-b64?peer=user:7&id=42&thumb=1&size=full", false},
		{"/api/media-b64?peer=&id=42&thumb=1", false},
		{"/api/media-b64?peer=user:&id=42&thumb=1", false},
		{"/api/media-b64?peer=user:0&id=42&thumb=1", false},
		{"/api/media-b64?peer=bot:7&id=42&thumb=1", false},
		{"/api/media-b64?peer=user:7&id=&thumb=1", false},
		{"/api/media-b64?peer=user:7&id=-1&thumb=1", false},
		{"/api/media-b64?peer=user:7&id=abc&thumb=1", false},
		{"/api/media-b64?peer=user:7&id=42&thumb=1&rev=abc", false},
		// Not the preview route at all.
		{"/api/media-b64", false},
		{"/api/avatar?peer=user:7&id=42&thumb=1", false},
		{"/api/media-b64?peer=user:7&id=42&thumb=1#fragment", false},
		{"/api/media-b64?%zz", false},
	} {
		if got := visibleThumbnailPath(tc.path); got != tc.want {
			t.Errorf("visibleThumbnailPath(%q) = %v, want %v", tc.path, got, tc.want)
		}
	}
}
