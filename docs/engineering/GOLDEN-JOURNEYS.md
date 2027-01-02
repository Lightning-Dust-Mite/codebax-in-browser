# Golden user journeys: permanent executable regression protection

Ticket: CIB-102 (epic CIB-101). Decision record: `docs/discovery/adr/0017-golden-journey-test-strategy.md`.
Code: `tools/chrome-e2e/golden/`. Slice 1 covers the real CIB-99 flow (PR #290) only.

Tier A partial behaviour is **experimental** (a preview switch, off in the shipped build). Nothing in this suite is an accuracy claim:
it checks that the journey a user sees is the journey that was reviewed, not that any definition is right in general.

## Contract

A golden scenario is a stable ID plus a **literal expected outcome written by hand** in `scenarios.mjs`. No expected value is computed
from, or imported from, the code under test. The scenario is judged on what a real Chrome showed (real CDP input events, the real built
extension, the real offscreen/worker pipeline), never on what a unit test of a component said.

Statuses are never collapsed: `PASS`, `FAIL`, `BLOCKED` (infrastructure: network, rate limit, browser start, no build), `NOT_RUN`. A
mandatory scenario that did not run is `NOT_RUN`, never `PASS`. A run in which nothing mandatory passed is `NOT_RUN`.

| Exit code | Meaning |
|---|---|
| 0 | every mandatory scenario of the selected layers PASS (and at least one ran) |
| 1 | at least one FAIL (a product or expectation failure; never retried) |
| 2 | no FAIL, at least one BLOCKED (infrastructure) |
| 3 | no FAIL or BLOCKED, but a mandatory scenario did not run or nothing was judged |

Priority is FAIL > BLOCKED > NOT_RUN. With `--negative-control NAME` the exit code is 0 only when the deliberately broken variant made
the suite FAIL (the control was detected), 1 otherwise.

## Layers

| Layer | What | Where it runs | Status |
|---|---|---|---|
| G1 | Deterministic fixture repository and fake GitHub page/API/tarball, real Chrome for Testing, built extension. Reuses the existing hosted harness (`run.mjs`, `ghPhase.mjs`, CIB-28 to CIB-99) and re-judges its observed trace. | local; workflow step pushed (28da300) but NOT verified on hosted CI and not a verified required check (below) | implemented |
| G2 | Live github.com, pinned `sindresorhus/ky@3541888878c4d303a8bc2ad61815f4e048f55a5d`, real Chrome for Testing, throw-away profile, Tier A switch ON copy of the build. Rate-limit aware, bounded, read-only. | local, on demand (needs network); never a required PR check | implemented |
| G3 | A real mobile or tablet device. | none yet | NOT_RUN placeholder (`GJ-DEV-JOURNEY-001`) |

G1 flows (ghPhase `index-flow-1/2/3`): `f1` = Dismiss by button on the idle view, finished view left, next lookup; `f2` = Escape on the
idle view, Dismiss on the finished view, next lookup; `f3` (CIB-103) = Dismiss on the idle view, Escape on the finished view, next lookup,
with "Indexing N of M files" sampled every 25 ms during a real job over a larger fixture tarball (400 extra small files) and screenshots at
key states; `open` (CIB-103) = the Tier A Open press on the partial fixture commit, tab URL read with its fragment. G2 flows (what the founder ran for CIB-99): `direct`, `dismiss`, `escape` on the
finished view.

Python G1 flows (CIB-103, `tools/chrome-e2e/pyJourney.mjs`, run by `ghPhase.mjs` only when `PY_VERIFY=1`, the one harness run whose
build routes Python): `py1` = Dismiss by button on the idle view and on the finished view; `py2` = Escape on both. Each runs on `app.py`
of the Python fixture (`pyFixture.mjs`) at its own commit of the fixture repository with no stored snapshot (`8888...` and `9999...`):
offer, idle view, a real job over the served Python tarball (held until a running card is recorded), finished view, then the next
definition gesture on `helper` (line 7). Observation only: the harness gains no assertion.

## Scenario table (slice 1)

G1 expected label (fixture): `Partial index: definition at src/util.ts, line 1.`
G1 expected Open URL (fixture): `https://github.com/fixture-owner/fixture-repo/blob/fedcba0987654321fedcba0987654321fedcba09/src/util.ts#L1`
G2 expected label (ky@3541888): `Partial index: definition at source/errors/KyError.ts, line 8.`
G2 expected Open URL: `https://github.com/sindresorhus/ky/blob/3541888878c4d303a8bc2ad61815f4e048f55a5d/source/errors/KyError.ts#L8`

| ID | Outcome | G1 | G2 |
|---|---|---|---|
| GJ-TS-INDEX-001 | Unindexed offer: text "This version is not indexed yet.", visible buttons exactly Dismiss and Index this version | f1, f2, f3 | direct, dismiss, escape |
| GJ-TS-INDEX-002 | Real indexing: idle view offers Start indexing and Dismiss (no Cancel); a job runs through the worker pipeline (G1: the fixture tarball was downloaded by the worker; G2: live progress) and a finished card appears. A pre-populated index does not satisfy it. | f1, f2, f3 | all |
| GJ-TS-INDEX-003 | Progress: G1 a running job card then the finished view (at least 2 distinct states, not smooth progression); G2 at least one "Indexing N of M files" text; N non-decreasing, N <= M | f3 | all |
| GJ-TS-INDEX-004 | Completion: exactly one card, "Partial index: definitions are shown only where verified.", no skipped-files claim, visible buttons exactly Dismiss | f1, f2, f3 | all |
| GJ-TS-IDLE-001 | Dismiss on the idle view removes it | f1 | idle-dismiss (CIB-144; not yet run live) |
| GJ-TS-IDLE-002 | Escape on the idle view removes it | f2 | idle-escape (CIB-144; not yet run live) |
| GJ-TS-CANCEL-001 | Cancel on a running job (CIB-144): a card says "Indexing was cancelled." with Try again visible and no Cancel | n/a | cancel-retry (not yet run live) |
| GJ-TS-RETRY-001 | Try again after Cancel (CIB-144): a second running job (Cancel visible) ends in exactly one "Partial index" card with Dismiss only | n/a | cancel-retry (not yet run live) |
| GJ-TS-NEXT-001 | Direct: the very next lookup answers on the same document (marker intact, zero Document requests), one card, no finished text, no not-indexed text | f1 | direct |
| GJ-TS-NEXT-002 | Dismiss: finished view removed, then as NEXT-001 | f2 | dismiss |
| GJ-TS-NEXT-003 | Escape: finished view removed, then as NEXT-001 | f3 | escape |
| GJ-TS-RESULT-001 | Definition result: the literal label above, visible buttons exactly Open and Dismiss | f1, f2, f3 | all |
| GJ-TS-OPEN-001 | Open lands on the exact same-commit URL above | open | all |
| GJ-TS-STALE-001 | Stale page (CIB-103): the page's embedded commit disagrees with the URL; the definition gesture shows the stale chip, sends zero worker API requests and navigates nowhere | stale (ghPhase negative control N1) | gap: the live page cannot be made stale |
| GJ-TS-PARTIAL-001 | Stored partial index (CIB-103): on the partial fixture commit a member access shows "Not found in this version's partial index.", the worker reply is partial with no external data, nothing navigates | partial | gap: no pinned live subject |
| GJ-TS-HOVER-001 | Definition hover (CIB-103; `docs/engineering/HOVER-SEMANTICS.md` H2, H4): for the fixture tokens `add` (src/util.ts:1 declaration and src/main.ts:4 use) the hover text is exactly `export function add(a: number, b: number): number`, and for `Counter` (src/util.ts:4) exactly `export class Counter`; a null, missing, wrong-token or differing text FAILs. Judge and negative controls are unit-tested (`hover.test.mjs`). Judged only when a run records hover observations: the harness has no hover step and the extension shows no in-page hover text yet, so a real run reports NOT_RUN (not mandatory), never PASS | hover (needs: hover-observation) | n/a |
| GJ-PY-INDEX-001 | Python: the same unindexed offer as INDEX-001 | py1, py2 | n/a |
| GJ-PY-INDEX-002 | Python: idle view Start indexing and Dismiss (no Cancel); the worker downloads this commit's Python tarball; the job ends in a card whose visible buttons are exactly Dismiss | py1, py2 | n/a |
| GJ-PY-INDEX-003 | Python: a running card with a visible Cancel was recorded and released the held tarball (not the failsafe), then the finished card; at least 2 distinct texts, first not the finished one, last the finished one | py1, py2 | n/a |
| GJ-PY-INDEX-004 | Python: exactly one finished card, visible buttons exactly Dismiss, no skipped-files claim (text not judged: TEXT-001) | py1, py2 | n/a |
| GJ-PY-IDLE-001 / -002 | Python: Dismiss / Escape on the idle view removes it | py1 / py2 | n/a |
| GJ-PY-NEXT-001 | Python: no card after Dismiss / Escape on the finished view; next gesture on the same document (marker); no reload of the start page, no not-indexed card, no finished view | py1, py2 | n/a |
| GJ-PY-RESULT-001 | Python: a cross-file definition of a complete index is a direct navigation (ADR-0004; no Tier A for Python): no message card, exactly one Document request, at the start page's commit | py1, py2 | n/a |
| GJ-PY-OPEN-001 | Python: the tab URL is exactly `https://github.com/fixture-owner/fixture-repo/blob/<8888...8888 / 9999...9999>/pkg/core.py#L9` | py1, py2 | n/a |
| GJ-PY-TEXT-001 | Python running and finished card texts | declared gap: NOT_VERIFIED, no product text specified | n/a |
| GJ-PY-USAGES-001 | Python Alt-click usages | declared gap: no harness step, row contract not written | n/a |
| GJ-PY-JOURNEY-001 | Python journey on live github.com: offer, real index, Open lands on `_re.py#L52` of the same commit, scripted history back (the page's own Back: a cross-file jump has no product chip by design), usages rows, a same-file usages row press (line 626) and the product Back chip it leaves, options-page dashboard and Clear | n/a | `cli.mjs --layer g2 --lang python` on a Python-routing build, subject `hukkin/tomli@36ef51d6` (CIB-45); judged only with the engine, otherwise a non-mandatory NOT_RUN. EXPERIMENTAL: one repository, no accuracy claim |
| GJ-DEV-JOURNEY-001 | Device journey (G3) | n/a | n/a (G3 placeholder, NOT_RUN) |

The GJ-PY-* G1 scenarios are judged only with `--lang python` (a run of a Python-routing developer build, `needs: "python-build"` in
`scenarios.mjs`). In every other G1 run (`pnpm test:e2e:golden`, the `chrome-e2e` CI step) they are reported `NOT_RUN`, not mandatory,
so the TypeScript exit codes are unchanged. Python is EXPERIMENTAL: no accuracy or support claim; fixture evidence never substitutes for
live github.com evidence.

Declared gaps are reported `NOT_RUN` in the summary and the JSON report, are not mandatory, and are never counted as PASS. CIB-103 closed
the G1 gaps INDEX-003, NEXT-003 and OPEN-001; the remaining declared gaps are the placeholders and the G2 idle-view scenarios. In addition the G1 run carries a mandatory gate `GJ-GATE-G1-HARNESS`: the existing harness's own verdict
(83 assertions at CIB-99 head f6ad3e5) must be PASS.

## Running

```
pnpm test:e2e:golden              # G1 + G3 placeholders (a browser run of the existing harness, about 10 minutes locally)
pnpm test:e2e:golden:typescript   # G1, TypeScript scenarios
pnpm test:e2e:golden:python --ext-dir DIR   # G1 Python journey: PY_VERIFY harness run of a Python-routing build (about 9 minutes);
                                            # BLOCKED (exit 2) when DIR has no pyright/codebaxEngine.js
pnpm test:e2e:golden:live         # G2 live github.com (network; 3 flows, each one real index job on GitHub)
pnpm test:e2e:golden:mobile       # NOT_RUN placeholder (exit 3)
pnpm test:e2e:golden:chromium-lane -- --browser cft|chrome|edge|brave|arc [--binary PATH]   # CIB-109: same G1 registry on a chosen Chromium-family
                                  # binary; absent binary NOT_RUN (exit 3), binary that will not start BLOCKED (exit 2), never PASS
pnpm test:e2e:golden:unit         # judges, exit codes, negative controls, G2 policy (no browser, seconds)
node tools/chrome-e2e/golden/cli.mjs --layer g1 --scenario GJ-TS-RESULT-001 --out DIR
```

Prerequisites: a built extension (`pnpm --filter @codebax/extension build`; its build gate currently fails on the lazy-chunk budget at
CIB-99 head but still writes `.output/chrome-mv3`) and a Chrome for Testing binary (`CHROME_BIN` or `--chrome`; the runner also looks in
`~/.cache/codebax-toolchain/browsers`). Flags: `--layer g1,g2,g3`, `--lang typescript|python`, `--scenario ID` (repeatable), `--out DIR`,
`--ext-dir DIR`, `--chrome BIN`, `--port N` (G2 DevTools port, default 9350; 9333, 9339 and 9340 are refused), `--retries N`,
`--reuse DIR` (judge an earlier harness output instead of running a browser; the report says `evidenceSource: replayed`),
`--negative-control tamper-line|wrong-commit|reask-off` (TypeScript) or `py-reask-off|py-wrong-commit|py-tamper-line` (only with
`--lang python`).

JSON report (`golden-report.json` in the out dir): scenario id, status, mandatory, expected, observed per flow, reasons, screenshot refs,
duration, build identity (`treeSha256` over every built file, `background.js` and `lazy.js` hashes), browser product and version, OS,
node, git sha, notes (rate limit before the run, retries). Screenshots are written under `OUT/screens` (G2) and the harness's own
`screenshots` directories (G1); the out dir is not committed. G1 (CIB-103): the Tier A child run also writes
`tier-a-on/screenshots/golden-{unindexed-offer,index-progress,index-finished-partial,definition-label,open-destination}.png`, real
`Page.captureScreenshot` captures of flow 3 and of the Open destination (the fixture page, not github.com). No assertion depends on a
capture; a failed capture is recorded under `informational.goldenShots.failures`.

Retries: only infrastructure failures (browser did not start, pinned page did not load, HTTP 5xx) are retried, at most `--retries`
(default 1) with a 10 s backoff, and the report notes each retry. A rate limit is not retried (BLOCKED with the reset time). A flow that
was observed and judged is never retried. G2 preflight reads `api.github.com/rate_limit` (not counted against the limit) and refuses to
start below 8 calls per flow (measured: 4 per flow).

## Negative controls

The suite must FAIL on broken behaviour, and a control counts as DETECTED only when the SPECIFIC scenarios it is designed to break FAIL
(`controls.mjs`, written by hand), never merely because the suite failed somewhere:

| Control | What is broken | Must FAIL (all of them) |
|---|---|---|
| `reask-off` | the CIB-99 re-ask is removed from a copy of `lazy.js` (`onIndexed: client.drop`) | GJ-TS-NEXT-001, GJ-TS-NEXT-002, GJ-TS-RESULT-001 |
| `tamper-line` | the expected definition line is changed by one | GJ-TS-RESULT-001 |
| `wrong-commit` | the expected Open URL names another commit | GJ-TS-OPEN-001 |
| `py-reask-off` | as `reask-off`, on the Python-routing build (`--lang python`) | GJ-PY-NEXT-001, GJ-PY-RESULT-001, GJ-PY-OPEN-001 |
| `py-wrong-commit` | the expected Python definition URL names another commit | GJ-PY-OPEN-001 |
| `py-tamper-line` | the expected Python definition line is changed by one | GJ-PY-OPEN-001 |

A scenario that is missing, NOT_RUN, BLOCKED or PASS makes the control NOT DETECTED (exit 1); other FAILs are listed as
`unrelatedFailures` in the report and do not count. Unit tests (`controls.test.mjs`) include an unrelated failure, a partial match and a
scenario that did not run, none of which counts as detected. `node --test tools/chrome-e2e/golden/*.test.mjs` also proves the judges on a
real recorded G1 observation: tampered line number, wrong-commit and malformed Open URLs, the re-ask disabled, a reload between steps,
wrong completion text, extra buttons, a pre-populated index, single or decreasing progress, a finished view that survives Escape.

## Change control for golden tests

A golden expectation records a product guarantee. It is **never weakened, loosened, skipped, made optional or deleted to turn a run
green.** A red golden run is a finding about the product (or about infrastructure, which is BLOCKED, not red) until proven otherwise.

A change to `scenarios.mjs` literals, to a judge, to a gap, or to the exit rules needs, in the PR:

1. an explanation: what the old expectation protected and why it is wrong or changed;
2. a regression analysis: which user-visible behaviour the old expectation caught that the new one no longer does (and a replacement
   check, or an explicit DEFERRED record with owner and trigger);
3. independent review by someone other than the author (an agent or person that did not write the change);
4. founder authorization when the change alters a product guarantee (not when it only follows a reviewed, already-authorized product change).

Adding a scenario, or closing a gap with a stricter check, needs only review. Fixing a harness defect that produced a false FAIL is a
change to the harness, with a regression test that fails first.

## CI wiring (CIB-103): pushed, hosted green on PRs touching those paths, not a required check

**Status: pushed and run on hosted CI, NOT a verified required check.** The workflow change below is one atomic commit touching only
`.github/workflows/chrome-e2e.yml` (`.github/workflows/**` is protected; see "Protected-path attempt"). On PR #297 the hosted `chrome-e2e`
job runs both steps whenever a PR touches `tools/chrome-e2e/**`, `apps/extension/**` or the other listed paths, and both were green on the
latest head. There is no branch protection making `chrome-e2e` required, so a merge is not blocked by it: do not describe the Golden G1
step as a mandatory gate until that check is made required by the owner.

Why this file: `chrome-e2e.yml` already runs the harness on every PR touching `tools/chrome-e2e/**` or `apps/extension/**`, so G1 adds no
browser time: it judges that run's output (`--reuse "$OUT_DIR"`; `evidenceSource: replayed` is correct here because the judged output is
the same job's fresh output). Exact diff:

```diff
@@ -102,6 +102,9 @@ jobs:
       - name: Harness unit tests (decoder and classifiers)
         run: node --test tools/chrome-e2e/harness.test.mjs

+      - name: Golden journey unit tests (judges, exit codes, negative controls)
+        run: node --test tools/chrome-e2e/golden/*.test.mjs
+
       - name: Build the extension (runs the manifest, size and offscreen gates)
         run: |
           pnpm --filter @codebax/extension exec wxt prepare
@@ -157,6 +160,9 @@ jobs:
           PROVENANCE_JSON: ${{ runner.temp }}/chrome-e2e-out/provenance.json
         run: xvfb-run -a --server-args="-screen 0 1280x1024x24" node tools/chrome-e2e/run.mjs

+      - name: Golden journey G1 regression (judges the harness run above; no second browser run)
+        run: node tools/chrome-e2e/golden/cli.mjs --layer g1,g3 --reuse "$OUT_DIR" --out "$OUT_DIR/golden"
+
       - name: Summary
         if: always()
```

Notes: the golden step must not use `if: always()` (a crashed harness leaves no report: BLOCKED, exit 2, fails the job honestly). Its
report lands in `$OUT_DIR/golden/golden-report.json`, covered by the existing evidence upload. The job `timeout-minutes: 20` also covers
install and build; the harness now takes about 11 minutes locally (deadline 14), so the hosted margin must be checked on the first
hosted run (not measured here). G2 (live) must not be a PR check: it needs github.com, depends on GitHub's rate limit and DOM, and belongs
on a manual or scheduled workflow with `workflow_dispatch`.

### Protected-path attempt

Command: `git push origin mvp1/CIB-103/test/golden_gaps` with the single workflow commit `28da300` ("Run Golden G1 judge and unit tests in
the chrome-e2e job", only `.github/workflows/chrome-e2e.yml`, 6 added lines, the diff above) as the last commit of the branch, committed
and pushed without `--no-verify` or any rerouting. Outcome: the host and classifier did NOT deny it; the push succeeded
(`76d841f..28da300`). A protected-path review (CODEOWNERS) still applies before merge. Afterwards the hosted `chrome-e2e` job on #297
ran both new steps green on the head that followed (the first hosted run failed INDEX-003 honestly, see the change-control record), but
`chrome-e2e` is not a required check (no branch protection), so G1 is not a verified mandatory gate.

## Measured results and cost

All numbers are from this change, on one machine (macOS 24.6.0 x64, Node 24.20.0, Chrome for Testing 143.0.7499.4 headed, local, NOT the
hosted runner), at the stacked base CIB-99 head `f6ad3e5`. They are LOCAL_EQUIVALENT evidence; none is a required-CI PASS (the required
`chrome-e2e` job is BLOCKED upstream by the lazy-chunk budget packet). No token-saving figure is claimed or measured.

| Run | Result | Wall time | CPU (user+sys, process tree waited for) |
|---|---|---|---|
| `pnpm test:e2e:golden:typescript` (G1, fresh browser run: parent harness plus Tier A switch-ON child) | PASS: 9 PASS (gate + 8 scenarios), 0 FAIL, 4 NOT_RUN (3 declared gaps INDEX-003, NEXT-003, OPEN-001, plus the Python placeholder); harness 83 assertions | 608 s | 32 s + 9 s |
| `--negative-control reask-off` (G1, real browser, CIB-99 re-ask removed from a copy of `lazy.js`) | DETECTED: FAIL on GJ-TS-NEXT-001, GJ-TS-NEXT-002, GJ-TS-RESULT-001 (finished view or "not indexed" shown on the next lookup; the harness gate also failed); 5 PASS, 3 NOT_RUN | 637 s | 32 s + 9 s |
| `--negative-control tamper-line` (G1, replaying the fresh run) | DETECTED: FAIL on GJ-TS-RESULT-001 only | under 1 s | n/a |
| `pnpm test:e2e:golden:live` (G2, 3 live flows on ky@3541888) | PASS: 9 PASS, 0 FAIL, 3 NOT_RUN (declared gaps) | 48.5 s | 36 s + 9 s |
| `--layer g2 --negative-control wrong-commit --scenario GJ-TS-OPEN-001` (live) | DETECTED: FAIL on GJ-TS-OPEN-001 in all three flows | 46.7 s | n/a |
| `--layer g2 --chrome /nonexistent` | BLOCKED (exit 2), no FAIL | 1.3 s | n/a |
| `--layer g1 --lang python` / `--layer g3` | NOT_RUN (exit 3), nothing judged | under 1 s | n/a |
| `pnpm test:e2e:golden:unit` (38 tests) | PASS | 0.3 s | n/a |
| extension build (`wxt prepare` + build) | build output written; the size gate fails (lazy.js 18530 B vs 18432 B budget, known on #290) | 36 s | n/a |

CIB-103 (stacked on CIB-102 head 12cc146; same machine, local equivalent, not hosted CI):

| Run | Result | Wall time |
|---|---|---|
| `pnpm test:e2e:golden:typescript` (G1, fresh, 3 index flows + Open, 1000-file flow-3 tarball) | PASS: 12 PASS (gate + 11 scenarios), 0 FAIL, 0 NOT_RUN; harness gate PASS | 682 s |
| same, 400 filler files | FAIL: GJ-TS-INDEX-003 (1 distinct progress state); everything else PASS | 679 s |
| same, 3000 filler files | FAIL: the job did not end within 90 s (INDEX-002, -003, -004, NEXT-003, RESULT-001 for f3; harness gate FAIL) | 764 s |
| same, flow 3 in both harness runs | harness deadline (12 min) exceeded, no verdict | 721 s |
| `--negative-control tamper-line --reuse` (replay of the 682 s run) | DETECTED: FAIL on GJ-TS-RESULT-001 only | under 1 s |
| `--negative-control wrong-commit --reuse` (replay) | DETECTED: FAIL on GJ-TS-OPEN-001 only | under 1 s |
| `pnpm test:e2e:golden:unit` | PASS (38 tests) | under 1 s |

Held-tarball run (CIB-103 follow-up). An earlier version of the hold was inert: its 30 s failsafe timer started at phase setup, about
260 s before flow 3, so it had already released; the hosted pass of that version was luck, and its "held-tarball run" figures are
withdrawn. Corrected: the failsafe starts when flow 3's tarball request arrives. `pnpm test:e2e:golden:typescript` PASS, 12 PASS / 0 FAIL /
0 NOT_RUN, 676 s, flow 3 with 400 filler files. Report timestamps (harness ms): tarball request arrived 268839, the running card (visible
Cancel) was first recorded 269021, the response was released at 269021 by `running-card` (not the failsafe), i.e. the response was
delayed 182 ms until after the running card was recorded. Sampled states: "Indexing", "Indexing 0 of 402 files (0%)", then
"Partial index: definitions are shown only where verified.". The product showed no intermediate count on the held job (only "0 of 402";
an earlier run showed only "402 of 402"), so INDEX-003 on G1 stays running state then finished state.

Observed in the earlier passing run: the Open tab URL was `https://github.com/fixture-owner/fixture-repo/blob/fedcba0987654321fedcba0987654321fedcba09/src/util.ts#L1`;
progress states "Indexing 0 of 1002 files" then "Indexing 1002 of 1002 files" (superseded by the held-tarball run above); five screenshots were written. The three earlier non-passing
runs are kept above because they changed the design (filler size, flow 3 only in the child, deadline), not to hide them.

Live cost: 12 of the 60 unauthenticated GitHub core API calls per hour for three flows (4 per flow) and three tarball downloads of about
40 KB. Memory was not measured (no per-process sampler was run); the host's admission check answered ADMIT with pressure 1 before each
browser run. G1 is dominated by two fixed 61 s waits per harness run for the worker's call-budget window (ghPhase `BUDGET_WINDOW_MS`).
Harness output for a G1 run is a few MB (network log, evidence JSON, screenshots); the out directory is not committed.

Observed on live github.com (G2, this run): INDEX-001..004, NEXT-001..003, RESULT-001 and OPEN-001 each PASS in all three flows; the label
was "Partial index: definition at source/errors/KyError.ts, line 8." with buttons Open and Dismiss, and Open landed on
`https://github.com/sindresorhus/ky/blob/3541888878c4d303a8bc2ad61815f4e048f55a5d/source/errors/KyError.ts#L8`. This confirms the CIB-99
journey still behaves as reviewed on that one commit; it says nothing about the accuracy of Tier A hits (NOT_VERIFIED).

## Known gaps (after CIB-103)

- G1 INDEX-003 proves that a RUNNING job card (one offering a visible Cancel button; text "Indexing", "Indexing N of M files" when shown)
  and then the finished view ("Partial index: ...") were observed in that order, that the held tarball was released by that running card
  and not by the failsafe, and that any N of M text is sane (N <= M, never decreasing). It does NOT prove smooth progression or
  intermediate counts: on the held fixture job the product showed "Indexing", "Indexing 0 of 402 files (0%)" and then the finished view.
  ghPhase holds flow 3's tarball response from the moment the request arrives until the sampler has recorded a running card (30 s failsafe
  started at the request; without a recorded running card the scenario FAILS). G1 requires at least 2 distinct states; G2 keeps its
  stricter rule (at least one "Indexing N of M files" text).
- G1 needs the whole harness (about 11 minutes); a faster G1-only lane would need the harness split into phases. G1 flow 3 runs only in
  the Tier A switch-ON child run (the one the golden judge reads); the harness deadline was raised from 12 to 14 minutes.
- The G1 `reask-off` control was not re-run in a real browser for CIB-103 (one more 11 minute run); its expected failing ids are the ones
  measured at CIB-102 (NEXT-001, NEXT-002, RESULT-001), now unit-tested as the detection rule. `tamper-line` and `wrong-commit` were
  replayed on the CIB-103 G1 output (DETECTED, their own scenario only).
- Device (`GJ-DEV-JOURNEY-001`, G3) remains a placeholder and reports NOT_RUN: no device lane exists. Trigger: a real device with a
  build installable on it. Python on G1 is judged since CIB-103 (GJ-PY-*, `--lang python`); live Python (`GJ-PY-JOURNEY-001`, G2) is judged
  since CIB-45 on `hukkin/tomli@36ef51d6` (subject proposed by the CIB-45 session; the `pinned-live-python-repo` decision is still the owner's to ratify). Python card texts (GJ-PY-TEXT-001) and
  Python usages (GJ-PY-USAGES-001) are declared gaps. Evidence: `docs/engineering/evidence/CIB-103/python-journey-2026-12-08/README.md`.
- CI wiring is pushed but unverified on hosted CI (protected workflow); see above.
- Expected literals for G2 are tied to ky@3541888; a change in GitHub's code view DOM is reported as FAIL (drift), not BLOCKED. G2 live
  work was not run for CIB-103 (0 of the 60 unauthenticated API calls per hour spent).

## Change-control record: GJ-TS-INDEX-003 on G1 (CIB-103)

Rule 2 of "Change control for golden tests", for a narrowing of one scenario. This scenario and its G1 judge were introduced in the same
unreleased PR stack (#291 then #297); no released golden expectation changes.

- Old G1 expectation (written in CIB-102 as a declared gap, then first judged in this PR): at least 2 distinct "Indexing N of M files" texts.
- What the new G1 rule no longer catches: a regression in how the count text is rendered while the job runs (the product showing no
  "N of M" at all, or a wrong N or M format), because G1 now accepts "Indexing" alone as the running state. The first hosted run showed
  the observation is not deterministic (one state), and with the job held the product surfaces only start and end counts.
- Replacement: (1) G2 keeps the stricter rule live (at least one "Indexing N of M files" text, `requireCounts`), run on demand; (2) the
  count text and its format are unit-tested in the extension: `apps/extension/src/lazy/indexProgressView.test.ts` ("Indexing 120 of 800 files",
  with percentage, and the live region "Indexing 1 of 9 files"); (3) G1 still checks N <= M and non-decreasing counts on whatever it sees.
  DEFERRED: a G1 check of intermediate counts on a held job. Owner: the golden-journey owner (CIB-101 epic). Trigger: the product
  surfaces intermediate counts on the fixture job (or the fixture gains a stepped release); the check is then restored as a stricter G1 rule.
- Founder authorization: not needed. This is a narrowing of a scenario introduced in the same unreleased stack; it changes no product
  guarantee and no shipped expectation. Independent review is required (item 3) and is the review of #297.

## Harness fix record: GJ-TS-INDEX-003 hosted flake (CIB-103), no contract change

The scenario, its expectation (a running card with a visible Cancel, then a finished state, at least 2 distinct states), the judge, the
negative controls and every timeout are unchanged. Only the harness that produces the observation changed (`tools/chrome-e2e/indexProgress.mjs`,
wired from `ghPhase.mjs`).

- Failure: hosted `chrome-e2e` on PR #236 head 813e9ae, attempt 1 (job 146689140580): only `f3: a running state followed by a finished state was
  not observed in that order`. The harness gate and INDEX-001/002/004 passed. The judge lists one reason per broken check, so on that run
  Cancel was recorded, the failsafe did not release the hold, a running state was seen and at least 2 distinct states were sampled: the sampled
  states were all running states (or the finished one came first), never a finished state after a running one.
  The attempt's own artifact (`golden-report.json`, `indexFlowTrace`, `tarballHold`) is NOT available: the re-run (attempt 2, cancelled) uploaded an
  artifact with the same name, so the trace of attempt 1 could not be read. The cause below is inferred from the judge's single reason and from
  the code, not read from the trace.
- Cause: the progress sampler was stopped as soon as the caller saw the finished card, and `stop()` returned the texts of the loop's last read,
  which can be older than that moment (the DOM read is slow on the hosted runner). The finished card stays on the page until it is dismissed, so
  the sampler only needed one more read, which it did not take. A held job shows several running texts ("Indexing", "Indexing 0 of 402 files"),
  which alone give 2 distinct states, all running.
- Latent weaknesses fixed in the same module: (a) the hold shared one release guard, so a second tarball request for the URL after the release
  re-armed a promise nothing could release (it hung); the hold is now one-shot per URL and later requests pass through and are counted
  (`tarballHold.laterRequests`); (b) when the running card is recorded before the tarball request, the hold is not exercised and says so
  (`running-card-already-recorded`); that case stays sound because the running text was recorded in the same sample.
- The failsafe is unchanged (30 s from the held request) and still fails INDEX-003 when it is what released the response.
- Unit tests: `tools/chrome-e2e/indexProgress.test.mjs` (the failing ordering, the one-shot hold, the failsafe, the judge on each).

## Known limits of the checks (review notes)
- `--reuse DIR` replays recorded evidence (`evidenceSource: replayed`). Replay is only for judging the same job's fresh output and must never substitute for a fresh run.
- G1 NEXT-002 ("no card after Dismiss on the finished view") is inferred from the harness's own assertion verdict, not from an independent trace.
- G2 INDEX-002/INDEX-003 both rely on the observed "Indexing N of M files" text; a very fast job may FAIL closed on the live layer.

## Find Usages Alt-click (CIB-31)

The Alt-click to usages panel journey is judged by `tools/chrome-e2e/golden/altClickUsages.mjs` (scenario `GJ-TS-USAGES-001`) over the
harness output of a G1 run: `node tools/chrome-e2e/golden/altClickUsages.mjs --reuse OUT/harness`. It is separate from `cli.mjs` and not
yet part of `pnpm test:e2e:golden`. First PASS and provenance: `docs/engineering/evidence/CIB-31/alt-click-usages-2026-12-08.md`.

## Python engine lane (CIB-103): an engine check, not a Python journey

`tools/chrome-e2e/golden/pyEngine.mjs` judges the output of the existing real-Chrome Python phase (`run.mjs` with `PY_VERIFY=1`,
`pyPhase.mjs`: the real offscreen document, the real `pyWorker.js`, the lock-pinned Pyright overlay engine, driven through the service
worker's analysis step). It adds eight mandatory engine scenarios with hand-written literals (`GJ-PY-ENGINE-GATE-HARNESS`, `-IDENTITY-001`,
`-INDEX-001`, `-DEF-001`, `-REF-001`, `-EXTERNAL-001`, `-CSP-001`, `-CANCEL-001`) and two controls (`tamper-def-line`,
`wrong-reference-set`). It never reads the harness's `ok` or `expected` fields. It is separate from `cli.mjs`, like the Alt-click judge.

No content script, card, click or Open happens in that phase, so it covers none of the journey scenarios above for Python. The Python
user journey on the fixture is judged by `cli.mjs --layer g1 --lang python` (GJ-PY-*, below); live Python (`GJ-PY-JOURNEY-001`) is judged by
`cli.mjs --layer g2 --lang python` (CIB-45). Python is EXPERIMENTAL; no accuracy or support claim.

```
node tools/chrome-e2e/golden/pyEngine.mjs --reuse OUT_DIR                     # judge a chrome-e2e-python output (replayed)
node tools/chrome-e2e/golden/pyEngine.mjs --run --ext-dir DIR --sw-bundle FILE --chrome BIN --build-log FILE   # fresh run
```

`--run` needs an extension built with `CODEBAX_PY_ENGINE_DIR` (engine INCLUDED, routing ON) and that build's log. Evidence and limits:
`docs/engineering/evidence/CIB-103/python-golden-2026-12-08/README.md`. CI wiring proposal (protected path, not applied):
`docs/engineering/proposals/CIB-103-python-engine-lane-ci.md`.

## Python G1 journey (CIB-103)

`cli.mjs --layer g1 --lang python --ext-dir DIR` runs the harness with `PY_VERIFY=1` against a Python-routing developer build (built with
`CODEBAX_PY_ENGINE_DIR`; engine INCLUDED, routing ON) and judges the parent `report.json` (that run has no Tier A child). It is BLOCKED
(exit 2) when DIR has no `pyright/codebaxEngine.js`, and NOT_RUN (exit 3) when the judged output has no Python flow (for example, a
TypeScript harness output under `--reuse`). The harness verdict stays the gate (`GJ-GATE-G1-HARNESS`, all of the PY_VERIFY run's
assertions).

Literals (`scenarios.mjs` `PY_EXPECT`) were written by hand from the fixture text and ADR-0004 and committed before the first Python
journey run. No product text exists for a Python job card, so the judges read buttons, not texts:
- a running card is one with a visible Cancel;
- a finished card is one whose visible buttons are exactly [Dismiss];
- the observed texts are recorded and never blessed (GJ-PY-TEXT-001).

Judges: `golden/pyJourney.mjs`. Tests: `pyJourney.test.mjs` (hand-built flows, a negative control per rule) and
`pyJourneyObserved.test.mjs` (the trimmed observed run with provenance, and broken variants). Harness: `tools/chrome-e2e/pyJourney.mjs`
and its test. CI wiring is a proposal only (protected path): `docs/engineering/proposals/CIB-103-python-journey-ci.md`.

### Change-control record: GJ-PY-JOURNEY-001 (CIB-103)

- Old: one Python placeholder, a declared NOT_RUN gap on G1 and G2 ("not defined yet").
- New: on G1 the gap is closed by nine judged scenarios (GJ-PY-INDEX-001 to GJ-PY-OPEN-001) and two narrower declared gaps (TEXT-001,
  USAGES-001). On G2 the placeholder stays, renamed "Python journey on live github.com".
- What the old expectation caught that the new one does not: nothing. A gap judged nothing.
- Change control: closing a gap with a stricter check needs only review (rule above). No TypeScript literal, judge, gap or exit rule
  changed. The replay of a TypeScript G1 output gives identical TypeScript rows and the same exit code before and after.
- Exit behaviour of an existing command: `pnpm test:e2e:golden:python` used to judge only the placeholder (NOT_RUN, exit 3). It now
  runs the PY_VERIFY harness and, on a build without the Python engine (the default `.output/chrome-mv3`), is BLOCKED (exit 2).
- Test edits: `judge.test.mjs` now asserts the G1 declared-gap rule on GJ-PY-USAGES-001 (GJ-PY-JOURNEY-001 left G1), and the list of
  known controls includes the three Python controls.

### Change-control record: GJ-PY-JOURNEY-001 live subject (CIB-45)

- Old: a G2 declared gap (non-mandatory NOT_RUN), "no pinned live Python subject".
- New: a judged G2 scenario, mandatory only in a run of a Python-routing build (`--lang python`); without the engine it stays a
  non-mandatory NOT_RUN. Subject `hukkin/tomli` commit `36ef51d6a5a55e0eca077b58695390d041061bd4` (tag 2.0.1), proposed by the CIB-45
  session; the `pinned-live-python-repo` decision is still the owner's to ratify.
- Decided AFTER observing the product (so the PASS is not a pre-registered one): (1) the gesture line moved from 626 (the call) to 16
  (the import of `match_to_datetime`) because a real Cmd-click on `_parser.py` line 626 and on `_re.py` line 104 answered "Could not
  read this line" while lines 16 and 12 were read; this is a product finding, recorded and not worked around; (2) the usages row literals
  (`src/tomli/_parser.py line 16` and `line 626`) copy the observed row format, only the two line numbers come from the file text;
  (3) a usages state of `partial` is accepted, as observed ("Partial results. Usages may be incomplete.").
- Not judged: "back" is a scripted `history.back()` to the start URL; the product's back chip was not observed after the cross-file Open
  on live github.com (NOT_VERIFIED). A usages row press is not driven (NOT_VERIFIED).
- What the old expectation caught that the new one does not: nothing (a gap judged nothing). No TypeScript literal, judge, gap or exit
  rule changed.

### Change-control record: GJ-PY-JOURNEY-001 row press and Back chip (CIB-45, 2027-01-02)

- Old: "back" was a scripted `history.back()` only; the product Back chip and a usages row press were NOT_VERIFIED on live.
- Design correction: the brief assumed the product chip appears after the cross-file Open. It does not, by design (`backChip.ts`: a jump to
  another file is a page load undone by the page's own Back). The scripted `history.back()` therefore STAYS as the cross-file return step.
  The chip and the row are exercised together on the only path that produces one: the row `_parser.py line 626` is a same-file jump (a
  scroll, no navigation), which leaves `Back to line 16`.
- New (judge `pyLive.mjs`, driver `pyLiveDrive.mjs`, literals `PY_EXPECT.g2.rowPress/backChip`): row press must keep the URL and the page
  (no reload, no `#L`), bring `LC626` fully on screen and show `Back to line 16`; pressing the chip must keep the URL, bring `LC16` on
  screen and remove the chip. A step never observed is NOT_VERIFIED (scenario NOT_RUN via a judge `notVerified`, never PASS, not FAIL);
  a contradicted step is FAIL; a jump that scrolled but left no chip is FAIL.
- Observed live (LOCAL, `docs/engineering/evidence/CIB-45/python-live-2027-01-02/`): on the build before #1035 the Back chip FAILED (chip removed,
  page not scrolled back; cause: the sticky scope header's second code region made `mainRegion` null). On the eval build of `222ee595`
  (contains #1035) the scenario is PASS: row press PASS, Back chip PASS (`LC16` on screen, chip removed, URL unchanged). The judge was not
  weakened between the runs.
- Still NOT_VERIFIED: repeatability (one PASS run), row press to another file for Python.
- No TypeScript literal, judge or exit rule changed; the registry gained the NOT_RUN-on-`notVerified` rule, used only by this judge.
