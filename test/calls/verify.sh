#!/usr/bin/env bash
# Synthetic verification only: does not start Uno, access an account, or place a call.
set -euo pipefail
case "${1:-}" in ""|--network) ;; *) echo "usage: bash test/calls/verify.sh [--network]" >&2; exit 2;; esac
if (( $# > 1 )); then exit 2; fi
cd "$(dirname "$0")/../.."
root="$PWD"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
export GOWORK=off
cp go.mod "$tmp/uno.mod"
cp go.sum "$tmp/uno.sum"

# Use the repository's pinned version and checksum; never edit go.mod, go.sum,
# the shared module cache, or another developer's checkout.
go mod download -json -modfile="$tmp/uno.mod" github.com/gotd/td@v0.180.0 > "$tmp/download.json"
module="$(python3 - "$tmp/download.json" "$root/go.sum" <<'PY'
import json, pathlib, sys
d = json.loads(pathlib.Path(sys.argv[1]).read_text())
pins = pathlib.Path(sys.argv[2]).read_text().splitlines()
assert d["Path"] == "github.com/gotd/td" and d["Version"] == "v0.180.0"
assert f'github.com/gotd/td v0.180.0 {d["Sum"]}' in pins, "module checksum mismatch"
assert f'github.com/gotd/td v0.180.0/go.mod {d["GoModSum"]}' in pins, "module go.mod checksum mismatch"
print(d["Dir"])
PY
)"
cp -R "$module" "$tmp/gotd"
chmod -R u+w "$tmp/gotd"
(
  cd "$tmp/gotd"
  git apply --check "$root/test/calls/gotd-v0.180.0-public-stun.patch"
  git apply "$root/test/calls/gotd-v0.180.0-public-stun.patch"
)

# Ordinary builds must fail closed even with the unpatched pinned dependency.
go test -modfile="$tmp/uno.mod" -mod=mod -count=1 ./internal/tg -run '^TestUnpatchedOutgoingTransportHeld$'
go mod edit -modfile="$tmp/uno.mod" -replace="github.com/gotd/td=$tmp/gotd"
package=github.com/gotd/td/telegram/calls
go test -modfile="$tmp/uno.mod" -mod=mod -count=1 "$package" -run '^Test(PublicSTUNOptOut|ICEServers)$'
go test -modfile="$tmp/uno.mod" -mod=mod -tags=uno_call_stun_prototype -count=1 ./internal/tg \
  -run '^Test(CancelledCallNeverDialsWhenMediaBecomesReady|ReadyCallReachesSyntheticDial)$'

# Negative control: intentionally restore the public fallback. The exact
# configuration test must fail (not just compilation or an unrelated error).
file="$tmp/gotd/telegram/calls/connection.go"
cp "$file" "$tmp/connection.go"
python3 - "$file" <<'PY'
import pathlib, sys
p = pathlib.Path(sys.argv[1])
s = p.read_text()
assert s.count("if !disablePublicSTUN {") == 1
p.write_text(s.replace("if !disablePublicSTUN {", "if true {"))
PY
if go test -modfile="$tmp/uno.mod" -mod=mod -count=1 "$package" -run '^TestPublicSTUNOptOut$' > "$tmp/mutant.log" 2>&1; then
  echo "public fallback mutant unexpectedly passed" >&2; exit 1
fi
grep -q 'opt-out servers =' "$tmp/mutant.log" || { cat "$tmp/mutant.log"; exit 1; }
echo "Negative control: public fallback mutant rejected"
cp "$tmp/connection.go" "$file"

if [[ "${1:-}" == --network ]]; then
  # Compile outside isolation (dependencies may need downloading); execute the
  # binary inside it. Fail rather than silently run on the host network.
  go test -modfile="$tmp/uno.mod" -mod=mod -c -o "$tmp/calls.test" "$package"
  printf 'nameserver 127.0.0.1\noptions timeout:1 attempts:1\n' > "$tmp/resolv.conf"
  unshare --user --map-root-user --net --mount --propagation private bash -euc '
    ip link set lo up
    ip link add calltest0 type dummy
    ip addr add 192.0.2.10/24 dev calltest0
    ip link set calltest0 up
    test -z "$(ip route show default)"
    test -z "$(ip -6 route show default)"
    mount --bind "$1" /etc/resolv.conf
    UNO_ISOLATED_CALL_TEST=1 GODEBUG=netdns=go "$2" -test.v -test.run "^TestPublicSTUNOptOutNetwork$" -test.timeout=90s
  ' -- "$tmp/resolv.conf" "$tmp/calls.test"
fi
