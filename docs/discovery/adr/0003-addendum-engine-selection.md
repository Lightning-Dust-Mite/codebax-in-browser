# ADR-0003 addendum: Python engine selection and dependency vetting (2026-12-03)

Status: ADR-0003 stays PROVISIONAL for the engine choice. Evidence: `docs/discovery/py-engine/EVALUATION.md`.

Decision recorded (founder packet B, 2026-12-03): primary = Pyright browser build behind our bounded VFS adapter, fallback = ty_wasm; reuse existing engines; no custom full Python semantic engine without compelling evidence. Nothing in the evaluation is such evidence.

Facts established:
- Pyright 1.1.414 (npm, MIT, integrity `sha512-FPZZb51jepDX4eP7TEYDeNFtmE3WgwkkEcJpvH3/QmUSsj0EAy3LXu+xB4T/FWDejtsXlCfFr/rbWFjwuwuXww==`, no required dependencies, `npm audit` 0, OSV none) is a Node CLI. **It contains no browser build**; the browser sources exist from git tag 1.1.415 (not on npm, no GitHub Release) and from commit e72bed96 (2026-11-02). The approved exact pin therefore cannot yield a browser build. Resolved below (decided; delegated).
- Bundled typeshed stubs: typeshed is Apache-2.0 (per-package stub licences vary and are unreviewed); ship stdlib only (4.8 MB raw, about 0.5 MB gz).
- ty_wasm has no official npm or release artefact (`publish = false`); the npm `ty_wasm@0.0.0` has provenance unverified (packument lists Astral collaborator Charlie Marsh and points at `astral-sh/ruff`, but publishing was by `iklabib` and the build revision is unknown); rejection as a pin stays. A pinned source build is required; MIT.
- CSP: no `eval`/`new Function` in the Node bundle of Pyright; the browser bundle is NOT_VERIFIED. The ty_wasm glue contains a `new Function` shim imported by the wasm (reachability NOT_VERIFIED).
- Workers must have no network: both upstream browser loaders fetch (XHR/fetch); our adapter must replace them and a negative test must prove it.

## Decision (2026-12-03): Option A, DECIDED under delegation

Engine pin/version and build configuration are routine delegated decisions; this is a version-number patch bump of the approved engine, not a new engine; the behavioural delta 1.1.414 -> 1.1.415 (105+ commits, including the browser sources) is NOT_VERIFIED.
- Pyright primary is pinned to git tag `1.1.415` (tag object `97f7372c9d3a55000501de11deff7e3b6beef4d0`, commit `1205312ab1ac970ac49b5e0f0cb1967a3e720e5e`, verified by `git ls-remote`), built from source with `build:browser`. The native comparator is rebuilt from the same tag.
- Reason: 1.1.414 has no browser build; 1.1.415 is the nearest tag with the browser sources. Options B (backport onto 1.1.414) and C (ty_wasm primary) not chosen.
- Binding conditions: licence MIT (established from the npm 1.1.414 package; the 1.1.415 source tag `LICENSE.txt` is NOT_VERIFIED, GitHub reports NOASSERTION); `npm audit`/OSV for 1.1.415 NOT_RUN until built; CSP scan of ALL emitted chunks; no analyzer-worker network, including replacing the synchronous `XMLHttpRequest` file system and cancellation code; no execution of repository code; reproducible build with lockfile and integrity hashes; existing memory/latency/accuracy/reclamation budgets.
- Fallback trigger: switch to ty_wasm, built from a pinned Astral source revision, only if the 1.1.415 browser build fails the CSP, network, memory or accuracy gates on measurement. Third-party npm `ty_wasm@0.0.0` stays rejected.
- Every NOT_RUN / NOT_VERIFIED item keeps its status.

Open (DEFERRED until the scripted source build exists): vendoring, build reproducibility, browser-worker memory/latency/accuracy measurements (NOT_RUN: heavy admission refused).

Pointer (CIB-29, Proposed, see `0010-python-analyzer-worker.md`): the vendoring item above stays DEFERRED and ADR-0010 proposes not to vendor. The engine is built in CI (`pyright-overlay-build`), pinned by sha256 and size in a committed lock `apps/extension/py-engine.lock.json`, and copied into the extension build only when explicitly requested and hash-checked; an engine-less build reports NOT_INCLUDED, never PASS. Nothing in ADR-0010 is implemented yet.
