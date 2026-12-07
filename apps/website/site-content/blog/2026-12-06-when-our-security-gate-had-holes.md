---
title: When our own security gate had holes
slug: when-our-security-gate-had-holes
---

The extension's lazy chunk is not allowed to call most browser APIs. A build-time lint enforces that. To let the click
path work, the lint had to allow exactly three calls. The first version of that change failed an independent review with
two real findings. This post is about what they were and what we took from them.

<!-- truncate -->

## What the gate does

`lintChunk` reads the built `lazy.js` as text. Since PR #247 it allows at most one each of three call shapes:
`chrome.runtime.sendMessage(<identifier>)`, `location.assign(<identifier>)` and `location.reload()`. It blanks those
allowed matches and then applies every deny rule to what is left. So an extra argument, a literal argument, an alias,
bracket access or a different receiver still fails. The containment test pins which file may own each call: the send in
`boot.ts`, the assign in `sink.ts`, the reload in `refresh.ts`.

The gate is a text check. The pull request says so: the real controls are the navigation guards, the user-activation
checks and the service worker's sender validation.

## Finding one: a spaced receiver

The three allowed shapes were matched with a lookbehind meant to reject a call on some other object:

```
(?<![\w$.])location\.assign\(([A-Za-z_$][\w$]*)\)
```

It rejects a dot immediately before `location`. It does not reject a dot followed by whitespace, so
`opener. location.assign(u)` looked like the page's own `location` and was counted as the approved sink, although the
receiver is another object. The fix, commit `9827c99`, adds a second lookbehind, `(?<!\.\s*)`, so a dot with any
whitespace after it is also a receiver. The same change applies to the send and reload shapes.

## Finding two: a quadratic pattern

One deny rule matches `for` followed by a comment opener, next to a family of rules about `for (location ...` targets.
It was written as `\bfor\s*(?:await\s*)?\(?\s*\/[*\/]`. After `for`, one run of whitespace can be
split between two adjacent `\s*` in many ways, and when the pattern then fails to match the engine tries them all. On
`for` followed by a long run of spaces the work grows with the square of the length. The fix replaces the optional
parenthesis and the second `\s*` with one optional group, `(?:\(\s*)?`, so each space can be consumed in only one way.

## What the re-review measured

The re-review ran on a scratch copy of the exact head. Its report, as posted on the pull request:

| Check | Old patterns | New head |
|---|---|---|
| Spaced receiver accepted as an approved sink | Reproduced | Not reproduced |
| Long `for` plus spaces input | About 37 s | 12 ms at 200k, 113 ms at 2M |
| Bypass of the count, the allowance or an owner pin | Not assessed | None found |

The report does not state the unit of the "200k" and "2M" figures or the size of the input that took 37 seconds, so
neither is repeated here as a length. The review verdict on the final head, `4dee2e1`, was PASS with no blocking
finding.

## What we learned

**The author's timing check missed the quadratic case.** The pull request description reports a separate timing run on
ten hostile inputs, worst slowdown 1.25 times, every input under 500 ms. That run was real, and it did not include
this shape. A set of hostile inputs you chose yourself tests what you thought of.

**A regression control per finding.** Commit `4dee2e1` adds a spaced-receiver control and a `for`-whitespace control to
the gate's tests, so the same mistake fails the build later.

**A fresh reviewer on the exact head.** The first failing review was on commit `40b1d0a`; the verdict that passed is
on `4dee2e1`. The failing review's text is not posted on the pull request, so this account of its two findings comes from
the fix commits and the passing review's summary.

**State what the lint cannot see.** The passing review accepted limits that remain: identifier escapes, history and
navigation aliases, a dispatched click and names built from strings are not detected. The tokens `<!--`, `-->` and
`with` are not denied, because `lazy.js` loads as an ES module and they would be syntax errors. The runtime guards are
the control, and they have been observed only on a fixture.

## Limits of this account

- Severity: the quadratic rule could stall a build, not an end user; the spaced receiver weakened a build-time check, not
  a runtime guard. No exploitation is known.
- No claim is made that the lint is now complete.
- Hosted CI and real-Chrome checks passed at the final head. That shows the extension still builds and runs on a
  fixture, not that the lint is sound.

Status: a draft for founder review. Authorship and disclosure rules for the blog are an open question (ADR-0015, section
12); this post was drafted with AI assistance and has no named author.
