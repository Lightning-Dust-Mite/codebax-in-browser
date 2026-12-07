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
| G1 | Deterministic fixture repository and fake GitHub page/API/tarball, real Chrome for Testing, built extension. Reuses the existing hosted harness (`run.mjs`, `ghPhase.mjs`, CIB-28 to CIB-99) and re-judges its observed trace. | local, and (proposed) the existing `chrome-e2e` CI job | implemented |
| G2 | Live github.com, pinned `sindresorhus/ky@3541888878c4d303a8bc2ad61815f4e048f55a5d`, real Chrome for Testing, throw-away profile, Tier A switch ON copy of the build. Rate-limit aware, bounded, read-only. | local, on demand (needs network); never a required PR check | implemented |
| G3 | A real mobile or tablet device. | none yet | NOT_RUN placeholder (`GJ-DEV-JOURNEY-001`) |

G1 flows (ghPhase `index-flow-1/2`): `f1` = Dismiss by button on the idle view, finished view left, next lookup; `f2` = Escape on the
idle view, Dismiss on the finished view, next lookup. G2 flows (what the founder ran for CIB-99): `direct`, `dismiss`, `escape` on the
finished view.

## Scenario table (slice 1)

G1 expected label (fixture): `Partial index: definition at src/util.ts, line 1.`
G2 expected label (ky@3541888): `Partial index: definition at source/errors/KyError.ts, line 8.`
G2 expected Open URL: `https://github.com/sindresorhus/ky/blob/3541888878c4d303a8bc2ad61815f4e048f55a5d/source/errors/KyError.ts#L8`

| ID | Outcome | G1 | G2 |
|---|---|---|---|
| GJ-TS-INDEX-001 | Unindexed offer: text "This version is not indexed yet.", visible buttons exactly Dismiss and Index this version | f1, f2 | direct, dismiss, escape |
| GJ-TS-INDEX-002 | Real indexing: idle view offers Start indexing and Dismiss (no Cancel); a job runs through the worker pipeline (G1: the fixture tarball was downloaded by the worker; G2: live progress) and a finished card appears. A pre-populated index does not satisfy it. | f1, f2 | all |
| GJ-TS-INDEX-003 | Progress: "Indexing N of M files", N non-decreasing, N <= M | gap: not sampled in the fixture | all |
| GJ-TS-INDEX-004 | Completion: exactly one card, "Partial index: definitions are shown only where verified.", no skipped-files claim, visible buttons exactly Dismiss | f1, f2 | all |
| GJ-TS-IDLE-001 | Dismiss on the idle view removes it | f1 | gap: not in the live journey |
| GJ-TS-IDLE-002 | Escape on the idle view removes it | f2 | gap: not in the live journey |
| GJ-TS-NEXT-001 | Direct: the very next lookup answers on the same document (marker intact, zero Document requests), one card, no finished text, no not-indexed text | f1 | direct |
| GJ-TS-NEXT-002 | Dismiss: finished view removed, then as NEXT-001 | f2 | dismiss |
| GJ-TS-NEXT-003 | Escape: finished view removed, then as NEXT-001 | gap: the harness does not press Escape on a finished view | escape |
| GJ-TS-RESULT-001 | Definition result: the literal label above, visible buttons exactly Open and Dismiss | f1, f2 | all |
| GJ-TS-OPEN-001 | Open lands on the exact same-commit URL above | gap: the harness does not press Open | all |
| GJ-PY-JOURNEY-001 | Python journey | placeholder, NOT_RUN | placeholder |
| GJ-DEV-JOURNEY-001 | Device journey (G3) | n/a | n/a (G3 placeholder, NOT_RUN) |

Declared gaps are reported `NOT_RUN` in the summary and the JSON report, are not mandatory, and are never counted as PASS. Closing a gap
is follow-up work (CIB-103). In addition the G1 run carries a mandatory gate `GJ-GATE-G1-HARNESS`: the existing harness's own verdict
(83 assertions at CIB-99 head f6ad3e5) must be PASS.

## Running

```
pnpm test:e2e:golden              # G1 + G3 placeholders (a browser run of the existing harness, about 10 minutes locally)
pnpm test:e2e:golden:typescript   # G1, TypeScript scenarios
pnpm test:e2e:golden:python       # NOT_RUN placeholder (exit 3: nothing was judged)
pnpm test:e2e:golden:live         # G2 live github.com (network; 3 flows, each one real index job on GitHub)
pnpm test:e2e:golden:mobile       # NOT_RUN placeholder (exit 3)
pnpm test:e2e:golden:unit         # judges, exit codes, negative controls, G2 policy (no browser, seconds)
node tools/chrome-e2e/golden/cli.mjs --layer g1 --scenario GJ-TS-RESULT-001 --out DIR
```

Prerequisites: a built extension (`pnpm --filter @codebax/extension build`; its build gate currently fails on the lazy-chunk budget at
CIB-99 head but still writes `.output/chrome-mv3`) and a Chrome for Testing binary (`CHROME_BIN` or `--chrome`; the runner also looks in
`~/.cache/codebax-toolchain/browsers`). Flags: `--layer g1,g2,g3`, `--lang typescript|python`, `--scenario ID` (repeatable), `--out DIR`,
`--ext-dir DIR`, `--chrome BIN`, `--port N` (G2 DevTools port, default 9350; 9333, 9339 and 9340 are refused), `--retries N`,
`--reuse DIR` (judge an earlier harness output instead of running a browser; the report says `evidenceSource: replayed`),
`--negative-control tamper-line|wrong-commit|reask-off`.

JSON report (`golden-report.json` in the out dir): scenario id, status, mandatory, expected, observed per flow, reasons, screenshot refs,
duration, build identity (`treeSha256` over every built file, `background.js` and `lazy.js` hashes), browser product and version, OS,
node, git sha, notes (rate limit before the run, retries). Screenshots are written under `OUT/screens` (G2) and the harness's own
`screenshots` directories (G1); the out dir is not committed. G1 limit: the harness takes no screenshot inside the index flow, so G1
screenshots show the fixture page states the harness already captured, not the index cards (gap, CIB-103).

Retries: only infrastructure failures (browser did not start, pinned page did not load, HTTP 5xx) are retried, at most `--retries`
(default 1) with a 10 s backoff, and the report notes each retry. A rate limit is not retried (BLOCKED with the reset time). A flow that
was observed and judged is never retried. G2 preflight reads `api.github.com/rate_limit` (not counted against the limit) and refuses to
start below 8 calls per flow (measured: 4 per flow).

## Negative controls

The suite must FAIL on broken behaviour. `node --test tools/chrome-e2e/golden/*.test.mjs` proves the judges do on a faithful live
observation and on a real recorded G1 observation: tampered line number, wrong-commit and malformed Open URLs, the re-ask disabled
(held not-indexed answer on the next lookup), a reload between steps, wrong completion text, extra buttons, a pre-populated index.
Runtime controls drive the real browser: `--negative-control reask-off` patches exactly one literal of a copy of `lazy.js` (removes the
`onIndexed: client.drop` wiring of CIB-99, the exact fix) and the suite must FAIL; `tamper-line` and `wrong-commit` change the expected
literal. Measured results are in the section below.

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

## Proposed CI wiring (not applied: workflow files are protected)

`.github/workflows/chrome-e2e.yml` already runs the harness on every PR touching `tools/chrome-e2e/**` or `apps/extension/**`, so G1
adds no browser time: judge that run's output. Exact proposed diff, to be applied by the owner after review:

```diff
       - name: Real Chrome verification (headed, under Xvfb)
         env:
           EXT_DIR: apps/extension/.output/chrome-mv3
           SW_BUNDLE: ${{ runner.temp }}/sw-harness/sw-harness.js
           PROVENANCE_JSON: ${{ runner.temp }}/chrome-e2e-out/provenance.json
         run: xvfb-run -a --server-args="-screen 0 1280x1024x24" node tools/chrome-e2e/run.mjs
+
+      - name: Golden journey regression (judges the harness run above; no second browser run)
+        run: node tools/chrome-e2e/golden/cli.mjs --layer g1,g3 --reuse "$OUT_DIR" --out "$OUT_DIR/golden"
```

Notes: it must not use `if: always()` (a crashed harness leaves no report and the step reports BLOCKED, exit 2, which fails the job
honestly). The report lands in `$OUT_DIR/golden/golden-report.json` and is covered by the existing evidence upload. G2 (live) must not
be a PR check: it needs github.com, depends on GitHub's rate limit and DOM, and belongs on a manual or scheduled workflow with
`workflow_dispatch`. `package.json`'s `test:e2e:golden:unit` is also safe to add to the unit-test step.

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
| `pnpm test:e2e:golden:unit` (27 tests) | PASS | 0.3 s | n/a |
| extension build (`wxt prepare` + build) | build output written; the size gate fails (lazy.js 18530 B vs 18432 B budget, known on #290) | 36 s | n/a |

Live cost: 12 of the 60 unauthenticated GitHub core API calls per hour for three flows (4 per flow) and three tarball downloads of about
40 KB. Memory was not measured (no per-process sampler was run); the host's admission check answered ADMIT with pressure 1 before each
browser run. G1 is dominated by two fixed 61 s waits per harness run for the worker's call-budget window (ghPhase `BUDGET_WINDOW_MS`).
Harness output for a G1 run is a few MB (network log, evidence JSON, screenshots); the out directory is not committed.

Observed on live github.com (G2, this run): INDEX-001..004, NEXT-001..003, RESULT-001 and OPEN-001 each PASS in all three flows; the label
was "Partial index: definition at source/errors/KyError.ts, line 8." with buttons Open and Dismiss, and Open landed on
`https://github.com/sindresorhus/ky/blob/3541888878c4d303a8bc2ad61815f4e048f55a5d/source/errors/KyError.ts#L8`. This confirms the CIB-99
journey still behaves as reviewed on that one commit; it says nothing about the accuracy of Tier A hits (NOT_VERIFIED).

## Known gaps (slice 1)

- G1: no Escape on the finished view, no Open press, no progress sampling, no screenshot inside the index flow (all need `ghPhase.mjs`
  edits; a concurrent change edits `tools/chrome-e2e`), tracked in CIB-103.
- G1 needs the whole harness (10 minutes); a faster G1-only lane would need the harness split into phases.
- Python (`GJ-PY-JOURNEY-001`) and device (`GJ-DEV-JOURNEY-001`) are placeholders and report NOT_RUN.
- CI wiring is a proposed diff only (protected workflow).
- Expected literals for G2 are tied to ky@3541888; a change in GitHub's code view DOM is reported as FAIL (drift), not BLOCKED.


## Known limits of the checks (review notes)
- `--reuse DIR` replays recorded evidence (`evidenceSource: replayed`). Replay is only for judging the same job's fresh output and must never substitute for a fresh run.
- G1 NEXT-002 ("no card after Dismiss on the finished view") is inferred from the harness's own assertion verdict, not from an independent trace.
- G2 INDEX-002/INDEX-003 both rely on the observed "Indexing N of M files" text; a very fast job may FAIL closed on the live layer.
