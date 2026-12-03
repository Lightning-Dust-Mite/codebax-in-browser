# ADR-0003 addendum: Python engine selection and dependency vetting (2026-12-03)

Status: ADR-0003 stays PROVISIONAL for the engine choice. Evidence: `docs/discovery/py-engine/EVALUATION.md`.

Decision recorded (founder packet B, 2026-12-03): primary = Pyright browser build behind our bounded VFS adapter, fallback = ty_wasm; reuse existing engines; no custom full Python semantic engine without compelling evidence. Nothing in the evaluation is such evidence.

Facts established:
- Pyright 1.1.414 (npm, MIT, integrity `sha512-FPZZb51jepDX4eP7TEYDeNFtmE3WgwkkEcJpvH3/QmUSsj0EAy3LXu+xB4T/FWDejtsXlCfFr/rbWFjwuwuXww==`, no required dependencies, `npm audit` 0, OSV none) is a Node CLI. **It contains no browser build**; the browser sources exist from git tag 1.1.415 (not on npm, no GitHub Release) and from commit e72bed96 (2026-11-02). The approved exact pin therefore cannot yield a browser build. This is raised to the founder as one packet: (A) pin tag 1.1.415, built from source (recommended), (B) backport onto 1.1.414, (C) ty_wasm primary.
- Bundled typeshed stubs: typeshed is Apache-2.0 (per-package stub licences vary and are unreviewed); ship stdlib only (4.8 MB raw, about 0.5 MB gz).
- ty_wasm has no official npm or release artefact (`publish = false`); the npm `ty_wasm@0.0.0` is third-party and rejected. A pinned source build is required; MIT.
- CSP: no `eval`/`new Function` in the Node bundle of Pyright; the browser bundle is NOT_VERIFIED. The ty_wasm glue contains a `new Function` shim imported by the wasm (reachability NOT_VERIFIED).
- Workers must have no network: both upstream browser loaders fetch (XHR/fetch); our adapter must replace them and a negative test must prove it.

Open (DEFERRED until the pin decision): vendoring, build reproducibility, browser-worker memory/latency/accuracy measurements (NOT_RUN: heavy admission refused).
