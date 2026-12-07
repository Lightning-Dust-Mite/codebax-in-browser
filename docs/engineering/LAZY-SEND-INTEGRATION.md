# Lazy chunk shard send: remaining integration task (CIB-27)

Update 2026-12-08: the containment ended. Steps 1, 2 and the wiring part of step 3 landed in PR #247 and PR #243 (2026-12-06); step 3's narrowing of `RuntimePort.sendMessage` to `ShardRequest` did NOT (the port still takes `unknown`); steps 4 and 5 are recorded in `docs/discovery/adr/0009-true-lazy-delivery.md` (note of 2026-12-08), `docs/discovery/security-review-CIB-77-runtime-messaging.md` and `docs/engineering/RUNTIME-MESSAGING-ROUNDTRIP-CIB-77.md`. The text below is the original task list, kept for history.

Status as of 2026-12-04: **contained**. The lazy chunk (`lazy.js`) has no extension messaging; every shard request is `unavailable`, so Go to Definition is refused and never answered wrongly. The shard client, transport validation and tests are in place and unchanged. See ADR-0009, addendum "Containment 2026-12-04".

Remaining work, in order:

1. Operator edit of `apps/extension/src/gates/manifest-lint.ts` (`lintChunk`): allow exactly one `chrome.runtime.sendMessage(<identifier>)` call, run the general extension-API check on the source with that text removed, error on more than one such call.
2. Matching negative controls and mutation tests in `apps/extension/src/gates/chunk-gate.test.ts`.
3. Narrow `RuntimePort.sendMessage` to `ShardRequest` in `src/lazy/transport.ts`; replace the stub in `src/lazy/boot.ts` with the one approved call; update `src/lazy/boot.test.ts` and relax `src/lazy/containment.test.ts` for that one call.
4. ADR-0009 T-L3, the threat model and the founder record (D6) updated in the same change.
5. Real-Chrome verification in a separate harness PR; independent security review on the exact head.

Owner and trigger: the operator who can edit `manifest-lint.ts`; trigger is that edit landing. Until then `lazy.js` must contain no `chrome.`, `browser.` or `.runtime` reference (`containment.test.ts` and the built gate enforce this).
