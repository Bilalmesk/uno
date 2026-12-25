#!/usr/bin/env bash
# Disposable hosted runner only. No account, devices, or Telegram network.
set -euo pipefail
cd "$(dirname "$0")/../.."
export GOWORK=off GOTOOLCHAIN=local
tmp="$(mktemp -d)"
relay=internal/remote/calls/relay.go
conn=internal/remote/calls/connection.go
cp "$relay" "$tmp/original-relay.go"
cp "$conn" "$tmp/original-conn.go"
trap 'cp "$tmp/original-relay.go" "$relay"; cp "$tmp/original-conn.go" "$conn"; rm -rf "$tmp"' EXIT
# Reconstruct only the copied subset directly from the checksum-pinned
# upstream module; reject accidental drift or a silent dependency upgrade.
test "$(go list -m -f '{{.Version}}' github.com/gotd/td)" = v0.180.0
module="$(go mod download -json github.com/gotd/td@v0.180.0 | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d["Sum"]=="h1:elaCV/+HNJQgn9x2pTuDXdPNMuDby7rAclPJxa/2JGc="; print(d["Dir"])')"
mkdir "$tmp/upstream"
for path in internal/remote/calls/*.go; do
  name="${path##*/}"
  if [[ "$name" == public_stun_optout_test.go || "$name" == relay.go || "$name" == relay_only_test.go ]]; then continue; fi
  cp "$module/telegram/calls/$name" "$tmp/upstream/$name"
done
chmod u+w "$tmp/upstream/"*.go
patch -d "$tmp/upstream" -p1 < internal/remote/calls/upstream.patch
for path in "$tmp/upstream/"*.go; do cmp "$path" "internal/remote/calls/${path##*/}"; done
cmp "$module/LICENSE" internal/remote/calls/LICENSE
go test -count=1 ./internal/remote/calls
go test -c -o "$tmp/uno-tg.test" ./internal/tg
printf 'nameserver 127.0.0.1\noptions timeout:1 attempts:1\n' > "$tmp/resolv.conf"
run_isolated() {
  sudo timeout 120s unshare --net --mount --propagation private bash -euc '
    set -o pipefail
    ip link set lo up
    ip link add calltest0 type dummy
    ip addr add 192.0.2.10/24 dev calltest0
    ip link set calltest0 up
    test -z "$(ip -4 route show default)"
    test -z "$(ip -6 route show default)"
    test "$(ip -o link show | wc -l)" -eq 2
    mount --bind "$1" /etc/resolv.conf
    echo "PROOF: isolated namespace, two owned interfaces, no default routes"
    UNO_ISOLATED_CALL_TEST=1 GODEBUG=netdns=go "$2" -test.v -test.run "^TestOutgoingRealPathSTUNNetwork$" -test.timeout=90s
  ' -- "$tmp/resolv.conf" "$1"
}
# The real run has to prove it ran the cases. Exit status alone cannot tell a
# passing proof from a renamed or skipped test: -test.run with a name that no
# longer matches exits 0 having run nothing, and the script would report the
# property as proven. One line per case is logged by the test itself, so count
# them.
if ! run_isolated "$tmp/uno-tg.test" > "$tmp/real.log" 2>&1; then
  cat "$tmp/real.log"
  exit 1
fi
cases="$(grep -c 'relay-only refusal: no packet and no DNS left the machine' "$tmp/real.log" || true)"
cases="${cases:-0}"
if [ "$cases" -ne 3 ]; then
  cat "$tmp/real.log"
  echo "the isolated proof ran $cases of 3 refusal cases" >&2
  exit 1
fi
echo "PROOF: the real build refused all $cases endpoint lists with no egress"
# Red check the relay boundary. The mutant has to be a genuine leak, not a
# broken build: it keeps the turn filter off, hands the gatherer the STUN
# endpoint as a stun: server and lifts the gather policy to all. That is the
# shape of the regression this branch exists to prevent, and the isolated test
# has to catch it by seeing the packet. An earlier version of this mutation
# turned the STUN entry into a turn URL with no credentials, which pion rejects
# before any socket opens: the mutant was caught, but by a different error than
# the property, and the proof said so at the top of the log instead of at the
# assertion that matters.
python3 - "$relay" "$conn" <<'PY'
import pathlib, sys
relay, conn = (pathlib.Path(p) for p in sys.argv[1:3])
s = relay.read_text()
old_filter = 'if !ok || !w.Turn || w.Port <= 0 || w.Username == "" || w.Password == "" {'
assert s.count(old_filter) == 1
s = s.replace(old_filter, 'if !ok || w.Port <= 0 {')
old_append = """			servers = append(servers, webrtc.ICEServer{
				URLs:       []string{"turn:" + addr + transport},
				Username:   w.Username,
				Credential: w.Password,
			})"""
assert s.count(old_append) == 1
s = s.replace(old_append, """			servers = append(servers, webrtc.ICEServer{
				URLs: []string{"stun:" + addr},
			})""")
relay.write_text(s)
c = conn.read_text()
old_policy = "ICEGatherPolicy: webrtc.ICETransportPolicyRelay,"
assert c.count(old_policy) == 1
conn.write_text(c.replace(old_policy, "ICEGatherPolicy: webrtc.ICETransportPolicyAll,"))
PY
go test -c -o "$tmp/mutant.test" ./internal/tg
cp "$tmp/original-relay.go" "$relay"
cp "$tmp/original-conn.go" "$conn"
if run_isolated "$tmp/mutant.test" > "$tmp/mutant.log" 2>&1; then
  echo "direct-endpoint mutant unexpectedly passed" >&2; exit 1
fi
grep -q 'a refused call still sent a packet to a direct endpoint' "$tmp/mutant.log" || { cat "$tmp/mutant.log"; exit 1; }
echo "PROOF: a STUN endpoint promoted to an ICE server is caught by observed egress"
