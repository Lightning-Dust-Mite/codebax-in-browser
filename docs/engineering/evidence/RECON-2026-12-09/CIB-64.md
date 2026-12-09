# CIB-64 reconcile: OSS reuse study, Refined GitHub and other cross-browser GitHub extensions (Jira: To Do)

Read-only reconcile audit. Base `origin/mvp-1.1` at `b80ad0b8`. Jira read live 2026-12-10 (description and the single comment); nothing transitioned or commented. Docs only; nothing was run. Labels: PASS, FAIL, NOT_RUN, NOT_VERIFIED, DEFERRED. Citations were opened and checked at this revision.

Scope (verbatim): "Study Refined GitHub (and 2-3 comparable OSS GitHub extensions) for proven solutions to: Safari/Firefox/Android packaging and build, GitHub DOM drift handling, soft-navigation (turbo) detection, mobile layout detection, permissions UX, per-browser manifest. Respect licences (record licence and attribution; no code copying without compatible licence and recorded decision)."

Acceptance (verbatim): "reuse decision record per technique (REUSE / ADAPT / REJECT + reason + licence), links to exact commits, executable verification where feasible (e.g. build their Safari target), no copied code without ADR." Evidence (verbatim): "docs/discovery/mobile/oss-reuse.md."

Merged work: PR #87 (merge `6255970d`, base `main`, 2026-12-03). Jira status is still To Do although Jira comment 31492 reports delivery.

| # | Criterion | Status | Evidence | Gap |
|---|---|---|---|---|
| 1 | Reuse decision record per technique with reason | PASS | `docs/discovery/mobile/oss-reuse.md` decisions table L87-111 (T1-T17: REUSE, ADAPT, REJECT, plus T15 DEFER and T17 NO PRECEDENT); `docs/discovery/mobile/data/oss-reuse.json` | T15 (Safari packaging) is DEFER and T17 NO PRECEDENT, which are outside the REUSE/ADAPT/REJECT vocabulary; both carry a reason |
| 2 | Licence recorded | PASS | project table L21-26 (MIT, MIT, AGPL-3.0 idea-only, Apache-2.0 for `client/browser`); licence discipline L16-19 | Licence is recorded per project, not repeated per technique row |
| 3 | Links to exact commits | PASS | L21-26: Refined GitHub `06d22eea...`, Gitako `a4c7ac87...`, Octotree `470747c7...`, Sourcegraph `c864f15a...` (full 40-hex ids, dates); MDN BCD commit `57a95383...` L65 | Pins equal repository HEAD at review time 2026-12-03 and drift weekly (L117, Open items) |
| 4 | Executable verification where feasible | NOT_RUN | L13: "No code was executed, no extension was installed, nothing was copied"; T15 `xcrun safari-web-extension-converter` was not run and Xcode/Apple account are out of scope (L109) | The criterion is qualified "where feasible". Safari is not feasible here (no Xcode, no purchase). The study does not record a feasibility judgement for the non-Safari targets (for example building Refined GitHub's Firefox target), so the qualifier is not evidenced either way: NOT_VERIFIED that nothing else was feasible |
| 5 | No copied code without ADR | PASS | L16-19 and T16 (L110: vendoring REJECT; no licence ADR exists, none needed); Jira 31492 "no code copied" | Cannot be proven from the document alone; no vendored third-party file was located in the study's scope |
| 6 | Studied topics covered (packaging, DOM drift, soft nav, mobile detection, permissions UX, per-browser manifest) | PASS | sections (a)-(e) L39-86 | none |

Transition recommendation: **KEEP_OPEN** (strict reading; one owner decision away from DONE_OK). Exact missing item: criterion 4, executable verification where feasible. Either (a) the owner records on the ticket that executable verification was not feasible or not required for a docs-only study (a WAIVE or DEFER of that one clause, recorded with owner and trigger, which keeps it NOT_RUN, not PASS), or (b) a build of one comparable target is run and its result committed. Every other criterion is PASS.
