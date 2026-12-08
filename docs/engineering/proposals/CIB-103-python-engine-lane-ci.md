# Proposal: run the Golden Python engine lane in the `chrome-e2e-python` job (CIB-103)

Status: PROPOSED, not applied. `.github/workflows/**` is a protected path; this change needs the owner (CODEOWNERS review) and was
not pushed. Nothing here makes any check required.

## What it adds

Two steps in `.github/workflows/pyright-overlay-build.yml`, job `chrome-e2e-python`. No new permission, secret, action, host, browser
run or artifact:

1. The golden unit tests (`tools/chrome-e2e/golden/*.test.mjs`). The job currently runs only `tools/chrome-e2e/*.test.mjs`, so the
   judges under `golden/`, including `pyEngine.test.mjs`, never run in this job.
2. The Python engine lane judge over the harness output the job has just produced (`--reuse "$OUT_DIR"`; the job already tees
   `engine-build.log` into `$OUT_DIR`). It is a replay of that same job's fresh output, so `evidenceSource: replayed` is correct and no
   second browser run is added. Its report lands in `$OUT_DIR/golden-py-engine/golden-py-engine-report.json`, which the existing
   evidence upload already covers.

## Exact diff

```diff
--- a/.github/workflows/pyright-overlay-build.yml
+++ b/.github/workflows/pyright-overlay-build.yml
@@ -471,6 +471,9 @@

       - name: Harness unit tests (decoder, classifiers, Python expectations)
         run: node --test tools/chrome-e2e/*.test.mjs
+
+      - name: Golden journey unit tests (judges, exit codes, negative controls; includes the Python engine lane)
+        run: node --test tools/chrome-e2e/golden/*.test.mjs

       - uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2
         with:
@@ -639,6 +642,9 @@
           PROVENANCE_JSON: ${{ runner.temp }}/chrome-e2e-python-out/provenance.json
         run: xvfb-run -a --server-args="-screen 0 1280x1024x24" node tools/chrome-e2e/run.mjs

+      - name: Golden Python engine lane (judges the run above; no second browser run; EXPERIMENTAL Python)
+        run: node tools/chrome-e2e/golden/pyEngine.mjs --reuse "$OUT_DIR" --out "$OUT_DIR/golden-py-engine"
+
       - name: Summary
         if: ${{ !cancelled() }}
         run: |
```

Generated with `diff -u` against `mvp-1.0` at `9934acf1` (blank context lines are written empty; `git apply --check` accepts it). The judge step must not use `if: always()`: a crashed harness leaves no report, the
judge says BLOCKED (exit 2) and the job fails honestly.

## What it would and would not prove

- Would: on every run of this job, the hand-written Python engine expectations (definitions, references, stdlib external, CSP,
  cancel, engine identity) are judged independently of the harness's own expectation module.
- Would not: any Python user journey (GJ-PY-JOURNEY-001 stays NOT_RUN), any live github.com evidence, any accuracy claim, or a
  required check. Python stays EXPERIMENTAL.

## Owner action

Review and apply the diff above in its own commit touching only the workflow file, or decline. Making `chrome-e2e-python` a required
check is a separate owner decision.
