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
  if [[ "$name" == public_stun_optout_test.go || "$name" == relay.go || "$name" == relay_only_test.go || "$name" == relay_call_test.go || "$name" == summary.go || "$name" == summary_test.go ]]; then continue; fi
  cp "$module/telegram/calls/$name" "$tmp/upstream/$name"
done
chmod u+w "$tmp/upstream/"*.go
patch -d "$tmp/upstream" -p1 < internal/remote/calls/upstream.patch
for path in "$tmp/upstream/"*.go; do cmp "$path" "internal/remote/calls/${path##*/}"; done
cmp "$module/LICENSE" internal/remote/calls/LICENSE
go test -count=1 ./internal/remote/calls
go test -c -o "$tmp/uno-tg.test" ./internal/tg
go test -c -o "$tmp/uno-calls.test" ./internal/remote/calls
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
    UNO_ISOLATED_CALL_TEST=1 GODEBUG=netdns=go "$2" -test.v -test.run "$3" -test.timeout="$4"
  ' -- "$tmp/resolv.conf" "$1" "$2" "$3"
}
# The real run has to prove it ran the cases. Exit status alone cannot tell a
# passing proof from a renamed or skipped test: -test.run with a name that no
# longer matches exits 0 having run nothing, and the script would report the
# property as proven. One line per case is logged by the test itself, so count
# them.
if ! run_isolated "$tmp/uno-tg.test" "^TestOutgoingRealPathSTUNNetwork$" 90s > "$tmp/real.log" 2>&1; then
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
# A green process can be a no-op (renamed test, -test.run not matching), or
# contain skipped or incomplete evidence. Attribute exact receipt text to the
# named test/subtest that ran and require the matching terminal PASS once.
# These checks complement the test assertions, not a substitute for them.
check_call_receipts() {
  python3 - "$1" "$2" <<'PY_RECEIPTS'
import collections, pathlib, re, sys

path, suite = sys.argv[1:]
rtp = "TestRelayOnlyEncryptedCallCarriesActualRTP"
credentials = "TestRelayOnlyRejectsBadAndExpiredTURNCredentials"
cancel = "TestOutgoingRelayCancellation"
credential_receipt = "actual local TURN credential refused; gathering finished, no advertised candidates or allocation"
dns_positive = "isolated relay DNS positive control observed and drained"
dns_none = "isolated relay DNS sink observed no query"
expected = {
    "media": {
        rtp: (
            dns_positive,
            "isolated relay STUN decoy positive control observed and drained",
            "actual bidirectional media: 3 distinct matching RTP packets for each audio/video direction",
            "actual selected relay pairs and every emitted candidate matched fixture relay endpoints",
            dns_none,
            "actual local TURN: encrypted signaling, 3 distinct RTP packets per audio/video direction; relay pairs, no decoy datagrams, zero allocations after discard",
        ),
        credentials: (dns_positive, dns_none),
        credentials + "/wrong-password": (dns_none, credential_receipt),
        credentials + "/already-expired": (dns_none, credential_receipt),
    },
    "cancellation": {
        cancel: (
            "isolated cancellation DNS/direct-decoy positive controls observed and drained",
            "relay cancellation: no DNS or direct-decoy datagrams observed",
            "real outgoing allocated relay canceled, exact discard, no remaining allocations or signaling",
        ),
    },
}[suite]
source = {"media": "relay_call_test.go", "cancellation": "outgoing_stun_network_test.go"}[suite]
all_receipts = {receipt for receipts in expected.values() for receipt in receipts}
runs = collections.Counter()
verdicts = collections.Counter()
observed = collections.defaultdict(list)
current = None
pass_lines = 0
namespace_lines = 0

def fail(message):
    sys.exit(f"{suite} receipt check: {message}")

for line in pathlib.Path(path).read_text().splitlines():
    if line == "PROOF: isolated namespace, two owned interfaces, no default routes":
        if runs:
            fail("network-boundary receipt arrived after tests began")
        namespace_lines += 1
    if line == "FAIL":
        fail("test process reported FAIL")
    if line == "PASS":
        if not all(verdicts[name] == 1 for name in expected):
            fail("test process PASS preceded the required verdicts")
        pass_lines += 1
    event = re.fullmatch(r"=== (RUN|NAME)\s+(\S+)\s*", line)
    if event:
        kind, current = event.groups()
        if current not in expected:
            fail(f"unexpected test {current}")
        if kind == "RUN":
            if namespace_lines != 1 or pass_lines:
                fail("test began without exactly one prior network-boundary receipt")
            runs[current] += 1
        continue
    verdict = re.fullmatch(r"\s*--- (PASS|FAIL|SKIP): (\S+) \([0-9]+(?:\.[0-9]+)?s\)\s*", line)
    if not verdict and re.match(r"\s*--- (?:PASS|FAIL|SKIP):", line):
        fail("malformed test verdict")
    if verdict:
        result, name = verdict.groups()
        if result != "PASS" or name not in expected:
            fail(f"unexpected verdict {result} for {name}")
        if runs[name] != 1 or verdicts[name] != 0:
            fail(f"verdict preceded RUN or was repeated for {name}")
        if tuple(observed[name]) != expected[name]:
            fail(f"missing, reordered or repeated evidence for {name} before PASS")
        verdicts[name] += 1
        continue
    message = re.fullmatch(r"\s*(\S+\.go):[0-9]+: (.*)", line)
    if message:
        filename, receipt = message.groups()
        if receipt in all_receipts:
            if filename != source or current not in expected or receipt not in expected[current] or runs[current] != 1 or verdicts[current]:
                fail(f"receipt emitted by wrong test or source: {current}, {filename}")
            observed[current].append(receipt)

if namespace_lines != 1:
    fail(f"expected one network-boundary receipt, got {namespace_lines}")
if pass_lines != 1:
    fail(f"expected exactly one test process PASS, got {pass_lines}")
for name, receipts in expected.items():
    if runs[name] != 1 or verdicts[name] != 1:
        fail(f"expected one RUN and PASS for {name}; got {runs[name]} and {verdicts[name]}")
    if tuple(observed[name]) != receipts:
        fail(f"missing, reordered or repeated evidence for {name}")
print(f"PROOF: {suite} isolated cases ran once and emitted every required receipt")
PY_RECEIPTS
}

run_call_suite() {
  local binary="$1" regex="$2" limit="$3" suite="$4"
  local log="$tmp/$suite.log"
  if ! run_isolated "$binary" "$regex" "$limit" > "$log" 2>&1; then
    cat "$log"
    exit 1
  fi
  cat "$log"
  check_call_receipts "$log" "$suite"
}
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
import pathlib, re, sys

relay, conn = (pathlib.Path(p) for p in sys.argv[1:3])

def mutate(text, pattern, replacement, what):
    """Replace exactly one match, or say plainly that the mutation no longer applies.

    A mutation written as an exact literal breaks every time the code it mutates
    is improved, and each break costs a full build cycle. A mutation that cannot
    be applied must still fail loudly, silently passing would be worse, but it
    has to fail with a sentence a reader can act on rather than a traceback.
    """
    found = re.findall(pattern, text, flags=re.M)
    if len(found) != 1:
        sys.exit("the mutation could not be applied: expected exactly one %s, found %d" % (what, len(found)))
    return re.sub(pattern, replacement, text, count=1, flags=re.M)

text = mutate(
    relay.read_text(),
    r'if !ok \|\| !w\.Turn \|\| w\.Port <= 0[^\n{]*\{',
    'if !ok || w.Port <= 0 {',
    'turn filter condition in relay.go',
)
text = mutate(
    text,
    r'URLs:\s*\[\]string\{"turn:" \+ addr \+ [^\n]*\},',
    'URLs: []string{"stun:" + addr},',
    'turn URL line in relay.go',
)
relay.write_text(text)
conn.write_text(mutate(
    conn.read_text(),
    r'ICEGatherPolicy:\s*webrtc\.ICETransportPolicyRelay,',
    'ICEGatherPolicy: webrtc.ICETransportPolicyAll,',
    'relay gather policy in connection.go',
))
PY
go test -c -o "$tmp/mutant.test" ./internal/tg
cp "$tmp/original-relay.go" "$relay"
cp "$tmp/original-conn.go" "$conn"
if run_isolated "$tmp/mutant.test" "^TestOutgoingRealPathSTUNNetwork$" 90s > "$tmp/mutant.log" 2>&1; then
  echo "direct-endpoint mutant unexpectedly passed" >&2; exit 1
fi
grep -q 'a refused call still sent a packet to a direct endpoint' "$tmp/mutant.log" || { cat "$tmp/mutant.log"; exit 1; }
echo "PROOF: a STUN endpoint promoted to an ICE server is caught by observed egress"
# Both exact binaries were compiled from the original source before the
# temporary mutation, and the above restoration has completed. Run the new
# media/credential and pending-call cancellation cases separately, inside the
# same existing network boundary. No account, devices or external endpoints.
run_call_suite "$tmp/uno-calls.test" '^TestRelayOnly(EncryptedCallCarriesActualRTP|RejectsBadAndExpiredTURNCredentials)$' 90s media
run_call_suite "$tmp/uno-tg.test" '^TestOutgoingRelayCancellation$' 75s cancellation
