# Founder decisions of 2026-12-04 (CIB-29 and campaign)

Durable record of the founder decisions of 2026-12-04, following the convention of `FOUNDER-DECISIONS-2026-12-03*.md` (packets A, B, C). Source: the founder message of 2026-12-04, relayed to the author agents by the campaign coordinator (D1 in the PR G dispatch; D2 to D5 in the coordinator's messages on PR #148, which state that the text is the founder's own message). The file is the repository's durable record of it; the founder message itself is not stored in the repository.

Result vocabulary as in the other packets: PASS, FAIL, BLOCKED, NOT_RUN, DEFERRED, WAIVED, NOT_VERIFIED. Unless a row says otherwise, the founder alone may change or revoke a decision.

## D1. ADR-0010 Option A: one offscreen Python worker construction site

- **Decision:** APPROVED. Authorise exactly ONE identity-bound Python dedicated-worker construction site in the existing offscreen document: `new Worker("/pyWorker.js")` (ADR-0010 decisions 5 and 10, Option A).
- **Scope and limits:** not a general weakening of the `Worker` ban.
- **Conditions (all required):** preserve the exact construction-site and argument validation; exactly one approved shape; separate offscreen, worker, engine and typeshed lint profiles; artifact hash identity; strict reachability boundaries; no arbitrary Worker URLs; no remote code; no additional construction sites; no network; no new manifest permissions; the existing CSP; negative-control and mutation tests.
- **Routing:** Python routing stays OFF (no service-worker routing, no Python analysis claim) until real-browser verification (PR I2) passes. The PR that implements the site must not enable or claim Python support.
- **Not decided here:** browser behaviour, CSP load of the worker and network containment remain NOT_VERIFIED; the default extension CSP gives the worker no network containment and none may be claimed.
- **Who may change it:** founder only (gate and security criteria, packet B10 and C1).

## D2. Network isolation

- **Decision:** investigate enforceable browser-level network isolation beyond static denylist inspection.
- **Scope:** evaluate narrowly scoped CSP and worker-specific isolation where supported. Preserve the legitimate, previously authorized GitHub snapshot acquisition in the service worker.
- **Limits:** do not expand permissions, weaken the CSP or break authorized functionality.
- **Claims:** distinguish enforced security boundaries, static-analysis heuristics, artifact identity checks and observed runtime behavior. Do not claim complete network containment from a finite set of negative tests. Record the evidence and the remaining limitations.
- **Lifecycle:** continue independent implementation meanwhile.

## D3. Scratch branch cleanup and standing safe-cleanup authorization

- **Decision:** the scratch branch `scratch/CIB-29/py_engine_scan` is authorized for safe disposal after verifying ownership, unique commits, PR, worktree and process dependencies, and evidence preservation.
- **Standing authorization:** safe cleanup of equivalent campaign-owned temporary branches, worktrees, logs and build artifacts, after the same checks. Never unrelated user files, branches or work. No repeated approval is needed for verified-safe routine cleanup.
- **Executed 2026-12-04:** branch deleted, tip `d72c879`; all 3 commits were superseded by the merged #137, #143 and #145.

## D4. Native-panel experiment: smoke run diagnosis; at-scale automation NOT APPROVED as proposed

- **Decision:** process and diagnose the results of smoke run 47158233326. Do not treat workflow success as a successful semantic experiment. Investigate selectors, activation, rendering and timing, unsupported navigation, and real GitHub limitations. Use recorded evidence, offline fixtures and small authorized probes. Do not scale an invalid method.
- **At-scale GitHub UI automation: NOT APPROVED as proposed.** No thousands of automated github.com UI queries merely to satisfy the corpus-size target. First establish method validity and compatibility with the current official GitHub terms, acceptable-use policy and limits. Prefer official APIs, existing lawfully collected evidence, offline replay, controlled fixtures and small justified probes.
- **Conditions:** automated website login is prohibited. Respect access restrictions and rate limits. No evasion, identity or IP rotation, or alternate-route retries. Stop immediately on access-denial, rate-limit or challenge signals. Founder authorization does not override GitHub's terms.
- **If no defensible at-scale experiment exists:** document the limitation, update the ADR and Jira, and keep the claim NOT_VERIFIED or DEFERRED.
- **Effect on other work:** this must not block unrelated product work. Preserve the accuracy and security gates.

## D5. Status-message policy

- Do not repeat identical progress messages while a CI run, reviewer, background task or admission condition is unchanged.
- One verified completion-notification mechanism per logical job.
- Execute other independent tasks while waiting.
- Report only on a meaningful state change, new evidence, completion or failure, a genuine blocker, or a required founder decision.
- Reconcile task states and deduplicate waiters.

## D7. CIB-25 Option A: page-observed SHA validation

- **Source:** the founder's answer to an interactive question in the coordinating session, 2026-12-04, relayed by the coordinator. The file is the repository's durable record; the founder message itself is not stored in the repository. D6 (narrow `chrome.runtime.sendMessage` in `lazy.js` for the validated shard request only) is not recorded here: it belongs to the PR that is blocked on it (#153).
- **Decision:** Option A APPROVED, with strict identity guarantees: an optional UNTRUSTED page-observed commit SHA hint; never authoritative; hint plus cached SHA alone is not proof; fail closed; bounded revalidation, dedup, per-tab and aggregate budgets; no polling; handle missing, malformed, forged, mismatched and stale hints; invalidate stale in-flight and cached state; regression and mutation tests (TTL branch update, force push, stale page, forged hint matching stale cache, SPA navigation, concurrent tabs, out-of-order, rate limit, missing hint); update the ADRs, threat model, protocol contracts and CIB-25 criteria; rate-limit-aware management; preserve the branch-resolution cache where safe; verify repository, commit, file and index identity; preserve latency, memory, bundle and security properties.
- **Release gate:** wrong-commit navigation stays strictly release-blocking. No waiver.
- **Design default (not founder-decided):** H != T (hint differs from the fresh branch tip) refuses with `stale`.
- **OPEN founder items (not decided):** (1) navigation on stale branch pages (H != T): default refuse with `stale`, confirmation or alternative open. (2) Conditional on the PR 6 real-Chrome spike: if the embedded data is stale after soft navigation, accept fail-closed (default) or authorize an additional DOM source or permalink flow.
- **Design:** `docs/discovery/adr/0013-displayed-snapshot-identity.md` (PROPOSED). Nothing is implemented; all behaviour is NOT_VERIFIED.
- **Who may change it:** founder only.
