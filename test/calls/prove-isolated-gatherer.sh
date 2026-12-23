#!/usr/bin/env bash
# PROOF ONLY. Never start Uno, access an account, use devices or contact Telegram.
set -euo pipefail
cd "$(dirname "$0")/../.."
root="$PWD"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
export GOWORK=off GOTOOLCHAIN=local
cp go.mod "$tmp/probe.mod"
cp go.sum "$tmp/probe.sum"
go mod download -json -modfile="$tmp/probe.mod" github.com/gotd/td@v0.180.0 > "$tmp/module.json"
module="$(python3 - "$tmp/module.json" "$root/go.sum" <<'PY'
import json, pathlib, sys
d = json.loads(pathlib.Path(sys.argv[1]).read_text())
pins = pathlib.Path(sys.argv[2]).read_text().splitlines()
assert d["Path"] == "github.com/gotd/td" and d["Version"] == "v0.180.0"
assert f'github.com/gotd/td v0.180.0 {d["Sum"]}' in pins
assert f'github.com/gotd/td v0.180.0/go.mod {d["GoModSum"]}' in pins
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
go mod edit -modfile="$tmp/probe.mod" -replace="github.com/gotd/td=$tmp/gotd"
package=github.com/gotd/td/telegram/calls
go test -modfile="$tmp/probe.mod" -mod=mod -count=1 "$package" -run '^Test(PublicSTUNOptOut|ICEServers)$' -v

# Mutation is config-only: do not run a network test with fallback restored.
file="$tmp/gotd/telegram/calls/connection.go"
cp "$file" "$tmp/connection.go"
python3 - "$file" <<'PY'
import pathlib, sys
p = pathlib.Path(sys.argv[1])
s = p.read_text()
assert s.count("if !disablePublicSTUN {") == 1
p.write_text(s.replace("if !disablePublicSTUN {", "if true {"))
PY
if go test -modfile="$tmp/probe.mod" -mod=mod -count=1 "$package" -run '^TestPublicSTUNOptOut$' > "$tmp/mutant.log" 2>&1; then
  echo "public fallback mutant unexpectedly passed" >&2; exit 1
fi
grep -q 'opt-out servers =' "$tmp/mutant.log" || { cat "$tmp/mutant.log"; exit 1; }
echo "PROOF: public fallback mutation rejected by option assertions"
cp "$tmp/connection.go" "$file"

# Compile outside the private network namespace; run only inside it.
go test -modfile="$tmp/probe.mod" -mod=mod -c -o "$tmp/calls.test" "$package"
printf 'nameserver 127.0.0.1\noptions timeout:1 attempts:1\n' > "$tmp/resolv.conf"
# This ephemeral hosted runner has no user data. Root is needed only for
# namespace interface and DNS mount setup. No host network fallback exists.
sudo timeout 120s unshare --net --mount --propagation private bash -euc '
  set -o pipefail
  ip link set lo up
  ip link add calltest0 type dummy
  ip addr add 192.0.2.10/24 dev calltest0
  ip link set calltest0 up
  routes4="$(ip -4 route show default)"
  routes6="$(ip -6 route show default)"
  links="$(ip -o link show | wc -l)"
  test -z "$routes4"
  test -z "$routes6"
  test "$links" -eq 2
  mount --bind "$1" /etc/resolv.conf
  echo "PROOF: isolated namespace, two owned interfaces, no default routes"
  UNO_ISOLATED_CALL_TEST=1 GODEBUG=netdns=go "$2" -test.v -test.run "^TestPublicSTUNOptOutNetwork$" -test.timeout=90s
' -- "$tmp/resolv.conf" "$tmp/calls.test"
