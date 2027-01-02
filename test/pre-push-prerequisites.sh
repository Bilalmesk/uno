#!/usr/bin/env bash
# Exercise the real gate without starting Chrome or touching the checkout.
set -eu
gate="$PWD/test/ui/pre-push.sh"
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
cd "$scratch"
git init -q
mkdir -p test/ui
touch test/ui/run-all.sh test/ui/stub.py
git add test/ui
git -c user.name=Fixture -c user.email=fixture@example.invalid commit -qm fixture
unset SKIP_SETTINGS_LAYOUT BASE_REF

expect_failure() {
  status=0
  output=$(CHROME_PATH="$1" bash "$gate" 2>&1) || status=$?
  if [[ $status != 1 || $output != *"$2"* || $output == *"Settings in Arabic pass"* ]]; then
    printf 'Expected failure mentioning %s, got exit %s\n%s\n' "$2" "$status" "$output" >&2
    exit 1
  fi
}

expect_failure "$scratch/missing-browser" CHROME_PATH
rm test/ui/stub.py
expect_failure "$BASH" test/ui/stub.py
