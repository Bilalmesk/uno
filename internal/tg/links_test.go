package tg

import "testing"

// ParseLink is the gate in front of everything a person can click in a
// message. Telegram links must be handled inside the app; everything else has
// to be handed to the browser or refused. Nothing here may ever say a
// javascript: or data: URL is a link the app can open.
func TestParseLink(t *testing.T) {
	cases := []struct {
		raw    string
		kind   string
		user   string
		invite string
		why    string
	}{
		// Telegram links, every shape the client accepts.
		{"https://t.me/durov", LinkTelegram, "durov", "", "the common form"},
		{"http://t.me/durov", LinkTelegram, "durov", "", "http is still a Telegram link"},
		{"https://telegram.me/durov", LinkTelegram, "durov", "", "the older domain"},
		{"https://telegram.dog/durov", LinkTelegram, "durov", "", "the other older domain"},
		{"https://t.me/durov/", LinkTelegram, "durov", "", "trailing slash"},
		{"  https://t.me/durov  ", LinkTelegram, "durov", "", "surrounding space"},
		{"HTTPS://T.ME/Durov", LinkTelegram, "Durov", "", "scheme and host are case insensitive"},
		{"tg://resolve?domain=durov", LinkTelegram, "durov", "", "the app's own scheme"},
		{"tg://resolve?domain=@durov", LinkTelegram, "durov", "", "a leading @ is not part of the name"},
		{"https://t.me/@durov", LinkTelegram, "durov", "", "a leading @ in the path"},
		{"https://t.me/durov/123", LinkTelegram, "durov", "", "a link to one post opens its chat"},

		// Invites.
		{"https://t.me/+AbCdEf123", LinkTelegram, "", "AbCdEf123", "the modern invite form"},
		{"https://t.me/joinchat/AbCdEf123", LinkTelegram, "", "AbCdEf123", "the old invite form"},
		{"tg://joinchat?invite=AbCdEf123", LinkTelegram, "", "AbCdEf123", "an invite through the app scheme"},
		{"https://t.me/+AbCdEf123?start=1", LinkTelegram, "", "AbCdEf123", "an invite with a start payload"},

		// Everything else is somebody else's website, or not a link at all.
		{"https://example.com/run", LinkExternal, "", "", "a plain web address"},
		{"https://t.me.evil.example/durov", LinkExternal, "", "", "a lookalike host"},
		{"https://t.me@evil.example/durov", LinkExternal, "", "", "userinfo cannot fake the host"},
		{"https://evil.example/t.me/durov", LinkExternal, "", "", "the host is the only thing that counts"},
		{"javascript:alert(1)", LinkExternal, "", "", "script must never be routed as a chat"},
		{"javascript://t.me/%0aalert(1)", LinkExternal, "", "", "script with a Telegram host in it"},
		{"JaVaScRiPt:alert(1)", LinkExternal, "", "", "script in mixed case"},
		{"data:text/html,<script>alert(1)</script>", LinkExternal, "", "", "a data URL"},
		{"vbscript:msgbox(1)", LinkExternal, "", "", "an old script scheme"},
		{"file:///etc/passwd", LinkExternal, "", "", "a local file"},
		{"mailto:someone@example.com", LinkExternal, "", "", "an address"},
		{"tel:+212637922733", LinkExternal, "", "", "a phone number"},
		{"", LinkExternal, "", "", "nothing at all"},
		{"   ", LinkExternal, "", "", "only spaces"},
		{"not a url", LinkExternal, "", "", "words"},
		{"t.me/durov", LinkExternal, "", "", "no scheme, so the browser's resolution wins"},
	}

	for _, c := range cases {
		kind, user, invite := ParseLink(c.raw)
		if kind != c.kind || user != c.user || invite != c.invite {
			t.Errorf("ParseLink(%q) = (%q, %q, %q), want (%q, %q, %q) - %s",
				c.raw, kind, user, invite, c.kind, c.user, c.invite, c.why)
		}
	}
}

// An invite link with no hash is not a username. Reading "joinchat" as the
// chat name turns a broken link into a lookup of a stranger's account.
func TestParseLinkRefusesAnInviteWithoutAHash(t *testing.T) {
	for _, raw := range []string{"https://t.me/joinchat", "https://t.me/joinchat/", "tg://joinchat?invite="} {
		kind, user, invite := ParseLink(raw)
		if kind == LinkTelegram && invite == "" && user != "" {
			t.Errorf("ParseLink(%q) = (%q, %q, %q); an invite with no hash must not become the username %q",
				raw, kind, user, invite, user)
		}
	}
}

// The interface only hands a Telegram link to the core; the core then has to
// say something useful when the link has no target at all.
func TestParseLinkOfATelegramURLWithNoTarget(t *testing.T) {
	for _, raw := range []string{"tg://", "https://t.me/", "https://t.me"} {
		kind, user, invite := ParseLink(raw)
		if kind != LinkTelegram {
			t.Errorf("ParseLink(%q) = %q, want %q", raw, kind, LinkTelegram)
		}
		if user != "" || invite != "" {
			t.Errorf("ParseLink(%q) invented a target: user %q, invite %q", raw, user, invite)
		}
	}
}
