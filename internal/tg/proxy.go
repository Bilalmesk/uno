package tg

import (
	"context"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"strconv"
	"strings"
	"time"

	"github.com/gotd/td/telegram/dcs"
	"github.com/gotd/td/mtproxy"
	"golang.org/x/net/proxy"
)

// A proxy for the Telegram connection: MTProxy, which Telegram itself runs and
// which is the only kind that helps where Telegram is blocked, or a SOCKS5
// proxy, which is what a person usually already has.
//
// The setting is stored per account and applied when the client connects, for
// the same reason the client string is: the transport is chosen before the
// first packet, so a live connection keeps the route it opened on.
//
// What it does not do: it does not route the rest of Uno through the proxy. The
// media downloads, the link previews and the updater all keep the route the
// system gives them. Saying so matters, because "use a proxy" reads as "all of
// it" to anyone who needs one.
const proxyKey = "proxy.v1"

// Proxy kinds.
const (
	ProxyMTProxy = "mtproxy"
	ProxySOCKS5  = "socks5"
)

// ProxySettings is the proxy list of one entry: enabled or not, and how to
// reach it.
type ProxySettings struct {
	Enabled bool   `json:"enabled"`
	Kind    string `json:"kind"`
	Address string `json:"address"`
	// Secret is an MTProxy secret as a proxy link carries it: base64url, or the
	// hex form some links use.
	Secret   string `json:"secret"`
	Username string `json:"username"`
	Password string `json:"password"`
}

// ErrProxyInvalid means the stored proxy cannot be used. It carries a message
// written for the person who typed the field, not for a log.
var ErrProxyInvalid = errors.New("that proxy is not valid")

// ErrProxyUnavailable is deliberately free of storage paths and credentials.
var ErrProxyUnavailable = errors.New("Uno could not read the saved proxy; repair the setting before connecting")

// Proxy distinguishes an absent setting (ordinary client) from a failed read
// or malformed record. Only an explicit, valid disabled record or confirmed
// absent key can select the ordinary route.
func (m *Manager) Proxy() (ProxySettings, error) {
	if m.st == nil {
		return ProxySettings{}, ErrProxyUnavailable
	}
	raw, found, err := m.st.GetKVChecked(proxyKey)
	if err != nil {
		return ProxySettings{}, ErrProxyUnavailable
	}
	if !found {
		return ProxySettings{}, nil
	}
	// Detect null/missing enabled rather than silently decoding it as false.
	var stored struct {
		ProxySettings
		Enabled *bool `json:"enabled"`
	}
	if err := json.Unmarshal([]byte(raw), &stored); err != nil || stored.Enabled == nil {
		return ProxySettings{}, ErrProxyUnavailable
	}
	p := stored.ProxySettings
	p.Enabled = *stored.Enabled
	if err := p.validate(); err != nil {
		return ProxySettings{}, ErrProxyUnavailable
	}
	return p, nil
}

// SetProxy validates and stores the settings. A proxy that is being enabled has
// to be usable now: storing a broken one and finding out at connect time is how
// a person ends up with an app that will not start and no idea why.
func (m *Manager) SetProxy(p ProxySettings) error {
	p.Address = strings.TrimSpace(p.Address)
	p.Secret = strings.TrimSpace(p.Secret)
	p.Kind = strings.TrimSpace(strings.ToLower(p.Kind))
	if p.Kind == "" {
		p.Kind = ProxyMTProxy
	}
	if err := p.validate(); err != nil {
		return err
	}
	if m.st == nil {
		return errors.New("no local store to keep the setting in")
	}
	raw, err := json.Marshal(p)
	if err != nil {
		return err
	}
	if err := m.st.PutKV(proxyKey, string(raw)); err != nil {
		return err
	}
	if m.hub != nil {
		// The hub fans out to every connected UI. Publish only allowlisted
		// policy status, never raw fields: a half-typed address or kind
		// may itself contain a pasted credential-bearing proxy link.
		kind := ""
		switch p.Kind {
		case ProxyMTProxy, ProxySOCKS5:
			kind = p.Kind
		}
		m.hub.Publish(Event{Type: "proxy", Data: struct {
			Enabled bool   `json:"enabled"`
			Kind    string `json:"kind"`
		}{p.Enabled, kind}})
	}
	return nil
}

// validate reports the first thing wrong with a proxy that is switched on. A
// switched-off entry is allowed to be half typed, because that is what an entry
// looks like while it is being written.
func (p ProxySettings) validate() error {
	if !p.Enabled {
		return nil
	}
	switch p.Kind {
	case ProxyMTProxy:
	case ProxySOCKS5:
	default:
		return fmt.Errorf("%w: choose MTProxy or SOCKS5", ErrProxyInvalid)
	}
	if err := validHostPort(p.Address); err != nil {
		return err
	}
	if p.Kind == ProxyMTProxy {
		if p.Secret == "" {
			return fmt.Errorf("%w: an MTProxy needs its secret", ErrProxyInvalid)
		}
		if _, err := p.secretBytes(); err != nil {
			return err
		}
		return nil
	}
	// SOCKS5 takes a username and a password together or neither: a username
	// with no password is a config that would fail the handshake after the TCP
	// connection is already open.
	if (p.Username == "") != (p.Password == "") {
		return fmt.Errorf("%w: SOCKS5 needs both a username and a password, or neither", ErrProxyInvalid)
	}
	return nil
}

// validHostPort accepts host:port with a port that can be dialled.
func validHostPort(addr string) error {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return fmt.Errorf("%w: write the address as host:port", ErrProxyInvalid)
	}
	if strings.TrimSpace(host) == "" {
		return fmt.Errorf("%w: the address has no host", ErrProxyInvalid)
	}
	n, err := strconv.Atoi(port)
	if err != nil || n < 1 || n > 65535 {
		return fmt.Errorf("%w: the port has to be a number from 1 to 65535", ErrProxyInvalid)
	}
	return nil
}

// secretBytes decodes an MTProxy secret and checks it is one Telegram's own
// clients would accept. Links carry base64url; some carry hex, so both are
// tried, and the failure names the field rather than the decoder.
func (p ProxySettings) secretBytes() ([]byte, error) {
	s := strings.TrimSpace(p.Secret)
	if s == "" {
		return nil, fmt.Errorf("%w: an MTProxy needs its secret", ErrProxyInvalid)
	}
	var raw []byte
	var err error
	if isHex(s) {
		raw, err = hex.DecodeString(s)
	} else {
		raw, err = decodeBase64(s)
	}
	if err != nil {
		return nil, fmt.Errorf("%w: the secret is not base64 or hex", ErrProxyInvalid)
	}
	if _, err := mtproxy.ParseSecret(raw); err != nil {
		return nil, fmt.Errorf("%w: the secret is not an MTProxy secret", ErrProxyInvalid)
	}
	return raw, nil
}

func isHex(s string) bool {
	if len(s) < 32 || len(s)%2 != 0 {
		return false
	}
	for _, c := range s {
		switch {
		case c >= '0' && c <= '9':
		case c >= 'a' && c <= 'f':
		case c >= 'A' && c <= 'F':
		default:
			return false
		}
	}
	return true
}

func decodeBase64(s string) ([]byte, error) {
	for _, enc := range []*base64.Encoding{
		base64.RawURLEncoding, base64.URLEncoding, base64.RawStdEncoding, base64.StdEncoding,
	} {
		if raw, err := enc.DecodeString(s); err == nil {
			return raw, nil
		}
	}
	return nil, errors.New("not base64")
}

// proxyResolver builds the transport resolver for a proxy that has already been
// validated. A SOCKS5 proxy is dialled through its own handshake; an MTProxy is
// the obfuscated resolver gotd ships, with the secret decoded first.
func proxyResolver(p ProxySettings) (dcs.Resolver, error) {
	if !p.Enabled {
		return nil, nil
	}
	switch p.Kind {
	case ProxySOCKS5:
		var auth *proxy.Auth
		if p.Username != "" {
			auth = &proxy.Auth{User: p.Username, Password: p.Password}
		}
		dialer, err := proxy.SOCKS5("tcp", p.Address, auth, proxy.Direct)
		if err != nil {
			return nil, fmt.Errorf("%w: %v", ErrProxyInvalid, err)
		}
		return dcs.Plain(dcs.PlainOptions{Dial: dialThrough(dialer)}), nil
	case ProxyMTProxy:
		secret, err := p.secretBytes()
		if err != nil {
			return nil, err
		}
		resolver, err := dcs.MTProxy(p.Address, secret, dcs.MTProxyOptions{})
		if err != nil {
			return nil, fmt.Errorf("%w: %v", ErrProxyInvalid, err)
		}
		return resolver, nil
	default:
		return nil, fmt.Errorf("%w: choose MTProxy or SOCKS5", ErrProxyInvalid)
	}
}

// dialThrough adapts a SOCKS5 dialer to the resolver's dial function, keeping
// the context when the dialer supports it so a cancelled connect does not leave
// a socket opening in the background.
func dialThrough(d proxy.Dialer) dcs.DialFunc {
	return func(ctx context.Context, network, addr string) (net.Conn, error) {
		if cd, ok := d.(proxy.ContextDialer); ok {
			return cd.DialContext(ctx, network, addr)
		}
		return d.Dial(network, addr)
	}
}

// resolverFor is what the client is built with. A stored proxy that cannot be
// used is an error rather than a silent fallback to a direct connection: a
// person who asked for a proxy must not be routed around it because the config
// went bad, so the connection is refused and the reason is shown.
func (m *Manager) resolverFor() (dcs.Resolver, error) {
	p, err := m.Proxy()
	if err != nil {
		return nil, err
	}
	if !p.Enabled {
		return m.resolver, nil
	}
	return proxyResolver(p)
}

// ProxyReachable checks that something answers at the proxy address. It is a
// TCP connect with a deadline, and that is all it claims: for MTProxy the
// handshake needs a datacenter, so a successful test says the address is up, not
// that the secret is the one the proxy expects.
func ProxyReachable(ctx context.Context, p ProxySettings) error {
	if err := p.validate(); err != nil {
		return err
	}
	dialer := net.Dialer{Timeout: 8 * time.Second}
	conn, err := dialer.DialContext(ctx, "tcp", p.Address)
	if err != nil {
		return fmt.Errorf("nothing answered at %s", p.Address)
	}
	return conn.Close()
}
