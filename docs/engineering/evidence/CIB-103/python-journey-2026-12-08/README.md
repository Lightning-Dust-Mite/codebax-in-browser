# Python G1 user journey: method, runs and findings (CIB-103, 2026-12-08)

Python is **EXPERIMENTAL**: a developer-preview build-time flag, accuracy NOT_VERIFIED, and nothing here is a support, accuracy or
IDE-grade claim. Every run below is a fixture run on one local machine (LOCAL_EQUIVALENT), never a required-CI PASS. Fixture evidence
never substitutes for the mandatory LIVE github.com evidence. Live Python (G2, `GJ-PY-JOURNEY-001`) is NOT_RUN: it waits on a pinned
repository decision.

This closes blocker B1 of `../python-golden-2026-12-08/README.md`: the G1 harness now has a Python flow (a fake `.py` blob page, a
Python tarball and the fake API answers for it). Contract: `docs/engineering/GOLDEN-JOURNEYS.md`, section "Python G1 journey".

## 1. Method

- **Harness** (`tools/chrome-e2e/pyJourney.mjs`, wired into `ghPhase.mjs`, active only with `PY_VERIFY=1`). It adds two commits of the
  fixture repository, `8888...8888` and `9999...9999`. Both hold `pyFixture.mjs` `PY_FILES`, and neither has a stored snapshot.
  - Their API answers, tarballs and blob pages are served through CDP Fetch, as for the TypeScript index flows.
  - Each flow navigates to `app.py` and makes the definition gesture on `helper` (line 7, Cmd-click on macOS). It presses Index this
    version, dismisses the idle view (py1 with the button, py2 with Escape), and starts a REAL job. In that job the worker downloads the
    tarball and the real offscreen Python worker analyses it.
  - The flow waits for a finished card by buttons (no visible Cancel), not by text. Then it dismisses the finished view the same way
    and makes the next gesture on the same document.
  - The tarball response is held until a running card (a visible Cancel) is recorded.
  - The trace is informational only, so the harness gains no assertion.
- **Expectations**: `tools/chrome-e2e/golden/scenarios.mjs` `PY_EXPECT` and GJ-PY-INDEX-001 to GJ-PY-OPEN-001. They were written by hand
  from the fixture text and the contract rules, and committed in `7ceb13b2` **before** the first Python journey run (run 1 below).
  Sources:
  - the offer sentence and buttons (language-independent, GJ-TS-INDEX-001);
  - the finished-view button rule of GJ-TS-INDEX-004 (visible buttons exactly [Dismiss]; ADR-0007 A9 forbids re-offering "Index this
    version" for an identical rebuild);
  - ADR-0004 ("cross-file targets navigate to the SAME snapshot SHA URL with `#L<line>`");
  - `analyzerHost.ts:66` (no Tier A for Python, so no partial label card).

  Expected Open URLs: `https://github.com/fixture-owner/fixture-repo/blob/<sha>/pkg/core.py#L9` (`def helper()` is pkg/core.py line 9).
- **No product text exists for a Python job card**, so no running or finished text is an expectation. A running card is one with a
  visible Cancel, and a finished card is one whose visible buttons are exactly [Dismiss]. The texts are recorded below as observations
  (GJ-PY-TEXT-001, NOT_VERIFIED).
- **Judges**: `golden/pyJourney.mjs`, run through `cli.mjs --layer g1 --lang python`. The judges read observations only, never a harness
  verdict field (the harness verdict is the separate gate GJ-GATE-G1-HARNESS).
- **Build under test**: the local Python-routing developer build of `../python-golden-2026-12-08/README.md` run 3. It was built from
  `54b22f3d`; `git diff 131d49a9 -- apps/extension tools/chrome-e2e/swHarness.ts` is empty. It has engine INCLUDED, `py-flag.json`
  `{"enabled":true}`, Tier A OFF, and build tree sha256 `63636a7f...792a0f` (12 files). It was copied read-only to a scratch directory
  and passed with `--ext-dir`.
- **Browser**: Chrome for Testing 143.0.7499.4, headed, macOS 24.6.0 x64, Node 24.20.0. The profile is a throw-away `mkdtemp` profile,
  the DevTools port is ephemeral (`--remote-debugging-port=0`), and the fixture server is on port 0. No fixed port was used. Admission
  (`memory-admission.py check --weight heavy`) returned ADMIT (pressure 1) before each browser run.

## 2. Runs

Commit SHAs below are those the runs used, before the branch was rebased onto `mvp-1.0` `baedf4b2`. That rebase changed only
`tools/campaign/**` and docs, and nothing under `tools/chrome-e2e/` or `apps/extension/`. Mapping: `7ceb13b2` (literals) is now
`1f183c69`, and `7dc679b1` (run 1 head) is now `593ce96d`.

| # | Command | Evidence class | Result |
|---|---|---|---|
| 0 | `cli.mjs --layer g1,g3 --reuse <TS harness output g1-run6>`, before and after the change | replay | TypeScript rows (status, reasons, observed, expected) identical, PASS exit 0 both times. The Python rows are non-mandatory NOT_RUN |
| 1 | `cli.mjs --layer g1 --lang python --ext-dir <build>` at `7dc679b1` | LOCAL_EQUIVALENT fresh run | **PASS, exit 0**: 10 PASS (gate + 9 scenarios), 0 FAIL, 0 BLOCKED, 2 NOT_RUN (declared gaps TEXT-001, USAGES-001). Harness VERDICT PASS, 109 assertions, 0 failed. 525.9 s wall, 49.4 s user + 12.0 s sys |
| 2 | `cli.mjs --layer g1 --lang python --ext-dir <build> --negative-control py-reask-off` (re-ask removed from a copy of `lazy.js`) | LOCAL_EQUIVALENT fresh run | **DETECTED** (exit 0): GJ-PY-NEXT-001, GJ-PY-RESULT-001 and GJ-PY-OPEN-001 FAIL in both flows. The next gesture showed "This version is not indexed yet." [Index this version, Dismiss], there were 0 Document requests, and the tab stayed on app.py. INDEX-001..004 and IDLE-001/002 still PASS. Unrelated, as expected: the harness gate FAILs on the TypeScript `index-flow-1/2-next-click-works-after-indexing`. 550.4 s wall |
| 2b | `cli.mjs --layer g1,g3` fresh on the edited harness (rebased head `08803a37`), local TypeScript-only build (routing OFF, Tier A OFF; tree `d40920b84b4f...`) | LOCAL_EQUIVALENT fresh run | **PASS, exit 0**: gate + 11 TypeScript scenarios PASS (Tier A child, flow 3, Open included). The Python rows are non-mandatory NOT_RUN. 682.2 s wall |
| 3 | `--negative-control py-wrong-commit` and `py-tamper-line`, `--reuse` run 1 | replay | both DETECTED: only GJ-PY-OPEN-001 FAIL |
| 4 | `--lang python --reuse <TS harness output>` / `--lang python --ext-dir <build without pyright/>` / `--layer g2 --lang python` | replay / no browser | NOT_RUN exit 3 / BLOCKED exit 2 / NOT_RUN exit 3 (GJ-PY-JOURNEY-001 declared gap) |
| 5 | `node --test tools/quality-gates/*.test.mjs tools/chrome-e2e/*.test.mjs tools/chrome-e2e/golden/*.test.mjs` | unit, no network | 455 tests PASS |
| 6 | Mutation probe: one judge rule disabled at a time, golden unit tests run | unit | 4 of 4 mutants killed (below) |

Run 1 is committed beside this file as `golden-report.json`, with local paths redacted. The trimmed observation with its provenance is
`tools/chrome-e2e/golden/fixtures/py-journey-observed.json`. Hashes of the out dir (not committed): `report.json` `a7b933ed17019700...`
and `golden-report.json` `072dfe2e783c43fc...`. Screenshots taken (not committed): `golden-py-unindexed-offer.png`,
`golden-py-index-finished.png` and `golden-py-definition-destination.png`.

Cost: the harness run under `PY_VERIFY` took 523 s, against 306 s for the earlier PY_VERIFY run without the journey. Of the 217 s added,
183 s are three 61 s call-budget waits (one before each Python flow, and one after them so the later TypeScript row-click step keeps the
budget it had before).

Mutation probe (`judge rule disabled -> failing golden unit tests`):
- M1, the completion Dismiss-only rule: 2 failing tests.
- M2, NEXT's held "not indexed" rule: 3 failing tests.
- M3, RESULT's exactly-one-navigation rule: 3 failing tests.
- M4, the `python-build` gating in `evaluate`: 2 failing tests, including the existing TypeScript replay test.

## 3. Expected vs observed (run 1, both flows identical in shape)

| Step | Expected (hand-written) | Observed |
|---|---|---|
| Offer | "This version is not indexed yet.", buttons exactly [Dismiss, Index this version] | same |
| Idle view | Start indexing and Dismiss, no Cancel; Dismiss (py1) / Escape (py2) removes it | same; 0 cards after |
| Job | the worker downloads this commit's tarball; the job ends in a card with buttons exactly [Dismiss] | 1 tarball request per commit, answered; finished card [Dismiss] |
| Progress | a running card with a visible Cancel, then the finished card; at least 2 distinct texts | texts "Starting indexing", "Indexing", "Indexing complete"; Cancel seen; hold released by `running-card-already-recorded` (see limits) |
| Finished view | exactly 1 card, [Dismiss], no skipped claim; text NOT specified | "Indexing complete" [Dismiss] (text recorded, not judged) |
| Next gesture | same document (marker), no reload, no not-indexed card, no finished view | marker intact; 0 cards after the gesture; no request for app.py |
| Result | direct navigation, exactly 1 Document request at the same commit | 1 request: `.../blob/<sha>/pkg/core.py`, 379 ms (py1) and 313 ms (py2) after the gesture |
| Open URL | `.../blob/8888...8888/pkg/core.py#L9` (py1), `.../blob/9999...9999/pkg/core.py#L9` (py2) | identical, read from the tab's navigation history (fragment included) |

## 4. Findings (contract vs observation; none blessed into an expectation)

1. **The finished text "Indexing complete" is not in any product document.** It comes from `indexProgressView.ts` for a non-partial
   job. The Python index of this fixture is complete, not partial, so the TypeScript "Partial index: ..." sentence correctly does not
   appear. The text stays NOT_VERIFIED (GJ-PY-TEXT-001) until product writes it down.
2. **Running texts: only "Starting indexing" and "Indexing".** No "Downloading", "Extracting" or "N of M files" appeared, and the Python
   analysis reported no per-file counts. `indexProgressView.ts:101` has a `python` phase text ("Indexing Python files"), but no path
   that sets it was found: the service worker sends phase `indexing` (`sw/indexJobs.ts`), and the client's wire table has no `python`
   phase (`lazy/indexClient.ts` `UNITS`). It looks unreachable. This is reported only; product code is not touched here.
3. **No Tier A label and no Open button for Python.** A cross-file definition of the complete Python index navigates directly, as
   ADR-0004 says. That rule is marked in ADR-0004 as "not yet evidenced by any test"; it now has a fixture observation for Python. Open
   therefore means "the navigation the gesture made", not an Open press as in GJ-TS-OPEN-001.
4. **No in-product "experimental" or "preview" wording appears on any Python card.** No card claims support either. Whether a preview
   build should label Python in the UI is a product question, not a test result.
5. Harness artefact, not a product finding: a card's text is recorded as "X | X" (the visible text plus its polite live region), as for
   TypeScript.

## 5. Limits: what this does not prove

- **The hold was not exercised.** In both flows the running card ("Starting indexing", with Cancel) was recorded before the tarball
  request arrived (`running-card-already-recorded`). The progress observation does not depend on the hold. The same rule is accepted
  for TypeScript (GOLDEN-JOURNEYS.md, harness fix record). Smooth progress or counts are not proven.
- **Fixture only.** These are three Python files, one browser, one machine and one run per class. It proves nothing about real
  repositories (Gate B for Python is NOT_VERIFIED), nothing on live github.com, nothing on Chrome 158 (the local browser is 143), and
  nothing on hosted CI. The hosted `chrome-e2e-python` job will drive the flows on its next run, but nothing there judges them until the
  proposal below is applied.
- The definition target (`helper`) is a plain function in another file. The constructor-call rule (ADR-0004, "unverified convention")
  is covered by the engine lane (GJ-PY-ENGINE-DEF-001), not by this journey.
- Usages (Alt-click) for Python: NOT_RUN (GJ-PY-USAGES-001). The harness has no Python Alt-click step. The row contract is also
  unwritten: ADR-0004 lets find-usages list an `__all__` string entry, but the engine has no occurrence for it.
- Memory was not measured: no per-process sampler was run.

## 6. NOT_RUN list

- G2 live github.com for Python (`GJ-PY-JOURNEY-001`), pending a pinned repository decision.
- GJ-PY-TEXT-001 (NOT_VERIFIED: no product text) and GJ-PY-USAGES-001.
- Hosted CI judging of the journey (protected workflow; proposal only).
- G3 device.

## 7. Owner actions

1. Review and apply, or decline, the protected workflow diff in `docs/engineering/proposals/CIB-103-python-journey-ci.md`. It adds one
   judge step to `chrome-e2e-python` and is independent of the engine-lane proposal.
2. Product: write the Python running and finished card texts, or confirm the current ones. Until then GJ-PY-TEXT-001 stays
   NOT_VERIFIED. Decide whether a preview build should label Python as experimental in the UI (finding 4).
3. Live Python (B2, unchanged): choose a pinned public Python repository and commit, then write its expected URL by hand.
4. Engineering (optional): confirm or remove the unreachable `python` progress phase (finding 2), and write the Python usages row
   contract before a Python Alt-click step is added.
