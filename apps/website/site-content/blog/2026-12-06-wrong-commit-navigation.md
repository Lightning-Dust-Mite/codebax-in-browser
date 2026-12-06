---
title: Why a click can never take you to the wrong commit
slug: wrong-commit-navigation
---

The extension answers a Go to Definition click with one hard page load. The one thing that load must not do is land you
on a different commit than the one you were reading. This post describes the checks that make that hard to do, and the
evidence for them.

"Never" has a narrow meaning here. It covers the extension's own navigation, under the checks below, as observed on a
fixture page in a hosted Chrome. It is a design goal backed by tests and independent review. It is not a proof, and it
is not verified on live github.com.

<!-- truncate -->

## The risk

GitHub shows a file at a branch name, and a branch moves. The extension's index belongs to one commit. If an answer
computed for commit A sent you to the file at the branch tip, you would read the wrong code and not know. The source
says it plainly: wrong-commit navigation is release-blocking.

## Six checks, one URL

| Check | What it refuses | Where |
|---|---|---|
| Trusted gesture | A script-made click, a handled event, any modifier other than Cmd (Mac) or Ctrl | `gesture.ts` |
| Reply identity | A reply whose `{sha, path}` is not exactly the commit and file the page shows | `transport.ts` |
| Identity now | A reply that no longer matches the page's embedded commit and route when the click is processed | `navigate.ts`, `pageHint.ts` |
| One URL builder | Anything that is not `/owner/repo/blob/<40 hex>/path#Lnn` | `navTarget.ts` |
| One-use capability | A forged, replayed or round-tripped navigation object | `navigate.ts` |
| Sink | A URL that is not a same-origin permalink at a full commit in the displayed repository | `sink.ts` |

A few details carry the weight.

**One builder.** `sameCommitUrl` is the only function that makes the URL. It takes the commit from the verified page
identity, accepts only 40 lowercase hex characters (never a branch name), checks the owner and repository shapes,
percent-encodes each path segment and refuses empty, `.` and `..` segments, control characters and lines outside 1 to
1,000,000.

**Frozen identity.** The reply's `{sha, path}` is stored as a frozen object only after it equalled the page's own hint.
The controller compares it with the page again at the moment it acts, never with a value cached at click time.

**No gap.** `mint` records each capability in a private set. `commit` spends it once, re-checks the route, the hint and
the URL shape, requires live user activation, and calls the sink with no `await` in between. A replay finds nothing to
spend.

**The service worker can only refuse.** The commit hint comes from GitHub's embedded page data. The service worker
resolves the commit itself and answers only if both agree. A forged or outdated hint ends in "stale", never in a
different commit.

## What was observed

Hosted run [47598502976](https://github.com/Lightning-Dust-Mite/codebax-in-browser/actions/runs/47598502976), Chrome for
Testing 158.0.8127.107, fixture page, 43 assertions, 0 failed:

| Scenario | Result |
|---|---|
| Trusted Ctrl click on a token | One document request, to the fixture permalink at the fixture commit; none to a wrong one |
| Page whose embedded data names another commit | 0 navigations, 0 new worker API requests, stale chip shown |
| Same file at a commit with no snapshot | 0 navigations, "not indexed" shown |

A later run, [47647126048](https://github.com/Lightning-Dust-Mite/codebax-in-browser/actions/runs/47647126048) (51
assertions, 0 failed), adds the usages panel: three rows, one trusted row click that navigated exactly once to the
permalink at the displayed commit, and a wrong-commit hint that showed the stale chip and navigated nowhere. A row in
the displayed file, which scrolls instead of loading a page, is NOT_VERIFIED.

## What review found

Independent reviewers read the exact head of each pull request. The review of the click path (#243) traced the chain
end to end and passed with no blocking finding. The review of the usages panel (#244) found that a page script could
trigger a row jump. That was fixed before it passed: a jump now needs the core-captured trusted event, a path through
the panel, a live activation and a single use. A medium advisory in the same review noted that a hostile script could
restyle the panel and steer the user's next trusted click onto a row of the same repository and commit. #250 closed the
panel's shadow root and bound rows to their data in the core. The review of the gate that lets these calls exist found
two flaws of its own; that is the next post.

## What is not covered

The user-facing version of these limits is on the [Limitations](/docs/limitations) page.

- Live github.com. The embedded-data shape (`codeViewLayoutRoute`) is a dated observation of GitHub. If it changes, no
  hint is read and the extension refuses rather than guesses.
- Soft navigation on live github.com (the #274 fixture checks cover a test page only), a Mac, and real devices: NOT_VERIFIED.
- Tracked Lows from the #243 review: the harness API allowance is not strictly count-1 and exact-path; a NOT_VERIFIED
  fixture step does not fail the run; file names with a literal percent sign are refused (fail closed); there is no
  boot-level negative control for click-then-route-change; one guard relies on the isolated world.
- The gate that checks the chunk reads raw text and cannot see escaped identifiers. The runtime guards above are the
  control, not the lint.
- A same-repository, same-commit misdirection by a hostile page script was reduced by #250 and remains a tracked low
  residual.

Status: a draft for founder review. Authorship and disclosure rules for the blog are an open question (ADR-0015, section
12); this post was drafted with AI assistance and has no named author.
