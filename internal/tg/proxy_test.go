package tg

import (
	"context"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"net"
	"testing"
)

// A secret a proxy link would carry: sixteen random bytes, base64url encoded.
func testSecret() string {
	raw := make([]byte, 16)
	for i := range raw {
		raw[i] = byte(i + 1)
	}
	return base64.RawURLEncoding.EncodeToString(raw)
}

// The untouched state: no proxy until one is chosen.
func TestNoProxyUntilChosen(t *testing.T) {
	m := ghostManager(t)
	if p := m.Proxy(); p != (ProxySettings{}) {
		t.Fatalf("a fresh account has proxy %+v, want none", p)
	}
	// An unreadable value must fall back to no proxy rather than to a
	// half-parsed route.
	if err := m.st.PutKV(proxyKey, "{not json"); err != nil {
		t.Fatal(err)
	}
	if p := m.Proxy(); p != (ProxySettings{}) {
		t.Fatalf("an unreadable value gave %+v, want none", p)
	}
}

func TestAProxyIsStoredAndReadBack(t *testing.T) {
	m := ghostManager(t)
	want := ProxySettings{Enabled: true, Kind: ProxyMTProxy, Address: "proxy.example:443", Secret: testSecret()}
	if err := m.SetProxy(want); err != nil {
		t.Fatal(err)
	}
	got := m.Proxy()
	if got != want {
		t.Fatalf("read back %+v, want %+v", got, want)
	}
}

// A switched-off entry is allowed to be half typed: that is what an entry looks
// like while it is being written, and refusing to save it would lose the typing.
func TestAHalfTypedProxyCanBeSavedWhileItIsOff(t *testing.T) {
	m := ghostManager(t)
	partial := ProxySettings{Enabled: false, Kind: ProxyMTProxy, Address: ""}
	if err := m.SetProxy(partial); err != nil {
		t.Fatalf("a switched-off half-typed proxy was refused: %v", err)
	}
	if got := m.Proxy(); got.Address != "" || got.Enabled {
		t.Fatalf("read back %+v, want the partial entry as typed", got)
	}
}

// A proxy that is being switched on has to be usable now: finding out at
// connect time is how an app stops starting with no explanation.
func TestAProxyCannotBeEnabledWithoutAUsableAddress(t *testing.T) {
	for _, tc := range []struct {
		name string
		p    ProxySettings
	}{
		{"no address", ProxySettings{Enabled: true, Kind: ProxyMTProxy, Secret: testSecret()}},
		{"no port", ProxySettings{Enabled: true, Kind: ProxyMTProxy, Address: "proxy.example", Secret: testSecret()}},
		{"port is a word", ProxySettings{Enabled: true, Kind: ProxyMTProxy, Address: "proxy.example:https", Secret: testSecret()}},
		{"port is zero", ProxySettings{Enabled: true, Kind: ProxyMTProxy, Address: "proxy.example:0", Secret: testSecret()}},
		{"port is too big", ProxySettings{Enabled: true, Kind: ProxyMTProxy, Address: "proxy.example:70000", Secret: testSecret()}},
		{"no host", ProxySettings{Enabled: true, Kind: ProxyMTProxy, Address: ":443", Secret: testSecret()}},
		{"unknown kind", ProxySettings{Enabled: true, Kind: "http", Address: "proxy.example:443"}},
	} {
		m := ghostManager(t)
		if err := m.SetProxy(tc.p); !errors.Is(err, ErrProxyInvalid) {
			t.Errorf("%s: got %v, want ErrProxyInvalid", tc.name, err)
		}
	}
}

// An MTProxy without its secret is not a proxy: the secret is the key, and a
// connection without one is refused by the server after the socket is open.
func TestAnMTProxyNeedsItsSecret(t *testing.T) {
	m := ghostManager(t)
	p := ProxySettings{Enabled: true, Kind: ProxyMTProxy, Address: "proxy.example:443"}
	if err := m.SetProxy(p); !errors.Is(err, ErrProxyInvalid) {
		t.Fatalf("got %v, want ErrProxyInvalid", err)
	}
}

// Links carry the secret both ways; both have to work, and a secret that is
// neither is refused with a message about the field.
func TestAnMTProxySecretIsAcceptedInBothFormsALinkUses(t *testing.T) {
	raw := make([]byte, 16)
	for i := range raw {
		raw[i] = byte(i + 1)
	}
	for _, tc := range []struct {
		name   string
		secret string
	}{
		{"base64url", base64.RawURLEncoding.EncodeToString(raw)},
		{"padded base64", base64.StdEncoding.EncodeToString(raw)},
		{"hex", hex.EncodeToString(raw)},
		{"secured dd secret", base64.RawURLEncoding.EncodeToString(append([]byte{0xdd}, raw...))},
	} {
		p := ProxySettings{Enabled: true, Kind: ProxyMTProxy, Address: "proxy.example:443", Secret: tc.secret}
		if err := p.validate(); err != nil {
			t.Errorf("%s: %v", tc.name, err)
		}
	}
	for _, bad := range []string{"not-a-secret", "zzzz", base64.RawURLEncoding.EncodeToString([]byte("short"))} {
		p := ProxySettings{Enabled: true, Kind: ProxyMTProxy, Address: "proxy.example:443", Secret: bad}
		if err := p.validate(); !errors.Is(err, ErrProxyInvalid) {
			t.Errorf("secret %q: got %v, want ErrProxyInvalid", bad, err)
		}
	}
}

// SOCKS5 takes a username and a password together or neither.
func TestSOCKS5CredentialsAreBothOrNeither(t *testing.T) {
	base := ProxySettings{Enabled: true, Kind: ProxySOCKS5, Address: "proxy.example:1080"}
	if err := base.validate(); err != nil {
		t.Fatalf("no credentials: %v", err)
	}
	both := base
	both.Username, both.Password = "me", "secret"
	if err := both.validate(); err != nil {
		t.Fatalf("both credentials: %v", err)
	}
	one := base
	one.Username = "me"
	if err := one.validate(); !errors.Is(err, ErrProxyInvalid) {
		t.Fatalf("username only: got %v, want ErrProxyInvalid", err)
	}
}

// The resolver the client is built with: none when the switch is off, a real
// one for each kind when it is on.
func TestTheClientIsBuiltWithTheChosenProxy(t *testing.T) {
	m := ghostManager(t)
	if r, err := m.resolverFor(); err != nil || r != nil {
		t.Fatalf("with no proxy the resolver is %v (err %v), want the default", r, err)
	}
	if err := m.SetProxy(ProxySettings{Enabled: true, Kind: ProxyMTProxy, Address: "proxy.example:443", Secret: testSecret()}); err != nil {
		t.Fatal(err)
	}
	r, err := m.resolverFor()
	if err != nil || r == nil {
		t.Fatalf("with an MTProxy the resolver is %v (err %v), want one", r, err)
	}
	if err := m.SetProxy(ProxySettings{Enabled: true, Kind: ProxySOCKS5, Address: "proxy.example:1080"}); err != nil {
		t.Fatal(err)
	}
	r, err = m.resolverFor()
	if err != nil || r == nil {
		t.Fatalf("with a SOCKS5 proxy the resolver is %v (err %v), want one", r, err)
	}
}

// A stored proxy that went bad stops the connection instead of being routed
// around: the person asked for this route.
func TestAStoredProxyThatCannotBeUsedIsAnErrorNotAFallback(t *testing.T) {
	m := ghostManager(t)
	// Written straight to the store, as a corrupted value or an older version
	// would have been.
	if err := m.st.PutKV(proxyKey, `{"enabled":true,"kind":"mtproxy","address":"proxy.example:443","secret":"broken"}`); err != nil {
		t.Fatal(err)
	}
	if r, err := m.resolverFor(); err == nil || r != nil {
		t.Fatalf("resolverFor = %v, %v; want an error and no resolver", r, err)
	}
}

// The reachability test says the address answers, and nothing more.
func TestTheProxyTestDialsTheAddress(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			_ = c.Close()
		}
	}()
	p := ProxySettings{Enabled: true, Kind: ProxyMTProxy, Address: ln.Addr().String(), Secret: testSecret()}
	if err := ProxyReachable(context.Background(), p); err != nil {
		t.Fatalf("a listening address was reported unreachable: %v", err)
	}

	// A port nothing listens on.
	closed, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := closed.Addr().String()
	_ = closed.Close()
	p.Address = addr
	if err := ProxyReachable(context.Background(), p); err == nil {
		t.Fatal("a closed port was reported reachable")
	}
}
