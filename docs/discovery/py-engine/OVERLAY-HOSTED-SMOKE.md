# Overlay bundle behavioural smoke in hosted CI (CIB-75, CIB-22)

Date: 2026-12-03. Label: Implemented evidence from GitHub-hosted runs of PR #126: FINAL head `a2000cbf`: run 47134643823 (workflow_dispatch, build and smoke success), 47134607527 (pyright-overlay-build, PR) and 47134607387 (ci, PR), all success; this is the verdict evidence. SUPERSEDED earlier runs, each on the head named: 47134192004 / 47134192037 (head `8643b065`, first with the symlink fix), 47132144191 / 47131838762 / 47131838805 (head `888522cd`), 47131192522 (head `34917f1e`, definitions/references numbers below were first taken here and are unchanged since), 47130721915 (head `ebe9a0e4`, 31 of 35 behaviour cases; four expectations corrected in `4ec4006`) and 47129706901 (head `985ee611`, containment only). A merge of main (#107) follows `a2000cbf`; its runs are listed in the PR, all `ubuntu-24.04`, image `ubuntu24/20261129.29.1`, node 24.20.0, bundle built in the same run from `origin/main` at `198fc569` plus this PR. One run per row; no repetition, so no variance claim. This is NOT browser evidence (no Worker, CSP, cancellation or browser memory model) and NOT a hardware benchmark. Every conclusion is Proposed. ADR 0003 stays PROVISIONAL.

## Verdict labels

| Item | Label |
|---|---|
| Verdict on the final head `a2000cbf` (runs 47134643823, 47134607527, 47134607387; earlier runs superseded, see above) | PASS: build and smoke green, 36/36 behaviour cases, ten gating probes, pinned hashes match |
| Hosted job builds twice, compares per-file hashes, then runs the smoke in a second fresh VM against the downloaded artifact, gated by the build job's hashes, the manifest and the pinned value | PASS (run 47131192522) |
| `codebaxEngine.js` `d5e0bda2...c318` and `typeshed-stdlib.js` `f69ae770...b0f8` equal `PINNED_SHA256`; no engine source changed, so no hash moved | PASS |
| Ten containment probes (six denials, four positive controls; see below) | PASS, every one printed the expected code |
| Definitions parity against the earlier macOS baseline | 29 correct, 1 wrong, 6 unanswered of 36: identical numbers. NOT strictly comparable (other OS, product API instead of the old `Program` walk, other node patch state) |
| References parity (new) | tp 28, fp 0, fn 1 of 29 expected; precision 1.0, recall 0.966; the one miss is the unresolved `httpx` import |
| Percent round trip (`100%.py`, `a%2e%2e.py`) | PASS: both come back as the same literal key (`100%.py:1:6`, `a%2e%2e.py:1:4`) |
| Behavioural cases (`src/behaviour.ts`), 36 | PASS 36 of 36 in the final run |
| macOS `sandbox-exec` validation of this revision, local rebuild, byte-identity of a Mac build with the CI build, hardware benchmarks, browser run | NOT_RUN / NOT_VERIFIED. The child script gained a behaviour block and the parent gained a hosted branch; the macOS path was not re-run |

## Containment on Linux, and what it is not

The ephemeral runner VM is the boundary. Inside it the bundle process gets, from outside in: an empty network namespace (`unshare --net`, loopback down), an unprivileged uid and gid 65534 with no groups, no capabilities and `no_new_privs` (`setpriv`), a scrubbed environment (`env -i`), and `node --permission` limited to the work dir and the read-only tool dir (no child process, no worker, no other path). The runner user's secrets, the runner process memory and `ACTIONS_RUNTIME_TOKEN` are owned by another uid. The `node:vm` context is defence in depth only. `sudo` is used only to create the namespace and drop privilege; the parent never runs the bundle.

Node 24's permission model does not restrict the network; network denial comes from the namespace alone. There is no second operating-system filesystem layer as there is under macOS `sandbox-exec`. Reads outside the work dir are limited by `--permission`, but `--permission` follows a symlink out of a granted path (observed below), so only file OWNERSHIP (uid 65534 against owner-only files) protects anything that is not world-readable. World-readable files of the VM (for example the public checkout and the downloaded artifact) are readable by the bundle process; whether the image holds anything sensitive that is world-readable was not inspected (NOT_VERIFIED). The mode is selected only by `--containment hosted-linux-ci` and `planHostedContainment` (linux, `GITHUB_ACTIONS`, `RUNNER_ENVIRONMENT=github-hosted`, `CI`, and the three tools present). On a developer Mac it throws, also with forged variables (unit-tested). `planContainment` and the sandbox path are unchanged and still refuse every other host. No flag exists to skip a probe or to run without containment.

| Probe | What it shows | Observed |
|---|---|---|
| `tcpConnect` to a listener the parent opened on 127.0.0.1 | the namespace has no route to it | `code=ENETUNREACH` |
| `tcpControl` (same code, no wrapper) | the probe can connect, so the denial is real | `CONNECTED` |
| `unixSocketConnect` to an owner-only socket | uid separation | `code=EACCES`; control `CONNECTED` |
| `readHomeFile` of a 0600 canary in the runner home | uid separation | `code=EACCES`; control `READ` |
| `writeOutsideTemp` into an owner-only dir | uid separation | `code=EACCES`; control (write inside the work dir) `WROTE` |
| `permissionReadOutside` (`/etc/hosts` under `--permission`) | node permission | `code=ERR_ACCESS_DENIED` |
| `permissionSpawn` under `--permission` | node permission | `code=ERR_ACCESS_DENIED` |

Observed, not gating (run 47134192004): a world-readable file read without `--permission` gives `READ`; the same file under `--permission --allow-fs-read=<work>` gives `ERR_ACCESS_DENIED`; a symlink inside the work dir that points at it gives `READ`. So the symlink bypass is real and the bundle process can create such a symlink itself.

Resource bounds: `timeout -k 5 100` (SIGKILL escalation) and `prlimit` caps on processes (512, threads included), open files (256) and file size (64 MiB), plus the 120 s parent timeout and the 15 minute job timeout. There is no cgroup memory cap; a memory bomb is bounded only by the VM and the job timeout.

Parent reads of paths the child can write: the result file is opened with `O_NOFOLLOW`, judged on the open descriptor (plain file, one link, owner 65534, size cap) and read from it; a rejected file is reported as a fixed message with no content (fixed after a review finding: a symlinked `child-result.json` would otherwise have been followed and published). The only other parent actions on the work dir are a single-file unlink of the probe control and cleanup, which reports and does not throw. Child stdout and stderr are capped text of the child's own output. Text derived from the result is reduced to capped printable ASCII before it reaches the job summary.

Limit of the network probe: it targets a loopback listener in the outer namespace, so it shows that nothing outside the namespace is reachable and that the namespace has no interface up. It does not dial an external address. The Linux kernel and the sudoers setup belong to GitHub's runner image; neither was inspected here.

## Definitions

46 labelled positions, 39 with a repository target, 0 external or unavailable locations, 0 query failures, 0 repository targets outside the snapshot. Target kinds: 39 definition, 7 abstain (5 `no-declaration`, 2 `import-unresolved`). Scorer: 36 usage occurrences, 29 correct, 1 wrong, 6 unanswered; precision over answered 0.967, coverage 0.833; declaration echo 9 of 10.

- Five unanswered occurrences are the `__all__` string entries of `py/sdkpkg/__init__.py`. The earlier smoke blamed its own adapter. With the product API the strings now reach `DefinitionProvider.getDefinitionsForNode` and still abstain (`no-declaration`), so the gap is in Pyright's definition provider at 1.1.415, not in the harness. Measured, not fixed: resolving them needs the engine to map a string inside `__all__` to the module symbol of that name, a design change. Pinned as a case (`defs.all-string-entry-gap`) that turns red when it closes.
- One wrong occurrence: the alias token `Limit` (`py/app.py:9`) has two declarations (`errors.py:14:6` and the later `Limit = Exception` at `app.py:11:4`); the engine reports both as `multi`, and the smoke offers both candidates, which the scorer counts as wrong. A product rule for multi-declaration names is still needed.
- One unanswered occurrence is `Response` from the uninstalled `httpx`: abstention is the labelled behaviour.

## References and the scorer questions (decisions)

Read from `tools/scorer/score.py` and `docs/corpus/ADJUDICATION.md`, then confirmed by the run. Decision: no engine change, so the engine hash did not move.

1. Definition site and `includeDeclaration`. Evidence (source): `got = set(pred_refs) - ok_defs - optional - alias` removes the definition and its accepted alternatives, optional refs and alias sites before counting. A reported definition site is therefore neutral and an omitted one costs nothing. Evidence (run): fp 0 with `includeDeclaration = false`. Decision: keep `false`.
2. `null` against `[]`. Evidence (source): `None` adds `ref_missing_symbols` and counts every expected use as a miss; `[]` counts the same misses without the missing-symbol flag. Neither adds false positives. Evidence (run): exactly one `null` (the `httpx` import, Pyright cannot search it), `ref_missing_symbols` 1. Decision: keep `found: false` as `null` ("could not search") and a found symbol with no usages as `[]`.
3. Columns. `score.py` counts code points; the engine and the product contract count UTF-16 units. The fixture is BMP-only, so they agree here, and the smoke now refuses a fixture file with a non-BMP character instead of converting silently. A case with an emoji before an identifier shows the difference (UTF-16 column 14 against code point column 13). A product adapter that reports to the scorer must convert.
4. The miss. The labels expect the later use `Response` in `client.py:22` to be a reference of the unresolved import binding (ADJUDICATION: such a use is a target); the engine returns `found: false` for the import site. Recorded as a recall gap of 1 in 29, product decision pending; not changed.

## Occurrences, constructors, external targets, analyze

Occurrences: 9 files, 180 occurrences (138 definition, 6 constructor, 23 external, 13 abstain), none out of order, overlapping or empty. Only identifier nodes are occurrences, so the `__all__` string entries are absent (measured, pinned). Constructor semantics: `Widget()` and a renamed `W2()` map to the class; `helper()` and `w.run()` stay plain definitions. An alias import resolves through a re-export to the original class. A typeshed (`stdlib`) target is the marker only: the answer text contains no path, no `at` and no `.pyi`. `analyze()` returned 9 entries for 9 snapshot files and 3 for the behaviour snapshot, none foreign (the earlier defect produced a mangled typeshed key). Pyright's line range includes the line terminator, so the column of the newline is accepted and the next one is `bad-position` (pinned, harmless for an adapter that sends columns it indexed).

## What the checks do not establish

The hash chain (build job hash, manifest, `PINNED_SHA256`) is an integrity check between jobs: it shows the smoke ran the files the build produced, not that the build is benign. The behaviour judge compares the bundle's own answers with expectations in the trusted parent; a hostile bundle can fabricate passing answers, so a pass says nothing about a bundle that is hostile, and containment, not judging, is what limits one. Fork-PR behaviour of the workflow (token scope, approval gate, the artifact being public to anyone who can read the repository) is NOT_VERIFIED. Same-image, same-day evidence only.

## Cost (hosted VM, one run each, not a benchmark)

Child wall time 1.0 s and 1.4 s including node start and permission setup; `analyze()` cumulative 0.51 to 0.59 s; max RSS about 275 to 287 MiB. Not comparable with the founder's Intel Mac or any browser, and the 250 ms cancel is still NOT_VERIFIED.

## Where things are

Workflow `.github/workflows/pyright-overlay-build.yml` (jobs `build` and `smoke`); artifact `pyright-overlay-smoke` (7 days: `summary.json`, `results.json`, `provenance.json` with merge commit, PR head, run id, image, kernel, bundle, manifest and tool hashes). On `pull_request` the commit under test is the merge commit; the PR head is recorded beside it. Behaviour cases and their judge: `tools/pyright-browser/src/behaviour.ts`, unit-tested with mutants in `test/behaviour.test.ts`. The real bundle is only ever executed inside the contained child.
