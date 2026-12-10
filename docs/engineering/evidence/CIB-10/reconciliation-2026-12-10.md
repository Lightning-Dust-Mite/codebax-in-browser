# CIB-10 reconciliation, 2026-12-10

Ticket: CIB-10 "[MVP0][spike] Octohint, OctoLinker, GitHub-native hands-on audit" (Jira status In Progress, unassigned, parent CIB-1). Base: `origin/mvp-1.1` at `677838eef44f5f9b54b1fd8fd5a600cf78fad535`.

Method: read-only. Jira description and all 4 comments read live 2026-12-10 (via the Atlassian MCP, no write); CIB-21 read. Repo files below were opened at the base revision with `git show origin/mvp-1.1:<path>`. No build, browser or test was run. A PASS here means a committed document or artifact at this revision covers the criterion as written; the original measurements (2026-12-02) were NOT re-run. No hosted CI evidence is relied on. This supersedes nothing in `docs/engineering/evidence/RECON-2026-12-09/CIB-10.md`; it re-verifies it and adds the CIB-21 outcome that changed since.

## Per-criterion status

| # | Criterion (Jira) | Status | Evidence (command, revision) | Gap and exact owner action |
|---|---|---|---|---|
| 1 | Per-tool def/ref precision, recall, coverage table | FAIL (not met) | `git show origin/mvp-1.1:docs/discovery/RESULTS.md` at 677838ee: Octohint single probe, no navigation observed (section "CIB-10: Octohint + GitHub native in real Chromium 143", n=1); GitHub native n=4, `self.connect` reference precision 2/6; OctoLinker metadata row only ("link-based, not semantic"), never run | No table with recall or coverage exists for any tool. Founder decision needed: ACCEPT the n=1/n=4 probes as sufficient for the MVP0 build-vs-reuse gate (record as DEFERRED to CIB-21), or fund a bounded labeled-fixture run. |
| 2 | Python support per tool | PASS (partial) | RESULTS.md Octohint prelim section: semantic only for TS/JS/CSS, other languages token-match (`src/services/simple.ts`); native Python probe on pallets-eco/blinker @c336405. Same file, same revision | OctoLinker Python support is metadata only. Owner: accept as stated or run (see 1). |
| 3 | Private-repo and PR support per tool | NOT_VERIFIED | RESULTS.md: Octohint prelim says private-repo and PR-diff issues are open upstream since 2017-2019 (issue-tracker statement, not tested); follow-up section lists PR diffs "not yet checked"; no per-tool test exists | Needs a login/private fixture or PR fixture decision; private-repo testing needs founder-authorized credentials. Owner: decide whether to DEFER to MVP1 (CIB-21 scope includes PR diffs). |
| 4 | Runtime cost per tool | PASS for Octohint (sizes only); NOT_RUN for OctoLinker and native | RESULTS.md Octohint prelim: content script 470,645 B raw / 137,979 B gzip, service worker 4,327,127 B raw / 1,166,838 B gzip, injected on every page of 4 hosts | No latency or memory measure for any tool; Jira comment 31334 says single probe. Owner: DEFER to measurement in MVP1 or accept. |
| 5 | Evidence files committed under docs/discovery | PASS with path drift | `git ls-tree -r --name-only origin/mvp-1.1 benchmarks/mvp0` shows `evidence/{octohint,octohint-source-build,github-native,github-native-main}`, `octohint_probe.mjs`, `github_native_probe.mjs`; narrative at `docs/discovery/RESULTS.md` | Raw evidence is under `benchmarks/mvp0/`, and RESULTS.md cites `discovery/bench/...` and `evidence/...` paths that no longer exist at those names. Owner: accept the location (a docs-only path note is closable, see below). |
| 6 | Negative cases: shadowing, aliases, same-name symbols | NOT_RUN for these tools | RESULTS.md: probe cases are import, call, self-method; the negative fixtures in RESULTS.md cover analyzer engines, not Octohint or native | Needs a labeled fixture run (see 1). Same-name/docstring behaviour of native is partly observed (4 of 6 `self.connect` references are docstring mentions). |
| 7 | Security: isolated dir, no repo code execution | PASS (as reported) | RESULTS.md: build `pnpm install --ignore-scripts --frozen-lockfile`; `benchmarks/mvp0/octohint_probe.mjs` uses `fs.mkdtempSync(path.join(os.tmpdir(), "cb-probe-"))` for its browser profile (checked with `git show`, 677838ee) | Isolation of the source build dir is author-stated, not independently verified. |
| 8 | DoD: findings recorded in HVDL-39 comment | NOT_VERIFIED | HVDL-39 is outside project CIB and was not read. `docs/discovery/adr/0001-build-vs-reuse.md` cites HVDL-39 and RESULTS.md as its evidence | Owner confirms an HVDL-39 comment exists. |
| S | Scope: source/license/issue audit | PASS (license, activity); issue audit NOT_VERIFIED | RESULTS.md "Licence and activity metadata": octohint MIT, last push 2024-09-07; OctoLinker MIT, 2023-10-02 | No open-issue audit beyond one sentence in the Octohint section. |

## Change since the 2026-12-09 audit: CIB-21

The at-scale native comparison (CIB-21, Jira In Progress) is the natural home for the missing native numbers. `docs/engineering/NATIVE-PANEL-DIAGNOSIS.md` (status 2026-12-04) records that at-scale collection through github.com pages is NOT APPROVED by the founder. Eleven live queries were run instead (raw texts under `docs/engineering/evidence/native-panel/`). So criterion 1 for GitHub native cannot be closed by scaling up without a founder reopen decision. Offline replay of the 17 recorded panels is possible with no network but does not provide recall or coverage.

## Recommendation

KEEP_OPEN (Jira transition is the coordinator's/owner's; not done here). Core criterion 1 is FAIL and stays blocking; it is not downgraded. A founder options packet is needed with: (a) re-scope CIB-10 to "probe-level evidence, n=1/n=4", moving criteria 1, 3, 4, 6 to DEFERRED under CIB-21 with the founder's native-panel decision as the named trigger, or (b) keep open and fund a labeled-fixture run for Octohint and OctoLinker. OctoLinker is never run; the owner should record an explicit DEFER or run it.

## Closable-by-docs gap, not done

The path drift in criterion 5 can be fixed by a note in RESULTS.md, but `docs/discovery/` is outside this ticket's reconciliation scope and doing so would not change any status; left to the owner.
