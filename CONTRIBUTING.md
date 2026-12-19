# Contributing

Two things that have cost this repository real time: two people working in one branch without saying so, and a workflow edit that looks harmless and fails for a reason that is not the edit. Both are written down here so they live where a contributor reads, rather than in a thread nobody reopens.

## Claim a branch before you push to it

Before the first push to a branch, say so in a comment on [#327](https://github.com/Bilalmesk/uno/issues/327): the branch, the pull request number, and the head commit you are starting from. One line is enough.

The reason is not ownership. Two people in one branch is how a correct fix gets reverted by a merge, and it nearly happened here: a commit landed on a branch whose author was several commits ahead locally, and the only reason it survived is that the author merged the branch head instead of pushing what they had. A force-push at that moment would have deleted a real fix with no trace.

If the branch is claimed and you think it needs a change, say so on the pull request and let its owner land it, or ask for the branch to be handed over. Never force-push a branch another person has claimed.

## Say so before pushing to someone else's branch

If you are refreshing a branch you did not open - merging current `main` in so branch protection will accept it - announce it on the pull request first and describe it as exactly that: a merge of `main`, no content change, the owner's commits untouched, and the owner free to push over it.

A refresh moves the head, and a head that has been reviewed or cleared is cleared only at that commit. A silent refresh throws that away and makes the review be done again.

## Editing `.github/workflows/build.yml` needs a decision, not a retry

Any edit to `build.yml` fails the Windows close probe before it runs a single case, because the probe checks the workflow against the head it is running. It is not a flake and re-running it will not help: the same edit was refused twice at two different heads in [#321](https://github.com/Bilalmesk/uno/issues/321), and the failure was recorded in [#326](https://github.com/Bilalmesk/uno/issues/326).

Treat a `build.yml` change as a decision that needs an owner, made deliberately with the probe's constraint in mind, not as something to push and retry until it goes green.

## The rest

- Every change arrives as a pull request with its own test or harness row, and a new row must be able to fail: mutate the code it covers and watch the row go red before you trust it.
- New interface strings need Arabic in the same change; `test/ui/arabic-strings.js` enforces that none is missing.
- Never loosen the immediate-quit assertion in `test/windows/close-prompt/verify.py`.
