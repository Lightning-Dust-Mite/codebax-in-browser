# Second re-review record: ADR-0023 pull-request diff-side mapping, response to F1 to F3 (CIB-50)

Status: **AI-assisted independent static design review, HUMAN-UNVERIFIED.** Overall result: **CHANGES REQUESTED on D1 only.** Advisory. It does not accept ADR-0023 (status PROPOSED), approve the call budget (owner decision J), approve any endpoint, change any permission, host or cap, or touch the J and N holds.

## 1. Provenance (true, not a formal approval)

| Item | Value |
|---|---|
| Reviewer | OpenAI Codex via ChatGPT Work Mode (an AI, not a human), static design review; no tests, no endpoint calls and no execution by the reviewer |
| Delivery | Directly, as the user's message in the CIB campaign session (Remote Control), requested in Jira CIB-50 comment 33168; not personally relayed by the owner |
| Subject | ADR-0023 blob `053c54a0e154b8e999a9687e580c6c158f4eb897` (verified equal to `git hash-object` on mvp-2.1) at the #760 merge `c1199a1b`, and #808 head `e6191aac` (sync of mvp-1.1 `e29dc411`, merged as `4688ada4`), read against the F1 to F3 record and `apps/extension/src/prDiff/prView.ts` |
| Session label | none claimed; no session ID is recorded |

## 2. Findings as delivered

- F2 (retention) and F3 (compare by the confirmed SHA) are addressed on paper.
- F1 arithmetic works for one 4+1 resolution, but not for fresh PR binding.
- **F4 (blocking for D1 only):** sections 3.3 and 6.1 treat confirming that a hinted commit exists, and comparing against that SHA, as establishing the head. That cannot show the SHA is still the current PR head: after a force push the old head still resolves, and a same-head retarget can reuse a cached old merge base within 60 s. Required: an authoritative, fresh PR head and base identity tied to the rendered rows; no cached answer as freshness proof; refuse both sides on uncertainty; account for the rechecks in the call budget without raising any cap.

## 3. Equivalent work check and propagation

No equivalent work existed: `git log` and the open and merged PR list for CIB-50 show #477, #478, #486, #530, #663 and #760 (all merged into mvp-2.1), none addressing freshness. `docs/discovery/adr/0023-pr-diff-mapping.md` and `prView.ts` exist only on `mvp-2.1` (absent on mvp-1.1, mvp-2.0 and mvp-3.0), so the response targets mvp-2.1 only; nothing is assumed to belong on 3.0.

## 4. Response

Section 3.3.1 and section 12 of the ADR, with the amended sections 6, 6.1, 6.2, 8, 9 and 10. Documentation only. A third independent re-review of those lines is NOT_RUN. NOT_VERIFIED and NOT_RUN items are listed in ADR section 12.

## 5. Review of the response (#810 at `17045006b4463c3db4c41d6124fc0b18273a1558`, finding F5)

OpenAI Codex via ChatGPT Work Mode, independent static documentation review, delivered directly (not personally relayed by the owner; no reviewer tests or runtime endpoint experiments; AI-assisted, HUMAN-UNVERIFIED; no session ID claimed), read the two changed docs against `4688ada4`; GitHub CI had completed successfully. Result: **CHANGES REQUESTED on D1**.

- F5a: section 3.3.1 steps 1 and 2 omit the base tip, contradicting section 8. With the head fixed, `main` can advance from B1 to B2 between the compare and the closing read; the five fields still match and old rows can match the old merge base. Required: bind both reads to the validated `base.sha` (a tip identity distinct from `merge_base_commit`), compare the immutable B1...H inside the bracket, require fresh identical open state, repository pair, ref, tip and head before using rows, add a same-ref advance fixture, keep refusal on uncertainty.
- F5b: the section 6.1 charging sentence omits both `pulls/<n>` reads. Charge both plus up to four, and distinguish 6 spent before a denied seventh from 7 spent if the closing response fails; 7 + 16 x 3 = 55 holds.

Response: the amended section 3.3.1, 6.1, 6.2, 8, 9 and 12 of the ADR (documentation only, same PR). No endpoint call, no cap change, no ADR acceptance, no J or N decision. Re-review of the new head: NOT_RUN.

