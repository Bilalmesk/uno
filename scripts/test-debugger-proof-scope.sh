#!/usr/bin/env bash
set -euo pipefail
scope="$(cd "$(dirname "$0")" && pwd)/debugger-proof-scope.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
git init -q "$tmp/repo"
cd "$tmp/repo"
git config user.email fixture@example.invalid
git config user.name Fixture
mkdir docs shell web
echo initial >README.md
echo initial >docs/Guide.md
git add . && git commit -qm base
base="$(git rev-parse HEAD)"
check() {
  want="$1"; shift
  got="$(bash "$scope" "$@")"
  [[ "$got" == "$want" ]] || { echo "expected $want, got $got" >&2; exit 1; }
}
check false pull_request "$base"
echo changed >>docs/Guide.md
git add . && git commit -qm docs
check false pull_request "$base"
check true push "$base"
check true workflow_dispatch "$base"
check true pull_request invalid
echo product >web/app.js
git add . && git commit -qm product
check true pull_request "$base"
git reset --hard -q HEAD^
echo shell >shell/amarker
git add . && git commit -qm shell
check true pull_request "$base"
git reset --hard -q HEAD^

# Same valid base, but a synthetic git diff fails or emits a large path list
# with an early product path. Neither may be classified as docs-only.
real_git="$(command -v git)"
export real_git
mkdir "$tmp/bin"
cat >"$tmp/bin/git" <<'FAKE'
#!/usr/bin/env bash
if [[ "${1:-}" == diff ]]; then
  case "${PROOF_FAKE:-}" in
    error) exit 42 ;;
    truncated) printf 'docs/incomplete.md'; exit 0 ;;
    large) printf 'shell/first\0'; for ((i=0;i<20000;i++)); do printf 'docs/%d.md\0' "$i"; done; exit 0 ;;
  esac
fi
exec "$real_git" "$@"
FAKE
chmod +x "$tmp/bin/git"
export PATH="$tmp/bin:$PATH"
export PROOF_FAKE=error
check true pull_request "$base"
export PROOF_FAKE=large
check true pull_request "$base"
export PROOF_FAKE=truncated
check true pull_request "$base"
echo 'debugger proof scope: docs-only, product, push, error and large-diff controls passed'
