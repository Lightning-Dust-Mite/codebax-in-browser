# CIB-75 reconciliation, 2026-12-10

Ticket: CIB-75 "Fix Pyright overlay analyze() path handling for typeshed and external paths" (Jira In Progress, unassigned). Base: `origin/mvp-1.1` at `6407eb493ebf72fba14df3fc3b8db7c67c1a18d3`. Jira description and all 5 comments read live (read only, no write).

This extends `docs/engineering/evidence/RECON-2026-12-09/CIB-75.md`, which was a read-only audit. Here the cited tests were executed at the base revision, in a clean worktree after `pnpm install --frozen-lockfile --ignore-scripts` and `pnpm exec wxt prepare` in `apps/extension`. Heavy admission was REFUSED (`memory-admission.py check --weight heavy`: disk gate, free 99.7 GiB in tier low), so no local bundle build and no full suite ran. Labels are never collapsed: PASS, FAIL, NOT_RUN, NOT_VERIFIED, DEFERRED.

## Commands executed (all at 6407eb49, exit 0)

- C1: `cd tools/pyright-browser && pnpm exec vitest run test/paths.test.ts test/pathsParity.test.ts test/navigation.test.ts test/behaviour.test.ts test/overlay.test.ts test/snapshotFileSystem.test.ts` : 6 files, 236 tests passed.
- C2: `cd tools/pyright-browser && pnpm exec vitest run test/inspect.test.ts test/manifest.test.ts test/inspect-hardening.test.ts test/smoke-lib.test.ts test/hosted-containment.test.ts` : 5 files, 111 tests passed.
- C3: `cd apps/extension && pnpm exec vitest run tests/pyEngineLock.test.ts` : 1 file, 5 tests passed.
- H1 (hosted, read with `gh run view 48493363161 --log`): workflow `pyright-overlay-build.yml`, event pull_request, head `5068aa037b2b39484266c7b89b349f16e38db501`, conclusion success; jobs build, smoke, chrome-e2e-python, engine-build-gate, verify-engine-lock all success. That head is a later PR branch (CIB-153 sync) that contains the same overlay sources: `git diff --stat 198fc569 6407eb49 -- tools/pyright-browser/overlay benchmarks/mvp1/pyright-fs` is empty, so no overlay source changed since PR #123.

## Bundle hash (ticket: "new bundle hash recorded")

Committed, locked and re-observed in hosted CI at H1:

- `codebaxEngine.js` sha256 `d5e0bda254e3a530fd2b6f0be40a6e72279bb747d08b1cbc9d3aab880a36c318`, 3,278,197 bytes (was `fc947cc9...`).
- `typeshed-stdlib.js` sha256 `f69ae770715e5156d943410a01cb50eca1c607456343adfd12c67f03d8e9b0f8`, 3,016,626 bytes.
- Committed in `apps/extension/py-engine.lock.json`, pinned in `tools/pyright-browser/src/node-smoke.ts` L38-41, documented in `docs/discovery/py-engine/BUILD-OVERLAY-1.1.415.md` L137-144.
- Local rebuild on this machine: NOT_RUN (heavy admission refused). The hash was therefore taken from the committed lock and the hosted build, not from a local build here.

## Per-item status

| # | Item | Status | Evidence (command, revision) | Gap and exact owner action |
|---|---|---|---|---|
| A1 | No analyze()/definition result has a path that is not a normalised /repo/ path or an explicit external marker | PASS (judge and classifier locally; engine itself in hosted CI) | C1: `behaviour.test.ts` "rejects an analyze() list with a typeshed-shaped entry or a missing snapshot file", "rejects a stdlib target that leaks a path or any location with `at`"; `navigation.test.ts` "an external location carries no path", "an unavailable location abstains as outside the snapshot, never as a repository target". Code: `overlay/codebaxEngine.ts` analyze() emits only `classifyPath(...).kind === "repo" && has(key)`. Hosted H1 smoke: behaviour total 36, failed 0, includes case `analyze.lists-snapshot-files-only` | No local test executes the real `analyze()` (it needs the compiled Pyright program; no Pyright source here). It is exercised only by the hosted smoke on the CI-built bundle. Owner: accept hosted evidence (see Recommendation) |
| A2 | New bundle hash recorded | PASS | Hash section above; C3 `pyEngineLock.test.ts`; H1 step "Compare fresh builds against the committed lock" and chrome-e2e-python `python-engine-in-built-extension-matches-lock` show the built files equal the lock | Mac-vs-CI byte identity NOT_VERIFIED (local rebuild NOT_RUN) |
| A3 | Inspector (with `--manifest`) passes | PASS (hosted), 0 blocking | H1 build job step "Inspect output (manifest-checked, stdlib module treated as data)" runs `node src/inspect-cli.ts ... --manifest`: 2 NEEDS-REPLACEMENT (timer-variable), 5 NEEDS-REVIEW (unicode-escape), all in `codebaxEngine.js`, typeshed module DATA structurally verified. Inspector logic: C2 | "Pass" is read as 0 blocking, as in the earlier audit; the two NEEDS-REPLACEMENT findings are pre-existing classes. Local inspector run on a local build: NOT_RUN |
| A4 | Node smoke passes | PASS (hosted ubuntu-24.04 containment) | H1 smoke job: pinned hashes match, behaviour total 36 failed 0. Smoke judging logic: C1/C2 (`behaviour.test.ts`, `smoke-lib.test.ts`, `hosted-containment.test.ts`) | Local macOS `sandbox-exec` smoke: NOT_RUN. Real-browser Worker/CSP/250 ms cancel for the Python engine: NOT_VERIFIED (not a written criterion; CIB-103 lane) |
| A5 | Independent exact-head review PASS | PASS (recorded on PRs) | Jira comments 31581, 31583, 31633: #121 head 51e3eb11, #123 head 9e9c95ec, #126 head 3e23c9a1, each PASS 0 blocking | Review records live on the PRs and in Jira, not in the repository tree. Not re-read here. Owner: none |
| S1 | Distinguish repo / typeshed / external; validate boundaries; reject malformed and out-of-snapshot | PASS | C1: `paths.test.ts` "classifyPath table" (60+ rows, "has at least 60 rows covering every reason the classifier can give for a path"), "snapshot keys", "repoPathOf maps a valid key under /repo and refuses every hostile one", "per-snapshot validation"; `pathsParity.test.ts` "is never looser: every key the classifier accepts, isSafePath accepts" and "is exactly as strict" | `validateSnapshotKeys` wiring into the engine is covered only by the hosted smoke |
| S2 | External/unavailable never returned as repository targets | PASS | C1: `navigation.test.ts` "treats third-party stubs, which the overlay does not serve, as unavailable and not as a target", "an external location is external with a marker and never a repository target", "a repository location wins over an external one" | Adapter note (Jira 31583): external targets carry an extra marker field. Not a defect against this scope |
| S3 | Definitions and references API on the overlay | PASS (implemented and measured in hosted CI); product accuracy gaps recorded | `codebaxEngine.ts` definitions/references/occurrences; C1 `navigation.test.ts` ("toNavReferences", "toNavTarget"); hosted measure at 3e23c9a1 per Jira 31633: definitions 29 correct / 1 wrong / 6 unanswered of 36, references tp 28 / fp 0 / fn 1 | Engine navigation calls have no local behavioural unit test (cited as such in Jira 31583). Accuracy gaps (all string entries unanswered, multi-declaration `Limit`, unresolved httpx import) are product decisions, outside this ticket's scope: DEFERRED to the product owner, not PASS for accuracy |
| S4 | Rebuild overlay, record hash, repeat inspector and smoke | PASS (CI-built) | A2, A3, A4 | Local Mac rebuild: NOT_RUN |
| S5 | Tests incl. traversal, doubled separators, case, hed/stdlib, backslashes, percent, negative controls | PASS | C1: `paths.test.ts` table rows and "snapshot keys" cases, "finds case-insensitive collisions and exact duplicates", "a hed/stdlib directory does not collide with a typeshed file (paths are classified, not sliced)", "a percent sequence stays literal: the repo path keeps it and contains no traversal", "mutants of the classifier" (each mutant fails at least one row; "the unmutated classifier passes the whole table (control)"); `navigation.test.ts` "keeps a repository directory named hed/stdlib distinct from a typeshed file" | Percent-encoding is tested as literal, per the recorded decision (Jira 31581). A decoded-percent test would contradict that decision. Percent round trip through a live Uri.file: hosted smoke only |

## Test added in this PR

None. The only unproven item (a local execution of the real `analyze()`) needs the compiled Pyright program, which is not available to vitest without a build; a source-text test would assert implementation, not behaviour, so it was not added.

## Recommendation: CLOSEABLE (conditional)

Every written acceptance item and scope bullet has executed evidence at the base revision, locally for the pure logic and in hosted CI for the bundle (hash, inspector, 36/36 smoke). Jira transition is the owner's or coordinator's; nothing was transitioned or commented.

Condition for closing: the owner accepts hosted CI (ubuntu-24.04) execution of the inspector and smoke in place of a local Mac rebuild and macOS `sandbox-exec` run, which the ticket's words do not require. If the owner requires them, the exact missing items are: a local rebuild whose `codebaxEngine.js` equals `d5e0bda2...c318` (needs heavy admission), and a macOS smoke re-run. If not accepted, KEEP_OPEN until those run.

Not blocking and not claimed: real-browser behaviour of the Python engine is NOT_VERIFIED; definitions accuracy gaps are DEFERRED to a product decision.
