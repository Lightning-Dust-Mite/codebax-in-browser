# CIB-99 historical FAILURE evidence (real live github.com, earlier runs)

Kept so a reviewer can see what the PR fixes. Status of both items: **FAIL (defect present in the run), fixed by this PR for F1; F2 NOT_VERIFIED**.
Setup, Chrome, OS, licence and the NOT_VERIFIED tested-commit note: `../README.md`.

| Image | Run | Expected | Observed | Status |
|---|---|---|---|---|
| `F1-stale-next-click-false-partial-sentence.jpg` | first live Developer Preview run (`founder-test/preview-405219330`, `08-meta-KyError-l4-partial-t3000`), Cmd-click after indexing finished | the next click shows the definition | the finished view stays ("Partial index: some files were skipped"), no result, no new label (the core still held "not indexed"); the sentence was also false for package-extends (0 skipped, 98 indexed) | FAIL, fixed by CIB-99 (wording and re-ask), see `../live-github-ux/` |
| `F2-alt-click-no-feedback-earliest-run.jpg` | earliest run (`02-alt-click-t1200`, 2560 px original) | alt-click on `KyError` shows usages feedback | only GitHub's own panel; no Codebax message at 1.2 s | NOT_VERIFIED as a defect (not diagnosed in this PR; kept as history) |
