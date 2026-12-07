---
title: Making a test that cannot pass by accident
slug: test-cannot-pass-by-accident
---

A green check is only worth what it could have failed on. Within two days the project's real-Chrome tests passed
while a feature was empty, and later a PASS quietly turned into "not verified" without anyone being told. This post is
about those two cases, the review that caught them, and the habits that came out of it.

<!-- truncate -->

## Case 1: the panel opened and had nothing in it

The fixture phase of the hosted Chrome run has a step called `alt-click-opens-usages`. It passed in run 47598502976 when
the usages panel was present in the page. Passing meant the panel had mounted. It did not mean the panel held any
usages, and none did: no producer had ever fed reference shards for TypeScript, so hosted runs 47604551558 and 47604884168
showed Find Usages answering `unknown` with no rows. The step's name promised more than its check delivered.

PR #267 added the producer: the analyzer derives reference shards and a coverage record from its own definition shards
and stores them atomically with the snapshot. PR #268 then added an assertion that fails the run unless the panel holds
at least one row. In run 47647126048 it finds three.

## Case 2: a PASS that became NOT_VERIFIED without a red run

PR #250 closed the panel's shadow root so a page script cannot query or click a row. That was the point. But the
harness probe was a page expression, and a page expression cannot see into a closed root either. After #250, in runs
47600192050, 47601998438 and 47602953458, `alt-click-opens-usages` fell from PASS to NOT_VERIFIED. A NOT_VERIFIED step
does not fail a run, so every run stayed green.

PR #258 reads the panel through the DevTools DOM domain, which can pierce a closed root, and adds a second assertion:
from the page's own world, the panel must not be visible. Hardening and evidence now check each other.

## Why the probe needed decoys

A probe that looks for something on a page the project does not control can be fooled by that page. The independent
review of #258 found a spoofable probe (Medium). The fix came with decoy tests, each a lookalike that must not count:

| Decoy | Why it must be refused |
|---|---|
| A light-DOM element a page made with the same label | A page can imitate the label |
| The right label on the wrong tag | The label alone is not the panel |
| A region without a mounted view | An empty region proves nothing |
| An open shadow root | The real panel's root is closed |
| A panel under the page's own shadow root, or on a host that is not a child of the body | The panel is mounted in one place |
| Buttons outside the region | Only buttons inside it are rows |

The page-world check also fails if the panel is open or absent, so the closed-root claim cannot pass vacuously either.

## Case 3: the click that could not fail the run

The first version of the row-click test in #268 recorded the click as a step. If the click had navigated nowhere, the
step would have said NOT_VERIFIED and the run would have stayed green. The independent review failed that head for
exactly this reason.

The fixed head makes `row-click-navigates-exactly-once-to-displayed-commit` an assertion. Every early exit in the test,
and an exception, now records it as FAILED with a reason. Stale-chip checks before and after the press are assertions
too. The re-review downloaded run 47647126048, read it, and found 51 assertions, 0 failed, with the rows, a script's
click, a wrong-commit hint, the stale chip and the exact permalink all passing.

## The habits

- **Assertion or step?** If the claim is one the product depends on, make it an assertion. Use a step only for a result
  you are willing to see as NOT_VERIFIED.
- **Name what a PASS proves.** "Panel opens" is not "panel lists usages". Each needed its own check.
- **Prove the probe can fail.** Write the decoy that should be refused, and the control that should be absent.
- **Make every exit record something.** An early return that records nothing is a silent pass.
- **Compare runs.** A PASS that turns into NOT_VERIFIED shows only in the step list, not in the verdict.

## What is still not proven

- All of this is on a fixture page in one pinned Chrome. Live github.com is NOT_VERIFIED.
- A usages row in the displayed file jumps within the page; that step is NOT_VERIFIED.
- The reviewers tracked remaining Lows: two early exits after the stale check and the reload failure were verified by
  reading the code only; the pre-press chip check runs right after the state flips; and the inherited step
  `click-navigates-to-exact-commit-url` is still a step.
- Soft navigation is NOT_VERIFIED on `main`; a fixture check was merged in PR #262 and covers a fixture document, not the live site.

Status: a draft for founder review. Authorship and disclosure rules for the blog are an open question (ADR-0015, section
12); this post was drafted with AI assistance and has no named author.
