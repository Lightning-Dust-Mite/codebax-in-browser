# Python golden lane: gap audit and first engine-lane runs (CIB-103, 2026-12-08)

Python is **EXPERIMENTAL** (developer preview behind the build-time engine flag; accuracy NOT_VERIFIED). Nothing here is a support,
accuracy or IDE-grade claim. All runs below are fixture runs. Fixture evidence never substitutes for the mandatory LIVE github.com
evidence, and that evidence for Python is NOT_RUN.

Base: `mvp-1.0` at `9934acf1` (Python indexer CIB-29 and golden lanes CIB-101/103 are 1.0 scope per `docs/engineering/VERSION-DAG.md`).
Code: `tools/chrome-e2e/golden/pyEngine.mjs`, tests `pyEngine.test.mjs`, fixture `fixtures/py-engine-observed.json`.

## 1. Audit: Golden Journey contract vs Python

The contract is `docs/engineering/GOLDEN-JOURNEYS.md` (ADR-0017). "Python check" names the check that exists after this change.

| Contract step | Python-lane check | Evidence | Status for Python | What blocks it |
|---|---|---|---|---|
| GJ-TS-INDEX-001 unindexed offer | none | none | NOT_RUN | ghPhase has no Python flow: no fake `.py` blob page, no Python fixture tarball or API answers for the journey (B1) |
| GJ-TS-INDEX-002 real index job | none (journey); engine side: GJ-PY-ENGINE-INDEX-001 | this record, section 3 | journey NOT_RUN; engine PASS (fixture) | B1 |
| GJ-TS-INDEX-003 progress | none | none | NOT_RUN | B1 |
| GJ-TS-INDEX-004 completion text | none | none | NOT_RUN | B1. The completion card text for a Python job was never observed (NOT_VERIFIED); no Python expected text is defined yet |
| GJ-TS-IDLE-001/002 idle Dismiss/Escape | none | none | NOT_RUN | B1 |
| GJ-TS-NEXT-001..003 next lookup without reload | none | none | NOT_RUN | B1 |
| GJ-TS-RESULT-001 definition result | none (journey); engine side: GJ-PY-ENGINE-DEF-001 | section 3 | journey NOT_RUN; engine targets PASS (fixture) | B1. Tier A eligibility is decided in the TypeScript indexer (`apps/extension/src/indexer/ts/tierA.ts`; `indexer/ts/analyzerHost.ts:66` says the Tier A flag is "Absent for Python"), so the Partial-label card does not apply as written; the Python result card text was never observed (NOT_VERIFIED) |
| GJ-TS-OPEN-001 Open same-commit URL | none | none | NOT_RUN | B1 |
| GJ-TS-USAGES-001 (Alt-click usages) | none (journey); engine side: GJ-PY-ENGINE-REF-001 | section 3 | journey NOT_RUN; reference set PASS (fixture) | B1 |
| G2 live github.com | none | none | NOT_RUN | B2: no pinned live Python subject and expected literals; live quota (60 unauthenticated core calls/h) to be budgeted; depends on B1 for the flows |
| G3 device | none | none | NOT_RUN | B3: no device lane (`GJ-DEV-JOURNEY-001`) |
| Engine identity in the build | GJ-PY-ENGINE-IDENTITY-001 | section 3 | PASS (fixture, hosted replay + local fresh) | none |
| Worker CSP / no network | GJ-PY-ENGINE-CSP-001 | section 3 | PASS (fixture) | Finite probes only: not a containment claim |
| Cancel and respawn | GJ-PY-ENGINE-CANCEL-001 | section 3 | PASS (fixture) | Memory release to the OS NOT_VERIFIED |
| CI wiring | proposal only | `docs/engineering/proposals/CIB-103-python-engine-lane-ci.md` | NOT_RUN in CI | B4: `.github/workflows/**` is protected (owner) |

Blockers checked and NOT blocking this slice:
- Engine lock/WASM size: the hosted `pyright-overlay-build` artifact of run 47996708681 has the lock's sha256 for `codebaxEngine.js`
  (3278197 B) and `typeshed-stdlib.js` (3016626 B). The local engine build passed every build gate (`check-built`, exit 0).
- Pyright build artefact availability: available as a 7-day PR-run artifact (expires 2026-12-15). After that a local fresh run needs a new
  CI run or a local overlay build.
- CSP/token decisions: none needed. The lane uses the existing PY_VERIFY harness, adds no permission, host or CSP change, and uses no token.

## 2. Method

`pyEngine.mjs` judges the three outputs of `run.mjs` with `PY_VERIFY=1`: `report.json`, `python-evidence.json` and `engine-build.log`.
Its literal expectations are hand-written from the fixture text and ADR-0004: 12 definition sites, 8 Widget references, `os` as
external, the cancel budgets, and the lock pins read from `py-engine.lock.json`. It never reads the harness's `ok` or `expected` fields.

Statuses and exit codes are those of `cli.mjs`:
- no report: BLOCKED (exit 2);
- Python phase absent: NOT_RUN (exit 3);
- a missing observation: NOT_RUN.

## 3. Runs

| # | Run | Evidence class | Result |
|---|---|---|---|
| 1 | `node --test tools/chrome-e2e/golden/*.test.mjs` (61 tests, 15 new) on head `d4351812` | unit, no network | PASS, exit 0 |
| 2 | `pyEngine.mjs --reuse` on the hosted `chrome-e2e-python` artifact of run 47996708681 (head `d01ca320`, PR job, CfT 158.0.8127.107 linux) | replayed hosted PR-head output, NOT a required check | PASS 8/8, journey gap NOT_RUN, exit 0 |
| 3 | Local engine build: `wxt prepare`, then `wxt build`, copyPyEngine, thirdPartyNotices, check-built with `CODEBAX_PY_ENGINE_DIR` pointing to the run-2 overlay | LOCAL_EQUIVALENT | exit 0; `py engine: INCLUDED (...)`, `py flag: routing ON`, `py-flag.json {"enabled":true}`; build tree sha256 `63636a7f...2a0` |
| 4 | `pyEngine.mjs --run` on build 3, headed Chrome for Testing 143.0.7499.4 (macOS 24.6.0 x64, local), throw-away profile, `--remote-debugging-port=0`, fixture server on port 0 | LOCAL_EQUIVALENT fresh run | PASS 8/8; harness VERDICT PASS (109 assertions, 0 failed); exit 0; 307 s wall, 22 s user + 5 s sys |
| 5 | `--negative-control tamper-def-line` and `wrong-reference-set`, replaying run 4 | replay of run 4 | both DETECTED (only DEF-001, respectively REF-001, FAIL) |
| 6 | `--reuse /nonexistent` / `cli.mjs --layer g1 --lang python` | no output / placeholder | BLOCKED exit 2 / NOT_RUN exit 3 (unchanged) |

Admission: `memory-admission.py check --weight heavy` returned ADMIT (pressure 1) before the build and again before run 4.

Run-2 provenance: the Python-relevant paths are identical between `d01ca320` and the base `9934acf1` (`git diff --stat` empty for
`tools/chrome-e2e/py*`, `run.mjs`, `swHarness.ts`, `lib.mjs`, `egress.mjs`, `apps/extension/src/indexer/py`, `src/analyzer`,
`py-engine.lock.json`, `scripts`, `wxt.config.ts`, `entrypoints`). No Python CI has run on `9934acf1` itself.

Run-4 file hashes (out dir not committed):
- `report.json`: `f90b2813...0f74`
- `python-evidence.json`: `dd1b1109...3ecc`
- `engine-build.log`: `2b5182f2...e537`

The judge report is committed beside this file as `golden-py-engine-report.json`, with local paths redacted.

Run-4 observations (one run, one machine, report only, no threshold):
- analysis wall times 697, 286 and 290 ms;
- cancel ack 2.2 ms (paused) and 1.7 ms (busy), against the 250 ms budget;
- worker gone 256 ms and 1696 ms after the two cancels;
- worker heap growth across the 3 analyses: 711972 B;
- `crossOriginIsolated` false.

## 4. What each result proves, and what it does not

- **Proves** (fixture, one Chrome per run): the lock-pinned engine is in the build and routing is ON. The real offscreen document and the
  real `pyWorker.js` complete three analyses of the 3-file fixture. Every one of the 12 hand-written Go to Definition targets and the
  exact Widget reference set match. `import os` is external. The worker's fetch to a reachable local server is CSP-blocked. A cancel is
  acknowledged within budget and publishes nothing.
- **Expected vs observed**: identical on runs 2 and 4. The literals were written before either replay. They are the same sites as the
  harness's own `pyFixture.mjs` (which the author had read): two hand-written copies that agree, so a drift in either is caught. That is
  not independent evidence of correctness.
- **Does not prove**:
  - any user-visible Python journey step (section 1);
  - accuracy on real repositories (Gate B for Python is CIB-29, NOT_VERIFIED);
  - behaviour on live github.com;
  - Chrome 158 locally (run 4 is 143; run 2 is 158 hosted);
  - network containment (finite probes);
  - memory release to the OS.
- Known engine gap kept as a gap: the string entries of `__all__` have no occurrence (`python-all-string-entry-gap-unchanged`; it is not
  a golden scenario).

## 5. NOT_RUN list

- Python journey scenarios: GJ-PY-JOURNEY-001 (all journey steps in section 1).
- G2 live github.com for Python.
- G3 device.
- Required-CI execution of this lane (it is wired nowhere yet).
- A run on base head `9934acf1` in hosted CI.

## 6. Owner actions

1. Review and apply, or decline, the protected workflow diff in `docs/engineering/proposals/CIB-103-python-engine-lane-ci.md`. It adds
   golden unit tests and the engine-lane judge to `chrome-e2e-python`.
2. Python journey (B1, engineering, no new permission). Update: done on G1 in `../python-journey-2026-12-08/README.md` (GJ-PY-INDEX-001
   to GJ-PY-OPEN-001, `--lang python`). The original action read: add a Python flow to the G1 harness. This needs a fake `.py` blob page, a Python
   fixture tarball and API answers, and hand-written expected card texts. Then replace the GJ-PY-JOURNEY-001 placeholder with literal
   scenarios. Trigger: this lane being green in CI. Owner: the golden-journey owner (CIB-101).
3. Live Python (B2): choose a pinned public Python repository, commit and token. Then write the expected label and Open URL by hand, and
   budget the unauthenticated API quota. A product decision on which subject represents Python is needed before any live claim.
