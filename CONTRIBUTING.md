# Contributing

Two things that have cost this repository real time: two people working in one branch without saying so, and a workflow edit that looks harmless and fails for a reason that is not the edit. Both are written down here so they live where a contributor reads, rather than in a thread nobody reopens.

## Coordinate the work before you write it

Three rules, and they are about ordering rather than ownership. Every one of them exists because two changes were written against each other and the merge, not the code, decided which one survived.

**Claim before you start.** The issue or comment that starts a piece of work names the files it will touch, and nobody starts on a file another claim holds. If two claims would overlap, they are sequenced before either starts, not after both are written. Finding out at merge time that two people rewrote the same function costs both of them the work.

**Every pull request lists the files it changes.** A clearance is valid against the `main` it was computed on, and against nothing else. If `main` moves under a cleared head - because something else merged first - the change is read again at the new base rather than waved through on the old one. A cleared merge tree is a fact about one base, and treating it as a fact about the change is how an unreviewed combination ships.

**One active worker per area.** The areas are the composer, the chat list, the Vault, streaming and the installers. A second worker on the same area waits for the first to land rather than racing it. Most conflicts here are not disagreements; they are two people editing the same file at the same time because nothing said not to.

A pull request that does not name its files, or that overlaps an open claim, does not get merged until it is sequenced.

## Speed and smoothness come first

The owner's standing rule, given on 2026-12-21 in his words: **"always put the app speed and smoothness first"**. It outranks feature work, and it is a constraint on every change rather than a note about one release.

What it means when you write code here:

**Nothing on a hot path gets slower for a feature.** Opening a chat, scrolling the chat list, typing in the composer and switching a folder are the hot paths. If a change touches one of them, measure it before and after and put both numbers in the pull request. A feature that costs a stutter loses to the feature not existing - not to a smaller version of the same feature, to not existing.

**A new surface is measured, not only checked.** The video player is judged on the click-to-picture time, not only on whether the picture appears: how long from the click until the window is on screen, and how long until the first frame, with both numbers in the pull request. "It works" is not the bar for anything a person waits on.

**A native surface must not block the message pump.** An owner-drawn menu, a system dialog or anything else Windows draws while our window is meant to keep painting has to leave the pump free: move the expensive non-UI work off it, marshal WebView2 and window work back to the thread that owns the WebView2 (its UI STA - WebView2 calls are not thread-safe and must not be moved off it), and defer modal work until the callback has returned. A themed dialog that freezes the app for half a second is worse than the unthemed one it replaced, because the freeze is what a person notices first.

**Track the numbers rather than remembering them.** When a change adds something a person waits on, the performance baseline includes it from the day it lands.

## Claim a branch before you push to it

Before the first push to a branch, say so in a comment on [#327](https://github.com/Bilalmesk/uno/issues/327): the branch, the pull request number, and the head commit you are starting from. One line is enough.

The reason is not ownership. Two people in one branch is how a correct fix gets reverted by a merge, and it nearly happened here: a commit landed on a branch whose author was several commits ahead locally, and the only reason it survived is that the author merged the branch head instead of pushing what they had. A force-push at that moment would have deleted a real fix with no trace.

If the branch is claimed and you think it needs a change, say so on the pull request and let its owner land it, or ask for the branch to be handed over. Never force-push a branch another person has claimed.

## What may merge on one green run

Two kinds of change, two bars.

Fixtures, harnesses and CI plumbing merge on one green run at the tree they land on. No second reader, no waiting for a review. The tree is the head that will be squashed, on the base it will land on: a run from an older base is not that run, and a base that moved under a pull request is a refresh, not a re-run.

Product code waits for a review from whoever owns the area, and so does anything that changes what ships: the interface, the core, the shell, the packaging, and the workflow jobs that build, sign, publish or update. If a change is arguable either way, it is product.

Both bars stand on the same floor. The run that justifies a merge is the run at the head being merged, and `--match-head-commit` takes the sha from a command rather than from memory. A cancelled or superseded run is not a verdict.

## Say so before pushing to someone else's branch

If you are refreshing a branch you did not open - merging current `main` in so branch protection will accept it - announce it on the pull request first and describe it as exactly that: a merge of `main`, no content change, the owner's commits untouched, and the owner free to push over it.

A refresh moves the head, and a head that has been reviewed or cleared is cleared only at that commit. A silent refresh throws that away and makes the review be done again.

## Re-read the thread before a bulk change

A list of refs to delete is a snapshot, and a snapshot ages. Before any bulk irreversible action on this repository - deleting branches, rewriting history, removing files - re-read the threads the action touches, immediately before it runs, and diff the result against the list you are holding. A hold that arrived after the list was built is not covered by the list.

Anything under another person's or another agent's prefix needs their explicit go-ahead for that batch, not a general instruction to clean up. "Delete the done and useless ones" is the scope of a cleanup; it is not consent to decide which of someone else's branches are done.

This is written down because it happened. A sweep of 542 branches was computed at 08:41 and run at 09:24 without re-reading the thread it concerned. Two holds had been posted in between, and 101 branches under those two prefixes went with the sweep - every one of their recorded old tips was reachable from `main`, none of them lost work, and still not ours to delete.

**Record the refs before you delete them.** A deletion list without the tips it deletes cannot be undone exactly. Before an authorized batch, write down each ref name and its current full tip SHA, and make sure each of those objects survives the deletion - prove the tip is reachable from protected `main`, or keep a separate retained archive you have verified. Immediately before each deletion, re-read the actual refs, the open pull requests, the claims and the holds, and skip any ref that changed or that you cannot verify. A list is only as good as the moment it was measured.

**Name the authorization.** "An authorized batch" means the owner's message - the user, or whoever the user has authorised to decide - on a dated linkable thread, naming the scope being deleted, and with the consent of the owner of every prefix the batch touches. Quote it in the batch's own record with who said it and when. Without that the phrase has no referent, and the next person cannot tell whether they are allowed to run a sweep or are reading about one that already happened. A general instruction to tidy up is not that message, and it does not carry a prefix owner's consent.

### Restoring a branch that was deleted

Two different facts decide whether a deleted branch can come back exactly, and they are not the same fact.

**Reachability** is whether the commits still exist in the repository. A commit that is an ancestor of `main` is reachable even when nothing points at it, so a deleted branch whose work was merged can always be restored to something real.

**The pull request's own record** is the other fact, and it is the one that is easy to overstate. `headRefOid` is an exact record of that pull request's head - not proof that the branch tip was that sha when the branch was deleted. A branch can be moved after its pull request recorded a head, so a restore can land on a real commit that is not the one that was lost. A merged pull request is the best candidate for a restore; it is not the tip itself. Nor does the merge disposition settle reachability: a closed-unmerged pull request can still leave a tip that is an ancestor of `main`.

Restore from the strongest record you have, in this order.

1. **Check the ref is absent before you create anything.** A ref that is present, or one that has moved since the deletion, is not restored by overwriting it - it is replaced, which loses whatever it now points at.

2. **Create the ref at the recorded tip, and create it so that it can only create.** On the remote, use the operation that refuses an existing ref:

       gh api -X POST repos/<owner>/<repo>/git/refs \
         -f ref=refs/heads/<branch> -f sha=<recorded-tip>

   It answers `422` when the ref already exists, which is the check you want rather than one you have to remember. If you work locally first, `git update-ref` takes the old value and refuses to move a ref that is not what you expected - all zeroes means "must not exist":

       git update-ref refs/heads/<branch> <recorded-tip> \
         0000000000000000000000000000000000000000

   The remote create-ref operation is the only way to create it. A plain `git push <recorded-tip>:refs/heads/<branch>` is not an alternative even without `--force`: it is create-or-fast-forward, so if anyone recreates the ref at an ancestor between your absence check and your push, the push moves it. The absence check and the creation have to be one atomic step, which is what the API call is.

   A local ref is not the restoration. A local ref and a remote ref are different objects, and only the remote one is the thing that was deleted. The branch is restored when the remote ref exists at that sha.

3. **Verify the ref that actually exists**, not the one you meant to create: `git ls-remote origin refs/heads/<branch>`, or `gh api repos/<owner>/<repo>/git/ref/heads/<branch>`, must return the recorded tip.

4. **When the recorded tip and a pull request head disagree, the recorded tip wins**, and the pull request that restores it says so: the head it recorded was a different sha, and why. That disagreement is information about how the branch moved, not a reason to prefer the record that happens to be easier to find.

5. **A pull request's head is a fallback, not the procedure.** It is the best candidate when no pre-delete record exists:

       gh pr list --state all --head <branch> --json headRefOid,state,number

   Recreate at that sha only when the original tip record is missing, and label the result approximate - a recorded pull request head is a fact about that pull request, not proof of the branch's tip at deletion time. The same applies when the only candidate comes from a closed-unmerged pull request: name it as that rather than describing it as a merge.

## Troubleshooting the Windows close probe

Check the failed step before retrying. The probe checks the candidate commit and the workflow separately.

1. [gate.py](test/windows/close-prompt/gate.py) verifies the checkout against the event SHA. For a pull request, the proposed merge must have the event's base and head as its parents, in that order. If the checkout is stale, check those SHAs and run CI on the current candidate. The gate also selects the native exercise when a close-related file changes. These include `.github/workflows/build.yml`, the main interface files, `web/static/window-close.*`, `shell/` and `test/windows/close-prompt/`.
2. [audit.py](test/windows/close-prompt/audit.py) compares the workflow with its baseline, job by job. It removes the marked probe jobs and normalizes `0.1.x` version literals before comparing the remaining bytes, then requires every job on the release path - the installers, the upgrade fixtures, the builds and tests the installers are built from, the advisory gate, the manifest and the publish step - to be byte-identical. The assertion `the release-path job <name> changed` means a job on that path was edited; `the release job manifest no longer waits for <job>` means the release stopped depending on a check it used to wait for. A retry with the same inputs will fail again.

Jobs off the release path may change, and the log names each one and says the change is allowed: a harness that reports a false failure has to be repairable, and freezing the whole file meant no CI fix could land at all. The Windows fixture and the synthetic core are in that category too. [PR #321](https://github.com/Bilalmesk/uno/pull/321) hit the old whole-file assertion when it removed an install step. If your change requires editing a job on the release path, coordinate the review approach in [#326](https://github.com/Bilalmesk/uno/issues/326) before proceeding.

## The rest

- Every change arrives as a pull request with its own test or harness row, and a new row must be able to fail: mutate the code it covers and watch the row go red before you trust it.
- Assert the property, not the value you happen to have. A row that asked whether the interface fixture contained the current version as a literal passed whether the fixture was right or wrong, so a fixture serving `0.1.0` while the core carried `0.1.73` went unnoticed - and the About box showed it to the user. The row that fails on any hard-coded version catches it. Before trusting a row, ask what it does when the thing it guards is wrong, not whether it passes today.
- New interface strings need Arabic in the same change; `test/ui/arabic-strings.js` enforces that none is missing.
- A harness is only worth what its failure modes are, and one that exercises a single run of something says nothing about its lifecycle. `test/ui/voice-send.js` proved a voice note reaching the upload API and never started a second recording while the first was stopping - so a shared closure that handed one session's bytes to another session's send passed it, and reached main. A test that starts two overlapping sessions and asserts their state is disjoint is the row that catches that class; a guard test that asserts the second start was refused is not, because it passes the moment the guard exists and says nothing about whether the state is still shared.

- Never loosen the immediate-quit assertion in `test/windows/close-prompt/verify.py`. It is two assertions and they are not the same claim: **the shell's exit is immediate** - the helper waits on the shell's own process handle, so a shell still running when it returns is a failure - and **the core's teardown is a separate bounded assertion**, "the core is gone after the shell exits, within TIMEOUT", because observing another process's teardown once is a race rather than an assertion. Changing the shell half, or the bound on the core half, changes what this rule protects and has to be said here in the same change.
- **A bound comes from the worst legitimate case, not from a warm run.** A 2500 ms wait that a warm page met comfortably failed on a cold first paint, and the row was red for a reason that had nothing to do with the code it guarded. Pick the bound from the slowest honest case, and record the observed time beside it in a comment, so the next person who has to move it is working from data instead of a guess.
- **A socket timeout is a deadline on everything that socket does afterwards, not only on connecting.** `create_connection(..., timeout=5)` reads like a connect bound, and the `timeout=25` a call passes afterwards reads like a call bound; the shorter one wins and the longer one is decoration. That is how the microphone probe's control reported "the page could not be asked" for a permission the build had simply never answered - the socket gave up at five seconds, and `socket.timeout`'s message is just "timed out". Anywhere a per-call bound is longer than the socket's, widen the socket for the call.
- **A conflict resolution is a change nobody reviewed.** Say in the pull request which side was taken for each conflicted file and why, and check the merged tree rather than the diff: a merge that took main's side of a feature can pass every test the branch had.
- **Nothing touches the tree wholesale.** No `git checkout <ref> -- .`, no `git restore .`, no `git commit -a`. After anything that did, the tests run again, because the tree that ran them is not the tree that was tested.
- **A redactor is code that deletes evidence, so it gets a test against a known-good line.** A masking rule that is slightly too wide takes the evidence with it and leaves no error to notice.
- **A wait must start false and end true.** A wait that ends at its bound has failed; a wait already satisfied when it begins proves nothing. A fixed sleep that decides whether a check goes red or green is a race with a schedule.
- **A green build job says nothing about `cargo test`.** The jobs are named for what they prove; a build that compiles is not a test suite that ran, and the reverse is true of every other language here.
- **A freeze exemption keys to a marker, never to prose.** An exemption that matches a human-readable sentence dies the next time somebody improves the wording, and a frozen job silently comes back under byte comparison.
- **A probe or a screenshot script is scratch, not a change.** Reading a rendered page while a change is being built needs small scripts, and they are worth writing; they are not worth committing. They go in a scratch directory that is gitignored, never at the repository root, because a script that only ever ran on one machine reads to everyone else as a test that was meant to run and never does. Two pull requests carried the same five of them in one evening, which is why this is written down.
- **Nothing that belongs to a machine is ever staged.** A clone of the repository nested inside the working tree is a whole second copy of it, `.git` and all, and `git add -A` is exactly how that - and whatever sits beside it - reaches a public commit. Add the paths you changed, by name. [scripts/hooks/pre-commit](scripts/hooks/pre-commit) refuses a staged nested repository, a session file, an environment file, a database or a key; turn it on once per clone with `git config core.hooksPath scripts/hooks`.
