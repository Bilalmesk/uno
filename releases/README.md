# Releases

Each release is a branch carrying the version and the notes, nothing else, and
it merges to `main` before the tag goes on the merge commit.

## The version bump touches eleven files

A release commit that touches fewer than these is one site short, which is how
0.1.65 nearly shipped a Windows build whose MSI was named for the old version
while the bootstrapper chained the new one.

1. `internal/server/server.go` — `Version`
2. `internal/tg/manager.go` — `AppVersion`
3. `shell/Cargo.toml` — package `version`
4. `shell/Cargo.lock` — the `uno-shell` package entry
5. `packaging/uno.wxs` — `Package Version`
6. `packaging/bundle.wxs` — `Bundle Version` and the `MsiPackage SourceFile` name
7. `.github/workflows/build.yml` — seven lines: the MSI output, the bootstrapper
   output, both artifact upload paths, and the three places the install test
   runs the setup exe
8. `test/ui/diagnostics.js` — the version inside the diagnostics fixture
9. `docs/PARITY.md` — the header naming the published release and linking to
   its notes
10. `README.md` — the tag example in the build section
11. `releases/vX.Y.Z.md` — the notes, written from `git diff vPREV..main`

This list said nine and was two sites short: the 0.1.74 release commit touched
`docs/PARITY.md` and `README.md` as well, and both were found by the grep below
rather than by the list. The grep is the check that matters, because a list
somebody has to remember to extend is the shape of every stale claim in this
repository.

`releases/vX.Y.Z.md` for an older release keeps saying its own version. Nothing
else in the tree should mention the version being replaced:

    grep -rn "<old version>" --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=releases .

## Notes

Notes describe what changed for a person, not what the build happens to do.
Each sentence is traced to a hunk in `vPREV..main`, read one at a time against
the code, and anything that cannot be traced is cut. A limitation that ships is
written as a limitation. The notes go to the person who asked for the build
before the tag, not after it.

## Tag

The tag goes on the merge commit of the release branch, never on the branch
head, and the tag run is the first time the manifest and publish jobs run for
real. Both assets are downloaded and hashed after it, and the manifest is read
back through the release API.
