# Developer-preview build guide (CIB-77)

Status: developer preview, NOT for end users. This page says what a developer can obtain and load today, what that build does, and what it does not. It
adds no result: every figure and claim below cites an existing document, and anything without a source is `NOT_VERIFIED`. `READY_FOR_RELEASE` stays
false ([FOUNDER-DECISIONS-2026-12-04.md](../discovery/FOUNDER-DECISIONS-2026-12-04.md), P4-2).

A developer preview is allowed before Gate B with no release claim and no IDE-grade accuracy claim (P4-2). The engine and bundled-dependency licence
audit is required before ANY external distribution; until then use is controlled development and verification only. Do not publish, attach to a release
or hand these builds to users.

## 1. The four artifact classes

Classes named by founder decision P4-2 ([FOUNDER-DECISIONS-2026-12-04.md](../discovery/FOUNDER-DECISIONS-2026-12-04.md)). Only the first has a downloadable artifact today.

| Class | What it is | Obtainable today | Basis |
|---|---|---|---|
| TS-only | the extension built without a Python engine; the Python routing switch is off | YES: the `chrome-e2e` hosted artifact (section 2) | `chrome-e2e.yml` builds without the engine and zips that build ([HOSTED-CHROME-E2E.md](HOSTED-CHROME-E2E.md)); P4 status table in FOUNDER-DECISIONS-2026-12-04.md ("`chrome-e2e.yml` zips the TS-only build") |
| Python-capable development | a build that contains the validated Python engine, with Python routing on | NOT_VERIFIED as a download. PR #233 is merged (9237fe53): job `chrome-e2e-python` in `pyright-overlay-build.yml` builds `codebax-extension-py-dev-<short>.zip` and its public upload is gated off until the owner enables it. No such zip has been observed here from current main. `NOT_VERIFIED` | P4-2: "Developer ZIP"; PR #233 merged; `pyright-overlay-build.yml` |
| E2E verification | the build the hosted harness loads, plus its evidence (`report.json`, `provenance.json`, `extension-files.sha256`) | YES, as the same `chrome-e2e` artifact; the Python variant is built inside job `chrome-e2e-python` and is not published as a download | HOSTED-CHROME-E2E.md, "Python worker verification" and "Provenance" |
| Release-ready | a candidate that passed the release criteria | NO. Does not exist. `READY_FOR_RELEASE` is false | P4-2 |

A Python-capable build also requires an engine that exists only as a CI-built, hash-locked artifact (`apps/extension/py-engine.lock.json`); the hosted job
refuses to build it unless the engine bytes equal the lock ([HOSTED-CHROME-E2E.md](HOSTED-CHROME-E2E.md), "Python worker verification").

## 2. Obtain the existing TS-only zip from hosted CI

The workflow `chrome-e2e` ([chrome-e2e.yml](../../.github/workflows/chrome-e2e.yml)) packages the exact build it tested and uploads it as part of the
evidence artifact.

- Artifact name: `chrome-e2e-<head sha>` (the pull request head SHA, else the run SHA). Retention: 7 days, so an old run has no artifact.
- Runs on a pull request touching `tools/chrome-e2e/**`, `apps/extension/**`, the lockfile, `package.json` or the workflow itself, and on manual
  `workflow_dispatch` (input `base_ref`). A commit that matches none of these may have no run. Which commits have a live artifact is checked per run.
- Contents relevant here: `codebax-extension-chrome-mv3.zip` and `codebax-extension-chrome-mv3.zip.sha256`; `provenance.json` also records the zip sha256
  (`extensionZipSha256`), the PR head and base SHAs and the run id.

```
gh run list --repo Lightning-Dust-Mite/codebax-in-browser --workflow chrome-e2e --limit 10
gh run download <run-id> --repo Lightning-Dust-Mite/codebax-in-browser -n chrome-e2e-<head sha> -D <new empty dir>
cd <that dir> && sha256sum -c codebax-extension-chrome-mv3.zip.sha256
```

`chrome-e2e` does not run on a push to `main`: after a merge there is no run named for the merge commit. Use the artifact of the last pull request run whose
head tree is identical to `main` (`git diff <head sha> origin/main` prints nothing; a merge of a pull request whose head already contained `main` has the
same tree as that head), or start a run with `workflow_dispatch`. Example, verified for `main` at 96e53fe (the merge of #244): run 47597287675, artifact
`chrome-e2e-6ce17b8d82a8a6533c5f811fd3de60f19e60064b`, zip sha256 `f54d4f414cb636c19b77b1d2949042e4d80cb670fbe69ea756c641cdcff61623`, `lazy.js` 17311 B gzip;
it holds Go to Definition, Alt-click usages, the index offer and the touch Navigate toggle. It expires after 7 days.

Verify the sha256 before loading, and compare it with `extensionZipSha256` in `provenance.json`. A matching sha256 shows the file is the one that run
packaged. It is not a signature, and the zip is not reproducible-build evidence (NOT_VERIFIED). Treat a downloaded archive as untrusted data: extract it
into its own new, empty directory.

## 3. Load it unpacked in Chromium

1. Unzip `codebax-extension-chrome-mv3.zip` into a new, empty directory. The zip is packaged from the build the harness loads with `--load-extension`
   (the local build output directory is `apps/extension/.output/chrome-mv3/`); check that `manifest.json` is at the top of the extracted directory.
2. Open `chrome://extensions`, enable Developer mode, choose Load unpacked, select that directory.
3. Use a throwaway profile. Nothing here has been run against a signed-in browsing profile.

Only the hosted harness's pinned Chrome for Testing run (headed, under Xvfb, Linux) is verified. A manual load in your own Chrome or Chromium, on any OS,
is NOT_VERIFIED, and so are Mac behaviour and any real-device performance ([HOSTED-CHROME-E2E.md](HOSTED-CHROME-E2E.md), "Design limits").

## 4. What works today

All of this is observed behaviour of one pinned Chrome in hosted runs, on fixtures, per [HOSTED-CHROME-E2E.md](HOSTED-CHROME-E2E.md). None of it is
verified on live github.com.

- The extension loads in real Chrome; the service worker and the offscreen document are created and closed by the production lifecycle.
- The real TypeScript compiler analyses a fixture through the production messaging path; shards are stored in IndexedDB and decode to the literal
  definition and reference positions expected by the harness.
- No CSP violation and no prohibited network request on any observed target, other than the harness's own negative controls (with the coverage stated
  in that document's "CSP coverage, stated precisely").
- Go to Definition and Alt-click usages on the github.com FIXTURE page (hosted real Chrome, `github-fixture-evidence.json`; see the observation dates below):
  a trusted Cmd/Ctrl-click inside the code lines is claimed and a modified click outside them or on a link is left to the page; `alt-click-opens-usages`
  was PASS at run 47598502976 (#248 head, when the panel's shadow root was open) and is NOT_VERIFIED in every later run (47600192050 #250, 47601998438 main, 47602953458 #254): since #250 the panel is in a closed shadow root, which the harness's page-world probe cannot see. That is a harness gap, not yet a re-observed pass: the fix (PR #258, a pierced CDP read plus an assertion that the page world still cannot see the panel) must land and be observed first; `click-navigates-to-exact-commit-url` PASS (exactly one document request, to
  `/fixture-owner/fixture-repo/blob/<fixture sha>/src/util.ts`); a page whose embedded data names another commit refuses and navigates nowhere; the same
  file at another commit says "not indexed" and navigates nowhere; every worker API request was an expected fixture GET. What the evidence is, exactly:
  the page's request is answered by the extension's own service worker (`background.js`), whose GitHub API lookups are answered by the harness through
  Fetch interception (nothing leaves the machine), against a snapshot that the harness-composed analysis step stored earlier in the run (the production
  modules composed inside the worker, not `background.js`'s own indexing flow). It is fixture evidence, not live github.com and not a real device.
- Delivery on a fixture page (github.com fixture phase): no `lazy.js` request before a trusted user intent, then `lazy.js` delivered exactly once after
  it, running in the bootstrap's isolated world (the last item is NOT_VERIFIED when the debugger channel does not report it).
- Python, in the hosted `chrome-e2e-python` job only: the offscreen document constructs one `pyWorker.js` worker, which analyses a three-file fixture.
  Cancel is acknowledged and the worker terminated. This calls the production analysis step directly; it does not go through click or routing, and
  nothing in the shipped TS-only extension enables Python.

## 5. What does NOT work, or is not verified

| Item | State | Source |
|---|---|---|
| Click path (modifier-click to Go to Definition) | Wired (CIB-27, #243). A trusted Cmd-click (macOS) or Ctrl-click (elsewhere) on a token in the code lines looks up the definition in the stored snapshot and, only when the worker's reply names exactly the commit and file the page displays, does ONE hard load of the permalink at that full commit SHA in the same repository (a same-file target scrolls instead). Wrong commit, other file, no page hint or an unindexed snapshot: a notice or the "page out of date" chip, never a navigation. A repository that is not indexed yet shows "This version is not indexed yet." (with an "Index this version" button). Real-Chrome fixture PASS (section 4); NOT_VERIFIED on live github.com and on any real device or Mac | `src/lazy/boot.ts`, `sink.ts`, `navigate.ts`; HOSTED-CHROME-E2E.md, github fixture phase; PR #243, #248 |
| Usages panel (Alt-click), index offer, mobile Navigate toggle | Wired (CIB-27, #244; panel hardening merged in #250). A trusted Alt-click on a token in the code lines opens a usages panel for the displayed commit; a row jump is ONE hard load of the same-commit permalink and is accepted only for the user's own trusted click or Enter on that row (a script's click never navigates: #250 closed the panel's shadow root and ties the jump to the user's own trusted event). A same-file jump scrolls and leaves a "Back to line N" chip. An unindexed repository offers "Index this version"; nothing is sent until the user presses Start. On a touch device a "Navigate" toggle (off by default) lets a single-finger tap on a token open the same lookup in a bottom sheet. Real-Chrome fixture PASS for the exact-commit navigation (section 4); the Alt-click panel view is NOT_VERIFIED on current main until PR #258 lands (section 4); NOT_VERIFIED: the touch toggle and sheet, the index offer and its progress and cancel UI in real Chrome, and every real-device and live github.com behaviour | `src/lazy/usagesWiring.ts`, `advancedController.ts`, `panelHost.ts`; PR #244, #248 |
| Python routing | build-derived (`PYTHON_ANALYSIS_ENABLED` is on only in a build that names an engine) and OFF in engine-less builds, including the TS-only zip | HOSTED-CHROME-E2E.md; P4-2 (PR #229) |
| Python-capable zip | PR #233 merged; zip not observed from current main (NOT_VERIFIED); public upload gated off | section 1 |
| Accuracy (definitions, references, either language) | NOT_VERIFIED. Gate B is `NOT_RUN`. The fake-engine routing tests are routing evidence, not Pyright accuracy evidence | P4-2 |
| Release, IDE-grade navigation | no claim is made. `READY_FOR_RELEASE` is false | P4-2 |
| External targets (stdlib, site-packages, typeshed, `node_modules`, `lib.d.ts`) | shown as external or unresolved; never mapped to an invented repository location. Navigating into external libraries is a future enhancement, not MVP 1.0 | FOUNDER-DECISIONS-2026-12-04.md third packet; ADR-0004 "Note 2026-12-06" |
| Live github.com DOM and CSP, soft navigation, real network | NOT_VERIFIED | HOSTED-CHROME-E2E.md |
| After you open another file without a page reload (GitHub file tree, or Back/Forward) | Codebax cannot confirm which commit the page shows. It does not navigate; it shows "This page may be out of date" with a Refresh button. Refresh, or open the file directly, to use Go to Definition and Find Usages there. Codebax never reloads the page by itself. Fixture evidence on main (history.pushState, unchanged embedded data; hosted real-Chrome assertions merged in #274, `requestShard` sends nothing without a hint since #273); GitHub's own navigation is NOT_VERIFIED in the harness | ADR-0013 A5; PR #273 (0ddef39a), #274 (92c3719c) |
| 30 MiB memory budget, Mac and device performance, mobile | NOT_VERIFIED; a hosted Linux runner is not evidence for them | HOSTED-CHROME-E2E.md, "Design limits" |
| Licence compliance for external distribution | audit NOT_RUN; inventory and attribution work exist ([PY-ENGINE-LICENCE-INVENTORY.md](PY-ENGINE-LICENCE-INVENTORY.md), [DEPENDENCY-LICENSES.md](../DEPENDENCY-LICENSES.md)), described there as not legal clearance | DEPENDENCY-LICENSES.md; P4-2 |

## 6. Size reporting (founder decision P4-4, ADR-0009)

Required for every developer preview: report these separately, with tool, command, revision and environment, and never add them into one number. Install
size is not dormant cost and not first-use cost ([ADR-0009](../discovery/adr/0009-true-lazy-delivery.md), "Package-size reporting requirement"). No new
numeric budget is set by P4-4. Figures below are only those already recorded in the repository. Everything else is `NOT_VERIFIED` and not estimated.

| Item | Value | Source and limits |
|---|---|---|
| Bootstrap (`content.js`) gzip | 2151 to 2173 B. Gate: at most 5 KiB gzip | FOUNDER-DECISIONS-2026-12-04.md P4-1 (hosted CI, composed with inert stubs); ADR-0009 |
| Lazy chunk (`lazy.js`) gzip | MEASURED in hosted CI on `main` 96e53fef (the merge of #244, run 47597287675): 51490 B raw, 17311 B gzip, with the Go to Definition, Alt-click usages, index offer and Navigate toggle wired. Enforced gate: `LAZY_CHUNK_BUDGET_GZ_BYTES` = 20480 B gzip (20 KiB) since the 2026-12-07 whole-scope founder decision (`src/gates/size-gate.ts`; 18432 B, then 17920 B from #246, before). The earlier figures in the project documents (9760 B raw / 4060 B gz with the controllers unwired, a 4096 B gate, and the 15369 B gz composed-with-stubs candidate) are superseded | `scripts/check-built.ts` "built file" lines in the `real-chrome` job log; gzip is Node `zlib.gzipSync(bytes, { level: 9 })` over each built file, on a hosted Linux runner. Not the browser's transfer encoding and not the zip |
| Python engine | `codebaxEngine.js` 3,278,197 B raw (sha256 `d5e0bda2...c318`, the current lock); its gz size and the combined raw/gz totals are NOT_VERIFIED (the 741,874 B gz figure belongs to the superseded `fc947cc9...` engine). `typeshed-stdlib.js` 3,016,626 B raw / 475,838 B gz (unchanged) | `apps/extension/py-engine.lock.json`; [BUILD-OVERLAY-1.1.415.md](../discovery/py-engine/BUILD-OVERLAY-1.1.415.md) (CIB-75 addendum, line 143). Files from the overlay build; file sizes on disk, not the in-extension footprint. The TS-only zip does not contain them |
| TypeScript engine | NOT_VERIFIED. No size is recorded in the documents read for this page | none |
| Typeshed and analyzer data | the stdlib stubs file above (475,838 B gz). Any other analyzer data: NOT_VERIFIED | BUILD-OVERLAY-1.1.415.md |
| Compressed zip | NOT_VERIFIED. The hosted run produces the file; no size is recorded in a repository document. Read it from the downloaded artifact and report it with its run id | `chrome-e2e.yml` |
| Unpacked size | NOT_VERIFIED. Measure the extracted directory and report tool and command | none |
| Runtime memory and loading costs | NOT_VERIFIED as product numbers. Hosted heap figures in `python-evidence.json` and the report are informational; the first-use latency, parse, heap and isolated-world handshake of the lazy chunk have no real-browser measurement | HOSTED-CHROME-E2E.md; ADR-0009 NOT_VERIFIED list |

When you publish numbers for a preview, add the missing rows from your own measured artifact and name the run id, as ADR-0009 requires; do not copy the
candidates above as results.

## 7. Related

[HOSTED-CHROME-E2E.md](HOSTED-CHROME-E2E.md) (what the harness proves and does not), [PYRIGHT-OVERLAY-CI.md](PYRIGHT-OVERLAY-CI.md) (the engine build),
[QUALITY-GATES.md](QUALITY-GATES.md), [WORKLOAD-CLASSIFICATION.md](WORKLOAD-CLASSIFICATION.md) (local resource rules), ADR-0009 and ADR-0010.

## Tier A partial-serving preview switch (CIB-97)

Release builds and the hosted `chrome-e2e` zip keep `SERVE_PARTIAL_TIER_A` OFF: a stored partial index answers `incomplete` ("Not found in this version's partial index.") and nothing is served from it ([ADR-0016](../discovery/adr/0016-missing-external-tsconfig-settings.md) section 6.2: precision of served partial results is NOT_VERIFIED until Gate B measures it).

A developer-preview build can turn the switch ON at build time, by environment variable (default OFF; any value but exactly `1` is OFF):

```sh
cd apps/extension
CODEBAX_SERVE_PARTIAL_TIER_A=1 pnpm build        # load apps/extension/.output/chrome-mv3 unpacked
```

`check-built` prints `serve partial tier A: ON (developer preview: accuracy NOT_VERIFIED, never a release build)` and fails if the build's recorded flag differs from the environment. With the switch ON, a Cmd/Ctrl-click on a Tier A name (a plain import chain proven under every module resolution) in a repository whose index is partial shows "Partial index: definition at <path>, line N." with [Open] [Dismiss]; Open navigates to the same-commit permalink. Member accesses, abstentions and misses show "Not found in this version's partial index.". The hosted `chrome-e2e` run exercises this on a copy of its own build whose one switch literal is flipped (`tier-a-on/report.json` in the evidence artifact); the workflow itself cannot be given the variable without editing it.
