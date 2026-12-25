#!/usr/bin/env bash
# Disposable hosted runner only. No account, devices, or Telegram network.
set -euo pipefail
cd "$(dirname "$0")/../.."
export GOWORK=off GOTOOLCHAIN=local
tmp="$(mktemp -d)"
file=internal/tg/outgoing_call.go
relay=internal/remote/calls/relay.go
cp "$file" "$tmp/original.go"
cp "$relay" "$tmp/original-relay.go"
trap 'cp "$tmp/original.go" "$file"; cp "$tmp/original-relay.go" "$relay"; rm -rf "$tmp"' EXIT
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
run_isolated "$tmp/uno-tg.test"
# Red check the relay boundary. Promoting a STUN endpoint to an ICE server is
# the exact regression that would put the address back on the wire, and the
# isolated test has to see the packet rather than trust a log line.
python3 - "$relay" <<'PY'
import pathlib, sys
p=pathlib.Path(sys.argv[1])
s=p.read_text()
assert s.count("if !ok || !w.Turn || w.Port <= 0 {")==1
p.write_text(s.replace("if !ok || !w.Turn || w.Port <= 0 {","if !ok || w.Port <= 0 {"))
PY
go test -c -o "$tmp/mutant.test" ./internal/tg
cp "$tmp/original-relay.go" "$relay"
if run_isolated "$tmp/mutant.test" > "$tmp/mutant.log" 2>&1; then
  echo "direct-endpoint mutant unexpectedly passed" >&2; exit 1
fi
grep -q 'a refused call still sent a packet to a direct endpoint' "$tmp/mutant.log" || { cat "$tmp/mutant.log"; exit 1; }
echo "PROOF: a STUN endpoint promoted to an ICE server is caught by observed egress"
