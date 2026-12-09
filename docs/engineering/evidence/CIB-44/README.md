# CIB-44: GitHub adapter regression tests and DOM-change canary

Status: first live run PARTIAL (first-run, one host, one moment). Not a PR gate. Tier 2 (QUALITY-GATES.md).

## What was added

| Piece | File | Needs network |
|---|---|---|
| Regression matrix against the saved fixtures | `apps/extension/src/githubAdapter.regression.test.ts` | no |
| Canary logic (pure judging, scripted run) | `tools/chrome-e2e/live-canary/adapterCanary.mjs` | no (fetch injected) |
| Canary tests (offline, ride along `harness.test.mjs`) | `tools/chrome-e2e/live-canary/adapterCanary.test.mjs` | no |
| Host-run entry point | `tools/chrome-e2e/live-canary/adapterRun.mjs` | yes, anonymous |
| Proposed workflow (owner action O-W) | `docs/engineering/proposals/adapter-canary.workflow.yml` | n/a, not active |

The older single-page canary (`canary.mjs` / `run.mjs`, CIB-27: CSP and embedded-data drift of ONE blob page) is unchanged.

## Method

Regression matrix (acceptance 1, 2): URL shapes (permalink, branch, raw, raw host, blame, tree, commit, PR files, lookalike hosts) against
`parseGithubUrl`; a soft-navigation sequence across view kinds through `watchRoute` (fragment-only change silent, untrusted event ignored);
wrong-commit pages through `readPageHint` (payload showing another commit, branch payload, a SHA planted in the fixture is never read); and
fail-closed behaviour on renamed classes, a missing cursor textarea, an empty page, two code regions, and the captured server-rendered page
(no textarea yet). Fixture provenance is in `apps/extension/tests/fixtures/github/README.md`: two files are CAPTURED from github.com
(2026-12-06), the rest are hand-written approximations. No new capture was added here.

Canary (acceptance 3): `node tools/chrome-e2e/live-canary/adapterRun.mjs` (env `ADAPTER_CANARY_OUT=<file>` writes the JSON report for every
outcome). Anonymous: no token, no cookie, no browser, redirects never followed, at most 8 GETs, 3 s between page GETs.
1. `GET api.github.com/rate_limit` (does not spend quota); read with the cold-click scheduler's `parseRateLimit` and `affordable` and its
   reserve. Unreadable or below reserve: exit 6 BLOCKED, no page requested.
2. Four pages: two blob permalinks of one commit (TS files), one blob branch URL, one PR files view.
3. Blob pages must have exactly one `react-app.embeddedData` script whose payload agrees with the URL (the `pageHint.ts` rule), exactly one
   `.react-code-lines`, and numbered, ascending, unique `.react-file-line` rows (the `githubDom.ts` rules). The PR files page must be
   dormant (route.ts returns null for it); region counts are only observed.
4. Soft-nav contract on live data: each permalink page's payload must be REJECTED for the other page's URL (the stale-payload guard).
5. First 403/429/5xx stops the run, remaining targets are NOT_RUN, exit 3 (not drift). No retry, no header or IP tricks.

Exit codes: 0 match; 1 mismatch; 2 unreachable; 3 rate limited; 4 target refused; 5 too large; 6 blocked. The selector strings are a copy
(tools may not import extension code); a test fails when they drift from `githubDom.ts` / `pageHint.ts`.

## First live run (PARTIAL, first-run)

`first-run.json`, commit 08f7bf89 plus this change, 5 requests, exit 0, verdict OK: all three blob pages MATCH, the PR files page is
dormant, soft-nav stale-payload rejection PARTIAL (server-side only). api quota read 20/60 remaining (other sessions' runs), above the reserve.
GitHub release marker in the reports: e34fc82a7ce5da1ac27cbdc981f6fcc100eaf0fa. One run says nothing about how often GitHub changes.
The provenance `gitCommit` in `first-run.json` is the base commit 08f7bf89, not the head of the pull request that added this change, because the run was made with the change uncommitted on that base.

## NOT_RUN / limits

- Hydrated DOM (client-added `#read-only-cursor-text-area`, hydrated rows without `data-line-number`): needs a browser; covered only by the
  captured `blob-live-hydrated.html`. NOT_RUN by the canary.
- Real soft navigation (Navigation API) in a browser on github.com: NOT_RUN. CIB-79 owns that evidence.
- raw URLs are not requested (they redirect off github.com; the adapter treats them as no route, pinned offline).
- Visible disabled state on an unknown DOM: PASS at unit level only. `apps/extension/src/lazy/definitionControllerDrift.test.ts` feeds the real `hitTestCaret` result for three fixtures into the real controller (hit-to-controller wiring tested; the click goes through a faked preventDefault, not the real content-script wiring). Only `blob-live-ssr.html` is a genuine github.com capture; `drift-renamed-classes.html` and `drift-missing-cursor-area.html` are hand-written approximations (tests/fixtures/github/README.md). Real browser on live github.com: NOT_RUN. End-to-end content-script wiring: NOT_VERIFIED.
- Server HTML is a logged-out view; a logged-in React DOM may differ. NOT_VERIFIED.
- Wiring into a workflow: not done (protected path). Owner action O-W: review and copy `adapter-canary.workflow.yml`; keep it manual.
- Acceptance 1 "saved real pages labelled with capture date and GitHub build": the two captured fixtures carry a date; the GitHub build is
  recorded in canary reports only (`observations.githubRelease`). New captures of PR/raw/branch pages: DEFERRED (owner: next canary owner;
  trigger: first MISMATCH or a GitHub markup change).
