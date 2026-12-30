# Native video seek provider proof

Run only on a fresh disposable Windows VM or a GitHub-hosted Windows desktop.
The fixture refuses a desktop with an existing Uno process/singleton. It runs
a separately built `--features probe` shell against a temporary Go stub,
fictional account, and the committed two-second clip from a loopback server.
No Telegram account, call, physical device, installed Uno data, or installer is
used. No existing workflow has been changed; a separately authorized diagnostic
runner is needed.

On the exact candidate source (with only this test patch added), record the
candidate tree, exact three player blob OIDs, and unchanged product source first:

```powershell
git diff --exit-code ecf03abecc67f714c2fa4b7a4fa89af6af9e5aad -- web/static shell
git rev-parse HEAD:web/static/app.js HEAD:web/static/index.html HEAD:test/ui/video-player.js
cargo build --locked --release --features probe --manifest-path shell/Cargo.toml --target-dir target-seek-proof
if ($LASTEXITCODE -ne 0) { throw 'instrumented shell build failed' }
python test/windows/video-seek-proof/seek_probe.py --root $PWD --shell (Join-Path $PWD 'target-seek-proof/release/uno-shell.exe') --shell-sha ecf03abecc67f714c2fa4b7a4fa89af6af9e5aad --out out/native-video-seek --execute
if ($LASTEXITCODE -ne 0) { throw 'native seek provider proof failed' }
```

The product candidate's three blobs must be
`2ac744a213dd9de8eb4804e91bfab867914e07e8`,
`f6a1fd810b31628013f30057e037f44cd51340a3`, and
`94502a47a7729bb579bd57185775bcdbeb029f5c`, respectively.
As in the existing native close probe, the source SHA passed to the runner is
a provenance declaration; the runner must establish the source/build pairing.

Run the portable evidence-policy and stale-generation controls separately (these
do not require Windows and are not native accessibility evidence):

```powershell
python -B test/windows/video-seek-proof/test_portable.py
```

The JSON reports OS and actual WebView2 browser product/version, shell/stub/clip
digests, EN/AR native control identity and OS provider values for seven cases
each. UIA Value or UIA Legacy Value must match the exact localized value while
the real slider is focused. Numeric RangeValue and separate MSAA values are
reported, not treated as UIA text proof. Managed helper unregistered-property
and exception statuses are UNVERIFIED, not evidence that the provider lacks the
value. Removing only aria-valuetext must remove the exact accessible value on
the same previously proven readable UIA path and repainting must restore it.
Wrong, stale or numeric-only observations are RED; a helper or focus limitation
is UNVERIFIED (also nonpassing), not a pass inferred from the renderer. The UIA
element's identity and keyboard focus are rechecked after the provider reads.
The held response is scoped to each generation: a late request for the first
clip cannot satisfy or release the second gate, and the actual WebView2
currentSrc must equal that generation's exact loopback URL throughout each
provider measurement. This prevents falsely claiming duration before real
video metadata; actual pointer/keyboard input reaches the existing
renderer. This proves provider-exposed text in the actual tested WebView2
runtime, not Narrator/NVDA utterance, installed Windows production behavior,
or a resolution of Chromium 159 CDP differences.
