# ADR-0016: Resolving missing external tsconfig settings: experiment and decision (status: PROPOSED; STUB; the experiment has not reported; nothing here is implemented)

Status: PROPOSED
Date: 2026-12-07
Scope: what the TypeScript indexer may do when a `tsconfig`/`jsconfig` `extends` points at a package (for example a shared base such as `@tsconfig/node20`) whose file is not in the snapshot. Today such a config is marked partial (ADR-0006, `indexer/ts/projects.ts`, "an `extends` pointing at a package marks the config partial") and the build is stored flagged partial (ADR-0007 addendum 2026-12-07).

> **Numbering.** The request that created this stub named it ADR-0014. `0014-human-authorization-workflow.md` already exists in this directory (and `0015-docusaurus-website.md`), and ADR ids are stable (`docs/discovery/DOC-CONVENTIONS.md`, "Links and ids"), so this stub takes the next free id, 0016. Where the ADR-0007 addendum says "the serving-policy ADR" it means this one.

## 1. Context

The founder approved, on 2026-12-07, Option B: support explicitly marked partial indexes. The binding rules from that decision: a partial index never masquerades as complete; navigation results are served only when their correctness can be reliably established; missing compiler configuration must not silently produce guessed definitions; the indexer abstains when configuration uncertainty affects semantic correctness. The storage and wire contract is in the ADR-0007 addendum. Whether any hit from a partial entry may be served is NOT decided there; it is decided here, after the experiment.

A missing external base can change `compilerOptions` that decide which declaration an identifier binds to (`paths`, `baseUrl`, `moduleResolution`, `module`, `target`/`lib`, `allowJs`, `jsx`, `types`, `strict`-family flags that change narrowing). A wrong value yields a confidently wrong definition, which the precision requirement of Gate B (ADR-0005) forbids.

## 2. Experiment question

For which missing external `extends` bases can the settings that matter for binding be established without guessing, without executing repository code and without a new permission, and what precision do hits served under that resolution reach?

## 3. Mechanisms under evaluation

| Id | Mechanism | Constraint |
|---|---|---|
| M1 | A shipped allowlist of pinned shared bases (their data-only `tsconfig` JSON), keyed by the exact package version proven by the repository's lockfile integrity | No network, no execution. A base is used only when the lockfile entry (name, exact version, integrity hash) matches the shipped pin; anything else is not resolved. |
| M2 | A single pinned fetch of one base file | A NEW permission (host access) and therefore a founder decision. Not adopted by default; this ADR only records the option. |
| M3 | Differential resolution: resolve the file under each plausible setting of the missing options and keep a hit only when every plausible setting yields the identical target | Abstain on any disagreement. Pure computation over the snapshot; the cost multiplies by the number of settings tried and must fit the existing quotas. |
| M4 | Abstain-only: serve no hit from any build whose configuration is incomplete | The default until this ADR is accepted. |

## 4. Acceptance criteria (all must hold for a mechanism to be accepted)

- Definition precision and reference precision of SERVED hits at least 99% each, and reference recall at least 95% (the thresholds of ADR-0005), measured as Gate B measures it (ADR-0005, held-out split, agent-adjudicated static corpus label, interval reported, never a bare "99%"). Partial outcomes are scored in their own bucket (ADR-0005 amendment of 2026-12-07) and are not pooled with complete outcomes.
- Never guess: a hit whose correctness is not established is abstained, not served.
- No new permission without a recorded founder decision (so M2 is out unless the founder approves it).
- No repository code is executed (no `require` of a config, no plugin, no script).
- No unrestricted dependency fetching: no `npm install`, no registry traversal, no resolution of arbitrary packages.
- Resource quotas, cancellation, lifecycle and privacy requirements (ADR-0006, ADR-0007, `docs/engineering/DATA-RETENTION.md`) are unchanged.

## 5. Results

Results: pending, see founder-test research report. This section is filled in by a follow-up commit when the experiment finishes. Until it is, M4 applies (ADR-0007 addendum, "Serving policy for hits from partial indexes").

## 6. Decision

PROPOSED: none yet. Candidate order if the evidence supports it: M1 and M3 may be combined (M1 supplies the base, M3 covers the residual options); M2 needs a separate founder decision; M4 is always the fallback.

## 7. Evidence-integrity label

Proposed. NOT_RUN: the experiment. NOT_VERIFIED: every behaviour above.
