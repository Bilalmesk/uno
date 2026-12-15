package diag

import (
	"strings"
	"testing"
)

func TestRedactMasksTheThingsThatMustNotTravel(t *testing.T) {
	cases := []struct {
		name string
		in   string
		want []string // every one of these must be gone
		kept []string // every one of these must survive
	}{
		{
			name: "a media url keeps its host and loses its access hash",
			in:   "download failed: https://cdn.telegram.example/file/abc123def456/photo.jpg?hash=AQAD1234567890abcdefg returned 404",
			want: []string{"AQAD1234567890abcdefg", "/file/abc123def456/photo.jpg"},
			kept: []string{"cdn.telegram.example", "returned 404", "download failed"},
		},
		{
			name: "a file reference",
			in:   "FILE_REFERENCE_EXPIRED: ref AQADBAADLwADq6cxAAH1Yz0aX9m2sx4mAAIC is no longer valid",
			want: []string{"AQADBAADLwADq6cxAAH1Yz0aX9m2sx4mAAIC"},
			kept: []string{"FILE_REFERENCE_EXPIRED", "is no longer valid"},
		},
		{
			name: "a session string",
			in:   "session 1BVtsOK4Bu7zXq3lJ9m2sx4mAAIC0Yb8vQe5Tt6Kp1Zz3Nn7Ww9Rr2Ff4Hh6Jj8Ll0 == was rejected",
			want: []string{"1BVtsOK4Bu7zXq3lJ9m2sx4mAAIC0Yb8vQe5Tt6Kp1Zz3Nn7Ww9Rr2Ff4Hh6Jj8Ll0"},
			kept: []string{"session", "was rejected"},
		},
		{
			name: "a decimal access hash",
			in:   "peer user:1 access_hash 7654321098765432 refused",
			want: []string{"7654321098765432"},
			kept: []string{"peer user:1", "access_hash", "refused"},
		},
		{
			name: "the facts that make it diagnosable stay",
			in:   "upload refused: FILE_PART_INVALID: part 2 of 4 was refused, 4194304 bytes, image/png",
			want: nil,
			kept: []string{"FILE_PART_INVALID", "part 2 of 4", "4194304 bytes", "image/png"},
		},
		{
			name: "a local path loses the file name and keeps the reason",
			in:   "open /fixture/Private Name/user-123_7.jpg: permission denied",
			want: []string{"Private Name", "/fixture", "user-123_7.jpg"},
			kept: []string{"open", "permission denied", "<redacted path>"},
		},
		{
			name: "a windows path goes too",
			in:   "C:\\Users\\Bilal\\AppData\\uno\\cache.db: access is denied",
			want: []string{"Users", "AppData", "cache.db"},
			kept: []string{"access is denied", "<redacted path>"},
		},
		{
			name: "a slash in prose is not a path",
			in:   "and / or the folder keeps 3 / 4 of the messages",
			want: nil,
			kept: []string{"and / or", "3 / 4"},
		},
		{
			name: "a long word is a word",
			in:   "the message text was Zusammenarbeitsgemeinschaft and it rendered",
			want: nil,
			kept: []string{"Zusammenarbeitsgemeinschaft"},
		},
	}
	for _, c := range cases {
		got := Redact(c.in)
		for _, w := range c.want {
			if strings.Contains(got, w) {
				t.Errorf("%s: %q survived redaction: %q", c.name, w, got)
			}
		}
		for _, k := range c.kept {
			if !strings.Contains(got, k) {
				t.Errorf("%s: %q was lost: %q", c.name, k, got)
			}
		}
	}
}

func TestRecordedTextIsRedacted(t *testing.T) {
	Reset()
	t.Cleanup(Reset)
	Fail(Failure{Op: OpUpload, Peer: "user:1", Err: "refused at https://cdn.example/file/AQAD1234567890abcdefg/x.jpg"})
	Errorf("upload", "user:1", "refused: https://cdn.example/file/AQAD1234567890abcdefg/x.jpg")
	for _, s := range []string{Failures()[0].Err, Entries()[0].Msg} {
		if strings.Contains(s, "AQAD1234567890abcdefg") {
			t.Fatalf("an access hash reached the kept record: %q", s)
		}
	}
}

func TestRedactLeavesEmptyTextAlone(t *testing.T) {
	if Redact("") != "" {
		t.Fatal("empty text changed")
	}
}

func TestSupportRPCAcceptsOnlyAllowlistedPairs(t *testing.T) {
	if code, name := supportRPC(400, "FILE_PART_INVALID"); code != 400 || name != "FILE_PART_INVALID" {
		t.Fatalf("a known refusal was dropped: %d %q", code, name)
	}
	if code, name := supportRPC(400, "PRIVATE_SYNTHETIC_RPC_NAME"); code != 400 || name != "" {
		t.Fatalf("an unknown name was kept or its code lost: %d %q", code, name)
	}
	if code, name := supportRPC(999, "FILE_PART_INVALID"); code != 0 || name != "" {
		t.Fatalf("an unknown code was kept: %d %q", code, name)
	}
}
