# .tgs fixtures

The three files here are documents generated in this repository, not Telegram
exports: `dot.tgs` animates one shape layer, `unsupported.tgs` uses a trim path
the renderer reports rather than approximates, and `broken.tgs` is not gzip at
all. They are the deterministic tests, because they are small, readable and
never change.

They are not a corpus. `node test/ui/tgs-corpus.js --fetch /tmp/uno-tgs-corpus`
downloads real stickers once, runs the renderer over them offline and prints
the histogram: decoded, drew, blank, and which unsupported feature each
document hit, ranked. That script is evidence rather than a test, so it is not
in `run-all.sh` and the build never depends on files fetched from the internet.
