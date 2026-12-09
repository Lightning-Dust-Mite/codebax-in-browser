# Proposal: judge the Golden Python G1 journey in the `chrome-e2e-python` job (CIB-103)

Status: PROPOSED, not applied. `.github/workflows/**` is a protected path, so this change needs the owner (CODEOWNERS review). It was
not pushed. Nothing here makes any check required. It goes on top of `CIB-103-python-engine-lane-ci.md`, which adds the golden unit
tests to this job; the two diffs are independent.

## What already changes without a workflow edit

`ghPhase.mjs` now runs the two Python journey flows (`tools/chrome-e2e/pyJourney.mjs`) whenever `PY_VERIFY=1`. The existing
`chrome-e2e-python` step therefore already drives them on every run of that job, as observation only: no harness assertion is added,
so the harness verdict and the job result are unchanged by the journey itself. Measured cost on one local machine: about 3 to 4
minutes more harness time, mostly three 61 s call-budget waits. The harness deadline under `PY_VERIFY` is 30 minutes and the job's
`timeout-minutes` is 45. The hosted margin is NOT_VERIFIED until the first hosted run.

## What the diff adds

One step after the harness run. It judges that run's own output (`--reuse "$OUT_DIR"`): a replay of the same job's fresh output, with
no second browser run. Its report lands in `$OUT_DIR/golden-py-journey/golden-report.json`, which the existing evidence upload covers.

```diff
--- a/.github/workflows/pyright-overlay-build.yml
+++ b/.github/workflows/pyright-overlay-build.yml
@@ -639,6 +639,9 @@
           PROVENANCE_JSON: ${{ runner.temp }}/chrome-e2e-python-out/provenance.json
         run: xvfb-run -a --server-args="-screen 0 1280x1024x24" node tools/chrome-e2e/run.mjs

+      - name: Golden Python G1 journey (judges the run above; no second browser run; EXPERIMENTAL Python)
+        run: node tools/chrome-e2e/golden/cli.mjs --layer g1 --lang python --reuse "$OUT_DIR" --out "$OUT_DIR/golden-py-journey"
+
       - name: Summary
         if: ${{ !cancelled() }}
         run: |
```

The step must not use `if: always()`. A crashed harness leaves no report, so the judge reports BLOCKED (exit 2) and the job fails
honestly. The step writes no file outside `$OUT_DIR`.

## What it would and would not prove

- Would: on every run of this job, GJ-PY-INDEX-001 to GJ-PY-OPEN-001 are judged against hand-written literals. The literals are the
  offer, the idle view, the real job through the worker pipeline, the held-tarball progress, the Dismiss-only finished view, the next
  gesture without a reload, and the same-commit definition URL from ADR-0004.
- Would not:
  - any Python card text (GJ-PY-TEXT-001, NOT_VERIFIED);
  - Python usages (GJ-PY-USAGES-001);
  - live github.com (GJ-PY-JOURNEY-001, NOT_RUN);
  - any accuracy or support claim;
  - a required check.

  Python stays EXPERIMENTAL.

## Owner action

Review and apply the diff above in its own commit touching only the workflow file, or decline it. Making `chrome-e2e-python` a
required check is a separate owner decision.
