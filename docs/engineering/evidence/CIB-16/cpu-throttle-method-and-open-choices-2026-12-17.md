# CIB-16: CPU-throttle method note, fixture-ladder choice, WASM boundary bench deferral (2026-12-17)

Scope: docs only. No benchmark was run, no number is claimed, nothing here changes an acceptance status. This answers three rows of `reconciliation-2026-12-10.md` (8b-i, 11, 12). Claims below were checked against the files named, on `origin/mvp-1.1` at the revision this branch was cut from.

## 1. CPU-throttle method (reconciliation row 8b-i)

| Item | What the repository does |
|---|---|
| Mechanism | Chrome DevTools Protocol `Emulation.setCPUThrottlingRate` with `rate: 4` (`benchmarks/mvp1/run_v1.mjs`, the call after the CDP helper definitions). |
| Headed harness | `benchmarks/mvp1/v1h/run_v1_headed.mjs` records `cpu_throttle_rate` (null when none) and `cpu_throttle_note` in each result file's `conditions`. |
| Target | The page target only. The harness's own note reads "page target only; not the extension". Work in the extension service worker, offscreen document or other extension targets is not slowed by this call. |
| Chrome 158 probe | The CDP-emulated probe run uses the same 4x rate together with network and viewport emulation (`docs/engineering/evidence/CIB-63/chrome-158-2026-12-12/README.md`). |

What 4x throttling is: a scale on main-thread execution speed of the throttled target on the host machine. What it is not: a low-end phone. It does not reproduce mobile CPU, memory limits, thermal behaviour, storage speed or process suspension, and it does not throttle extension-side work. A throttled run is never evidence for a real low-end device.

How to state it in any report that uses it: name the rate, the target (page only), the host machine, and that extension-side work was unthrottled. A result from a throttled run is labelled emulated, never as a device result.

Status after this note: row 8b-i, the standalone method document, now exists (this section). It is a description of existing practice, not a new measurement. Row 8b-ii (a run on a real low-end device) stays NOT_RUN and is not addressed here.

## 2. Fixture ladder (reconciliation row 11): recorded choice, decision needed

| Source | Ladder |
|---|---|
| ADR-0006 section 5 (`docs/discovery/adr/0006*.md`), Performance bullet | 25k, 100k and 500k LOC |
| CIB-16 ticket objective (quoted in `reconciliation-2026-12-10.md`) | 10k, 100k and 1M LOC |

Decision needed: which ladder a future fixture run uses. This is a choice for the owner, not made by this note.

Default until the owner decides: the ADR-0006 ladder (25k, 100k, 500k), because it is the ladder ADR-0006 already lists as required evidence and the only sized real repository measured so far is 25,059 LOC (`docs/discovery/RESULTS.md`). If the owner chooses the ticket's ladder, the ADR-0006 evidence list needs a matching amendment. Either way the choice is recorded on the ticket before any run, and no fixture generator exists yet (row 11 stays NOT_RUN).

## 3. Rust/WASM versus TypeScript boundary microbench (reconciliation row 12)

| Item | Status | Trigger |
|---|---|---|
| JS-to-WASM boundary-cost microbench and same-task TypeScript comparison | DEFERRED | A Rust/WASM analyzer enters scope (owner decision). Until then no boundary bench is scheduled and no comparison claim is made. |

Existing related record, unchanged: `docs/discovery/RESULTS.md` (artifact size and worker lifecycle for the existing WASM build, no boundary-cost measurement).
