# ADR-0022: Optional native companion and authenticated browser bridge: architecture options and threat model (status: PROPOSED, CIB-46; docs only, no code)

Status: PROPOSED. An independent security review (ticket acceptance 6) precedes ACCEPTED. A review of an earlier revision is recorded (`docs/discovery/security-review-CIB-46-native-companion.md`, PASS as PROPOSED, against `5c2528f5`); no review of the current text has been run (see 10.1). Entry criterion 4 (ticket acceptance 4) is NOT_VERIFIED in full and only partly evidenced (section 3). Nothing here is implemented, built or run. Several decisions change a permission, a trust boundary or the distribution model and belong to the founder; they are listed in section 9 and are not decided here.

Base: `origin/mvp-2.0` at `b152d6ee` (merge of PR #473, which synced `mvp-2.0` to `mvp-1.1@03601c15`). Every `file:line` was read at that commit. Paths are repository-relative.
Evidence classes: SRC (read from this repository), DOC (a repository document), JIRA (read-only read on 2026-12-10), WEB-RECALLED (a browser or OS platform fact stated from general knowledge and NOT re-fetched or exercised in this slice, so NOT_VERIFIED until a primary-source citation with access date is added), NOT_RUN (nothing executed).
Numbering: `0021` is the highest id under `docs/discovery/adr/` at this base. `0022` was reserved for this ticket by the dev-ahead survey of 2026-12-10 (`0023` and `0024` are reserved there for other tickets). If another ADR merges `0022` first, this one is renumbered in its own PR. The website ADR index (`apps/website/site-content/docs/adr/index.md`) is not edited here (one-document scope).

Authority and inputs:
- Jira CIB-46 (parent CIB-9; description read in full 2026-12-10, Fix Version only in description text, live `fixVersions` empty); downstream CIB-47 (implementation), CIB-48 (SCIP and benchmark), CIB-115 (cross-browser bridge interop), CIB-123 (analyzer supply chain). All To Do.
- Founder dev-ahead authorization of 2026-12-10 (relayed in the task brief; no durable record cited here). `READY_FOR_RELEASE` is false. This ADR is not a release claim.
- `docs/engineering/VERSION-DAG.md` section 6 (development entry versus release entry, item 4: "2.0: CIB-46 criterion (4), MVP1 gates and CIB-20 results show where the browser path falls short").
- ADR-0002, ADR-0008 (PROPOSED; section 6 provider seam), ADR-0021 (PROPOSED), `docs/discovery/threat-model-draft.md`, `docs/engineering/SNAPSHOT-CAPS.md`, `docs/engineering/DATA-RETENTION.md`.

## 1. Context and the ticket

CIB-46 outcome (verbatim): "an accepted ADR and threat model for an optional free native companion (Rust CLI/daemon) that indexes large repos locally and answers the extension over an authenticated bridge." Acceptance (verbatim summary of the six items):
1. Options compared with evidence (Native Messaging vs localhost HTTP with per-install secret vs none). The chosen bridge authenticates the extension origin and the user, rejects other local callers and DNS rebinding, binds loopback only, has no idle network traffic to our service and no telemetry.
2. Resource budgets (CPU, RAM, disk), cancellation and OS-level limits specified.
3. Native code never executes repository code; safe extraction and bounded resources.
4. Entry criterion: the MVP1 gates and the CIB-20 browser results show where the browser path falls short (evidence-gated, not assumed).
5. Idle browser footprint must not grow versus MVP1.1.
6. Independent security review; founder decision only if privacy or data guarantees or distribution change.

What exists today (SRC):
- The extension has exactly one permission and one host permission: `permissions: ["offscreen"]`, `host_permissions: ["https://codeload.github.com/*"]` (`apps/extension/wxt.config.ts:22-23`, founder decision 2026-12-03, ADR-0002). The protected manifest lint pins both (`apps/extension/src/gates/manifest-lint.ts:95-96`). The extension-page CSP is exactly `default-src 'none'; script-src 'self'; object-src 'self'; connect-src https://codeload.github.com https://api.github.com` (`apps/extension/src/gates/extensionPagesCsp.ts:13`), and a gate test rejects a localhost host in `connect-src` (`apps/extension/src/gates/gates.test.ts:52`).
- Analysis runs only in an extension offscreen document or worker with no network; one heavy job per machine; cancel acknowledgement at most 250 ms (`docs/discovery/adr/0002-runtime-topology.md:14`).
- Sender validation for runtime messages accepts only this extension's top-frame content script on `https://github.com` (`apps/extension/src/messages.ts:228-233`).
- The browser path is bounded by caps that make large repositories `partial`: for example 64,000,000 compressed bytes, 268,435,456 inflated bytes, 134,217,728 kept bytes, 100,000 tar entries, 4 MiB per file, 300,000 ms index build (`docs/engineering/SNAPSHOT-CAPS.md`, table rows `DEFAULT_MAX_COMPRESSED`, `maxOutputBytes`, `maxKeptBytes`, `maxEntries`, `maxFileBytes`, `indexBuildMillis`). That document records every cap as NOT_VERIFIED on real repositories.
- ADR-0008 section 6 defines the provider seam `type ProviderId = "local-ondemand" | "prebuilt-import" | "personal-remote"` (`docs/discovery/adr/0008-*.md:244`) and states that a provider C ("personal remote engine") needs a new host permission and separate authorization. ADR-0008 is PROPOSED. A native companion is not a member of that union; section 7 below states the consequence.
- The roadmap documents already say a native companion changes the trust and privacy model and is deferred beyond MVP 1.x (`docs/discovery/language-support-policy.md:191`, decision N6, "Deferred").
- Scope (review finding D3): the ticket says the companion "indexes large repos locally". In this ADR that means large GitHub repositories whose snapshot bytes the extension hands to the companion. Local checkouts and any user-selected filesystem path are **out of scope** for the bridge: section 5.2 already requires that the host accepts no filesystem path, and supporting a local checkout would reverse that and would be a separate decision and threat model. Throughput of 100 MB or more of snapshot bytes over stdio is NOT_VERIFIED.

## 2. Assets, actors, trust boundaries

Assets: (A1) the user's repository source while in companion memory or on disk; (A2) the derived index in the companion disk cache; (A3) any credential, if the companion ever holds one (none is proposed, see D4); (A4) the user's machine resources; (A5) the extension's own approved-limits guarantees (permissions, CSP, no telemetry).

Actors and boundaries: host page script (untrusted, cannot reach a native host directly); the extension (content script, service worker, offscreen document); the browser; the companion process (new trust boundary, runs as the user, outside the browser sandbox); other local processes of the same user (a boundary the bridge cannot fully defend, section 5); other local users; remote attackers (reach the companion only through a listening socket or through attacker-controlled repository content); the repository being indexed (untrusted content).

## 3. Entry criterion (4) and criterion (5): what the evidence does and does not show

### 3.1 Criterion 4: status NOT_VERIFIED (partial evidence exists)

The criterion requires evidence that "the MVP1 gates and the CIB-20 browser results show where the browser path falls short". Honest status:

- The CIB-20 V2 evidence now exists on this base under `docs/engineering/evidence/CIB-20/`: `v2-product-path-session-2026-12-09/`, `v2-product-path-control-replicate-2026-12-10/`, `v2-product-path-idle-arm-2026-12-10/`, `v2-product-path-replicates-2026-12-10/`, plus `v2-mvp10-head-2026-12-09/` and `v2-matched-control-2026-12-09/`. It measures whole-browser-process-tree memory over 100 navigations of a product-path session, not indexing capacity on large repositories. It therefore does **not** show where the browser path falls short for a 100k or 1M line repository, which is the question the native companion answers. No document read for this slice measures that (the caps above are NOT_VERIFIED on real repositories, `SNAPSHOT-CAPS.md` header).
- What the V2 data does show, descriptively and only as ranges because n = 2 per arm (`v2-product-path-replicates-2026-12-10/README.md`, "Honest reading"): the extension-active arms grew by +20.9 and +24.6 MB (per-kind total) and failed the initial 10 MB head/tail rule in `growth.json` (net +18.7 and +15.6 MB), while the no-extension control (+4.6, +10.1) and the extension-idle arm (+8.7, +10.3) did not. The control's own spread is as large as the idle-minus-control gap. The growth is consistent with indexing activity, but **attribution to the product's indexing path versus the harness is NOT_VERIFIED**, the parameters are initial and not final-ratified, the independent statistician review (founder item C6) is not done, and the extension process itself is absent at nearly every baseline so its own footprint is unmeasured.
- Consequence: this ADR does not claim the browser path falls short. A browser memory FAIL that is attributed to indexing would be an argument for moving work out of the browser, but that attribution does not exist yet, and a memory-growth FAIL is not the same as a capacity shortfall on large repositories.
- Named evidence request (not run): (E1) a measured run of the existing browser path on a labelled set of real repositories at about 10k, 100k and 1M lines, reporting how many fall to `partial` under the current caps, with host provenance, as tier-2 data committed raw; (E2) the attribution control for CIB-20 (attribution NOT_VERIFIED above). Until E1 is available the evidence-gated entry stays NOT_VERIFIED and CIB-47 (implementation) must not start (the dev-ahead survey reaches the same reading: ADR and threat model as PROPOSED may proceed, implementation may not).

### 3.2 Criterion 5: idle footprint, stated as a gate, not a result

Gate for CIB-49 (version acceptance 2.0), proposed: with the companion installed but unused, and with it absent, the extension's idle browser footprint must be no larger than the MVP1.1 baseline on the same harness. The only idle baselines that exist are the n = 2 ranges above (idle arm +3.7 and +5.3 MB net in `growth.json`; +8.7 and +10.3 MB per-kind total). They are descriptive, cannot support a threshold, and the harness commit differs across arms (`v2-product-path-replicates-2026-12-10/README.md`, "Provenance and perturbations"). The numeric bound, the method and who sets it are decision D6. The design obligations that follow from the gate: no companion code in any extension bundle that loads on a page; the bridge code lives behind the existing lazy boundary; the companion process is never started by page load.

## 4. Options compared

Platform facts below are WEB-RECALLED (not re-fetched in this slice) and must be replaced by primary-source citations with access dates before ACCEPTED (action V1, section 10).

| Option | Mechanism | Caller authentication | Idle cost | Manifest and gate impact (SRC) | Main risks |
|---|---|---|---|---|---|
| N0. No companion (status quo) | Browser path only | Not applicable | None | None | Large repositories stay `partial`; entry criterion 4 may show this is acceptable. |
| N1. Native Messaging | Extension calls `runtime.connectNative` or `sendNativeMessage`; the browser starts the registered host binary and talks to it over stdin and stdout with length-prefixed JSON. The host is described by a per-user manifest file naming the binary path and the allowed extension origin (Chromium `allowed_origins`; Firefox `allowed_extensions`). WEB-RECALLED | The browser enforces which extension may start the host. The host receives the caller origin as an argument but any local process of the same user can also exec the binary and speak the protocol, so the origin argument is not cryptographic proof. Section 5. | No listening socket; no process while no connection exists (on-demand model). A resident daemon would need another channel (section 5.4). | Needs the `nativeMessaging` permission: `ALLOWED_PERMISSIONS` is exactly `["offscreen"]` (`manifest-lint.ts:95`) and `gates.test.ts` rejects extra permissions, so this is a protected-gate edit and a change to a founder-approved limit (ADR-0002, 2026-12-03). CSP and host permissions are unchanged. | Per-user registration step (file in a browser-specific directory; Windows registry entry), per browser and per OS; Safari differs (CIB-115). Message-size limits (WEB-RECALLED: host-to-browser about 1 MB per message, browser-to-host a much larger limit; exact values unverified). Service-worker lifetime interplay is NOT_VERIFIED. |
| N2. Loopback HTTP with per-install secret | Companion listens on `127.0.0.1` (never `0.0.0.0`) on a chosen port; extension `fetch`es it with a secret header. | The per-install secret, generated at install, stored by the extension and companion, checked in constant time; `Host` header allowlist and `Origin` check to defeat DNS rebinding; reject unknown `Origin`. | A listening socket exists whenever the daemon runs; port is discoverable by any local process. | Needs a host permission or CSP `connect-src` for the loopback origin: the CSP is exactly pinned (`extensionPagesCsp.ts:13`) and a gate test rejects a localhost host (`gates.test.ts:52`); both protected. A stored secret also needs storage (`storage` permission is rejected by `gates.test.ts` as an extra permission, `gates.test.ts:109`) or the options page. Private Network Access and mixed-content rules for `fetch` to loopback from an extension page: NOT_VERIFIED. | Secret theft by any same-user process that can read the extension profile or the companion config; port squatting; DNS rebinding if the `Host` check is wrong; CSRF from web pages if CORS is permissive. |
| N3. Loopback HTTP without secret | As N2 minus the secret | None. Any local process and any web page that can reach loopback and satisfy CORS can call it. | As N2 | As N2 | Fails ticket acceptance 1 ("authenticates... rejects other local callers/DNS rebinding"). **Rejected** by the ticket itself. |

Proposed leaning (a proposal, not a decision; requires the section 9 decisions D1 and D2): **N1 on-demand**, because it has no listening socket (so DNS rebinding and port squatting do not exist as classes), the browser restricts which extension may launch the host, and an idle machine pays nothing. Its costs are the new permission (D1), per-OS and per-browser registration (D2), and Safari being a different mechanism (CIB-115). N2 is the fallback if D1 is refused, and then the CSP and secret-storage gate edits become their own Level 2 request. N0 remains the default until criterion 4 is evidenced.

### 4.1 Permission route: `optional_permissions` and update behaviour (review finding D1)

The options above did not consider requesting `nativeMessaging` through `optional_permissions` instead of `permissions`. That route is currently closed by the gate: `manifest-lint.ts:361` fails the build on any `optional_permissions` value (empty or not), and `gates.test.ts:165-166` pins that rejection (the CIB-32 hardening addendum, `docs/discovery/adr/0002-addendum-offscreen-permissions.md`). Taking it needs its own gate edit and its own Level 2 request, in addition to the `nativeMessaging` delta of D1; it is not decided here.

A permission added in a new version may disable the extension on update until the user re-accepts the new permission (WEB-RECALLED, NOT_VERIFIED, to be cited under V1). If that holds, adding `nativeMessaging` to `permissions` turns every existing user's update into a warning-and-re-accept event, and the optional route exists to avoid it. The user-facing cost of each route is therefore part of D1.

### 4.2 N2 fallback is under-specified (review finding N2)

The N2 fallback as written does not yet have a workable place for the per-install secret. The `storage` permission is rejected by the gate (`gates.test.ts:109`, extra permission), so the extension has no approved way to persist the secret; "or the options page" does not supply one. Private Network Access and mixed-content behaviour for an extension page calling loopback are also NOT_VERIFIED. Until both are resolved, N2 is a named fallback only, and not a feasible alternative to N1 on current evidence. Resolving secret storage would need another permission or gate decision at Level 2.

## 5. Bridge design (proposed requirements for N1; CIB-47 implements, CIB-115 ports)

### 5.1 Authentication

1. Extension origin: the host manifest lists exactly the one released extension id (Chromium `allowed_origins`) or id (Firefox `allowed_extensions`). No wildcard. The host additionally checks the origin argument the browser passes and refuses any other value, as a defence against misregistration, not as a security boundary.
   Pinning (review finding D2): the extension id that `allowed_origins` and `allowed_extensions` name must be stable across the store build, development builds and unpacked builds, or the host refuses the very builds being tested. The ADR does not yet say how the id is pinned (for example a fixed manifest `key`) or how store, dev and unpacked ids are told apart in the host manifest. That is part of D2 and is not decided here.
2. User: the host runs as the invoking OS user, with no setuid, no elevation and no system-wide registration; manifest and binary live in per-user directories. "Authenticates the user" means: same OS user as the browser profile. The host rejects a start when its own effective user differs from the owner of its cache directory.
3. Per-session handshake: a fresh random nonce chosen by the host and echoed by the extension in a version and capability hello; mismatch ends the session. This detects protocol confusion and stale registrations; it is not claimed to stop a same-user attacker (5.2).
4. Version negotiation: a monotonically increasing protocol version; mismatch returns a typed `refused` and the extension falls back to the browser path (CIB-115 "graceful fallback").

### 5.2 What the bridge cannot defend (stated plainly)

Any process running as the same OS user can exec the host binary and speak stdio, can overwrite the per-user host manifest to point at another binary, and can read the companion cache directory. A compromised same-user process is already able to read the user's source. The design therefore (a) does not claim the bridge defends against a same-user attacker, (b) limits what a forged caller can obtain: the host accepts no filesystem path from the bridge, reads nothing outside its own cache directory and the snapshot bytes handed to it, and has no operation that returns other files, environment or process information, and (c) records the residual risk for the independent review (section 8, N-T2, N-T3).

### 5.3 Data and network rules (proposed)

- No idle network traffic to our service; no telemetry, analytics, crash upload or update check that phones home. There is no service of ours to contact in this design (managed SaaS is PARKED and out of scope, ADR-0008 section 6).
- Who performs the snapshot download is decision D4. Proposed default: the extension remains the only network client and passes snapshot bytes to the companion, so the companion needs no network permission, no credential and no knowledge of ADR-0021. If the companion downloads itself (needed for resumable multi-hundred-MB fetches, CIB-47 "resumable snapshots"), it needs an egress allowlist of the same two GitHub hosts as the CSP, no credential in this version, and the same caps as `SNAPSHOT-CAPS.md`.
- Bridge responses are typed results bound to the snapshot key (repository id, commit SHA, config fingerprint, analyzer id and version, schema version), checked exactly as ADR-0008 section 6 invariant 3 requires: a mismatch is `stale`, never served. The companion is a provider the user enabled for that repository; it is never selected silently when local indexing fails and never the only path (invariants 1 and 2 of that section). This requires amending ADR-0008's `ProviderId` union (a PROPOSED document), tracked as follow-up F1.
- Frame discipline: a maximum frame length checked before allocation; unknown message types are refused; a request id per message; no unbounded streaming in one frame.

### 5.4 Process model

On-demand host process (started by the browser, exits when the port closes) versus a resident daemon (started by the user or the OS, then reached by N2 or by a local socket). The ticket says "CLI/daemon". An on-demand host cannot keep a warm in-memory index across sessions but can keep a disk cache; a resident daemon can, at the price of an always-present process and listening channel. Decision D3. The proposed leaning is on-demand, with the disk cache providing resumability.

## 6. Resource budgets, cancellation and OS limits (acceptance 2)

Numeric budgets cannot be set responsibly before CIB-47 measures them (CIB-47 acceptance 1 requires 10k, 100k and 1M line fixtures with host provenance and "no universal promise"). This ADR therefore specifies the mechanisms and the knobs and leaves the numbers explicitly DEFERRED to CIB-47 and the section 9 decision D5.

| Resource | Mechanism required | Number |
|---|---|---|
| CPU | A configured maximum worker thread count (default no more than the number of logical cores minus one, at least one); one heavy job at a time per machine, consistent with ADR-0002 (`0002-runtime-topology.md:14`); lower scheduling priority for the indexing threads (OS nice or equivalent). | DEFERRED (CIB-47 measurement) |
| RAM | A hard ceiling enforced by the process (allocation accounting in the indexer, aborting the job with a typed `resource-bound` refusal) plus an OS limit where the OS supports it. | DEFERRED |
| Disk | A configured cache size cap with least-recently-used eviction, a per-snapshot cap, and a free-space floor below which the companion refuses to write. | DEFERRED |
| Wall time | A per-phase budget like the browser phase budgets (`SNAPSHOT-CAPS.md`, phase budgets section). | DEFERRED |
| Network (only if D4 chooses companion download) | Egress allowlist, per-job byte cap, timeouts. | Reuse of the `SNAPSHOT-CAPS.md` values is a proposal, NOT_VERIFIED |
| Cancellation | The same acknowledgement bound as the browser path: cancel acknowledged within 250 ms (`0002-runtime-topology.md:14`); cooperative cancel points in every phase; kill at any point leaves no partial index served as complete (CIB-47 acceptance 2). | 250 ms is an existing browser value; its achievability in the companion is NOT_VERIFIED |
| OS-level limits | Linux: a cgroup or `setrlimit`; macOS: `setrlimit` (enforcement of memory limits is weak, WEB-RECALLED, NOT_VERIFIED); Windows: a Job Object. A failure to apply an OS limit must be a typed refusal, not a silent continue. | NOT_VERIFIED per OS |

## 7. Repository code is never executed; safe extraction (acceptance 3)

Requirements for CIB-47 and CIB-123 to meet and test (all NOT_RUN here):
- The companion parses source and archives as data only. It never runs a build, a package install hook, a procedural macro, a compiler plugin, a Gradle, Maven or MSBuild task, a test, or any project script, and never spawns a process with repository content in argv or environment. If accurate analysis of a language would need that, the language is unsupported or reduced in the companion (CIB-123 states the same rule).
- Archive extraction reuses the browser's policy as a floor: bounded decompressed size and ratio, entry count, per-file size, path depth and length, and time (`SNAPSHOT-CAPS.md`). It must additionally reject, as native extraction has dangers the browser sandbox hides: absolute paths, `..` segments, symlinks and hardlinks (do not create them at all), device and fifo entries, and path collisions on case-insensitive file systems; extraction is into a fresh private directory created with owner-only permissions and never follows an existing link.
- Memory-safe implementation language with an `unsafe` deny-list, a dependency licence and vulnerability scan, and pinned dependencies are CIB-47 acceptance 4 and CIB-123; adding Rust crates is a new-dependency approval request and is not made here.

## 8. Threat model

Status: PROPOSED and unreviewed. "Verification" entries are future tests; all are NOT_RUN. Identifiers use the prefix N-T to avoid collision with `threat-model-draft.md` T1 to T11.

| Id | Threat | Asset | Proposed mitigation | Verification (future, NOT_RUN) |
|---|---|---|---|---|
| N-T1 | A web page or another extension tries to reach the companion | A1, A2 | N1: only the registered extension id can launch the host; a web page cannot use native messaging. N2/N3: a page can attempt `fetch` to loopback, so the secret and `Origin` checks are mandatory (N3 rejected). | Negative test: a request with a wrong or absent origin and with a wrong secret is refused (N2); a second extension id fails to connect (N1). |
| N-T2 | A same-user local process execs the host and speaks the protocol (forged caller) | A1, A2 | Cannot be prevented by the bridge (section 5.2). Limit the operations: no path arguments, no reads outside the cache, snapshot-scoped results only. | Negative test: no request type returns bytes outside the cache or snapshot; fuzz the frame parser. Independent review decides whether this residual risk is acceptable. |
| N-T3 | A same-user process rewrites the per-user host manifest or replaces the binary | A1, A5 | Out of scope for the bridge (same-user compromise). Installer verifies a signature or published digest; the extension shows the companion version and digest in the UI. Distribution and signing: D2. | Installer test of digest mismatch; NOT_RUN. |
| N-T4 | DNS rebinding or browser-to-loopback attack (N2 only) | A1, A2 | Bind `127.0.0.1` only; reject any `Host` other than the literal loopback address and port; reject any `Origin` other than the extension origin; no permissive CORS. Not applicable to N1. | Negative test with a rebinding host name and a foreign `Origin`. |
| N-T5 | Malicious archive: traversal, symlink, bomb, collisions | A1, A4 | Section 7. | Fixture archives for each class, in the CIB-47 test suite. |
| N-T6 | Repository content makes the analyzer execute code | A1, A5 | Section 7: no build scripts, hooks, macros, plugins or build-tool tasks. | Fixtures containing build scripts and hooks that would create a marker file if run; the marker must not appear. Overlaps CIB-123. |
| N-T7 | Resource exhaustion by a large or hostile repository, or by a runaway cache | A4 | Section 6 limits; typed `resource-bound` refusal; cancel. | Fixtures at and over each limit; kill at every phase. |
| N-T8 | Cache contamination, poisoning or cross-account leakage | A2 | Cache key includes repository id and commit SHA and is account-bound if private repositories are ever supported (ADR-0021 B1 is a separate decision); every cached shard carries a digest and is verified before use; a mismatch is `stale` and is never served. | Cache poisoning test: a modified shard is refused. |
| N-T9 | Exfiltration, telemetry, update checks, crash upload | A1, A5 | No network by default; if D4 allows download, a two-host allowlist; no analytics; no auto-update. | Network-capture test with the companion running a full job (same technique as `threat-model-draft.md` T1). |
| N-T10 | Oversized or malformed frame, protocol confusion, replay across sessions | A4 | Frame length bound checked before allocation; typed refusals; session nonce; request ids. | Fuzz and boundary tests. |
| N-T11 | Privilege escalation through installer or host | A4 | No setuid, no admin, no service registration requiring elevation; per-user paths only. | Installer review. |
| N-T12 | Supply chain of the companion binary and its crates | A5 | Pinned and hashed dependencies, licence and vulnerability scan, reproducible build, release digest. Owned by CIB-123. | CIB-123. |
| N-T13 | Wrong-commit or stale answer served as current | A2 | Results bound to the snapshot key, exact match, `stale` otherwise (ADR-0008 section 6). | Contract tests of CIB-47 acceptance 3. |
| N-T14 | Companion forced on users or silently used | A5 | Optional, off by default, per-repository opt-in by the user; the browser path is unchanged and complete without it; no mandatory native or cloud mode (CIB-115). | UI and settings tests. |

## 9. Founder decision list (options, recommendation; none is decided here)

| Id | Decision | Level (per `decision-delegation`) | Options | Recommendation |
|---|---|---|---|---|
| D1 | Add the `nativeMessaging` permission to the manifest (N1), or add a loopback `connect-src` and secret storage (N2) | Level 2: approved-limits change (ADR-0002, 2026-12-03) and protected-gate edit (`manifest-lint.ts:95`, `gates.test.ts`) | N1 / N2 / neither (N0) | N0 until criterion 4 is evidenced; then N1. |
| D2 | Distribution and registration of the native binary: who builds, signs and hosts it, for which OS and browsers, installer form, notarization or signing cost, and whether a store listing statement ("requests native messaging") is acceptable | Level 2: distribution change (ticket acceptance 6), possible new spend | Not decided; options need a cost and effort estimate, which is NOT_VERIFIED | Defer until D1. |
| D3 | On-demand host process or resident daemon | Level 1 architecture if N1; Level 2 if it adds a listening socket | On-demand / daemon | On-demand. |
| D4 | Who downloads the snapshot: extension only, or companion as well | Level 2 if the companion gets network access or a credential (privacy and data guarantee) | Extension passes bytes / companion fetches from the two GitHub hosts / companion fetches with a credential | Extension passes bytes; no credential. |
| D5 | Numeric resource budgets and the 250 ms cancel bound for the companion | Level 1 once measured by CIB-47; raised if the budgets exceed an approved limit | Set from CIB-47 measurements | Measure first. |
| D6 | The idle-footprint gate for CIB-49: numeric bound, method and baseline | Level 2 for an acceptance-criterion change; depends on the independent statistician review (founder item C6) and on a baseline that is not n = 2 | Not decided | Use the replicated, reviewed method. |
| D7 | What counts as "the browser path falls short" for criterion 4, and who judges it | Level 2: a core acceptance criterion; never relaxed to obtain a green result | Evidence request E1 and E2, or a stated waiver | Run E1. |
| D8 | Rust toolchain and crates for CIB-47 | New-dependency approval (global policy), not a product decision | Approve at CIB-47 start | Ask at CIB-47. |

Level 0 and 1 (routine, not for the founder): the wire format details, the message type names, the cache layout, the test design.

### 9.1 Additions to D2 (review finding D2)

The review found that D2 omits the following. Each is listed, none is decided:
- Update channel: how a new companion binary reaches the user, who signs it, and an explicit ban on silent auto-update (consistent with N-T9, no update check that phones home).
- Chrome Web Store policy, one clause to be checked against the primary source (WEB-RECALLED, NOT_VERIFIED; V1 must cover): extra review for a native-messaging extension, the user-visible permission warning, disclosure of the native component, and the single-purpose requirement.
- The pin or distribution story for the host manifest `allowed_origins` extension id across store, development and unpacked builds (section 5.1 item 1).

## 10. Ticket acceptance status for this slice and follow-ups

| Acceptance | Status | Note |
|---|---|---|
| 1 Options compared with evidence; bridge authenticates origin and user, rejects other callers and DNS rebinding, loopback only, no idle traffic, no telemetry | PARTIAL | Options and a proposed leaning are written; platform facts are WEB-RECALLED and NOT_VERIFIED (V1); the choice depends on D1; same-user residual risk stated. |
| 2 Resource budgets, cancellation, OS limits | PARTIAL | Mechanisms specified; numbers DEFERRED to CIB-47 and D5; OS enforcement NOT_VERIFIED. |
| 3 Never executes repository code; safe extraction; bounded resources | WRITTEN as requirements | Not implemented, not tested (NOT_RUN). |
| 4 Entry criterion | NOT_VERIFIED | Section 3.1; evidence requests E1 and E2; no PASS claimed. |
| 5 Idle footprint not above MVP1.1 | Stated as a gate for CIB-49 | No measurement here; the only baselines are descriptive n = 2 ranges; threshold is D6. |
| 6 Independent security review | NOT_RUN for this revision (earlier revision reviewed, see 10.1); required before ACCEPTED | The ticket cannot close on this document. |

Follow-ups: V1 replace WEB-RECALLED platform facts with primary-source citations (Chrome native messaging, Firefox native messaging, Safari app-extension messaging, Windows registry and macOS and Linux manifest locations, message-size limits, Private Network Access for loopback) with access dates. F1 amend ADR-0008 `ProviderId` and provider invariants for a native provider. F2 negative tests of section 8 (CIB-47, CIB-115, CIB-123). F3 evidence requests E1 and E2.

## 10.1 Review response (CIB-46 package 6)

Source: the recorded independent review, `docs/discovery/security-review-CIB-46-native-companion.md`, written 2026-12-10 against reviewed commit `5c2528f5` (verdict PASS as a PROPOSED design record, blocking=0, AI-advisory identity). That record is a scribe's durable copy; this section did not re-run the review. The finding ids D1, D2, D3 and N2 below are the review's own and are not the decision ids D1 to D8 of section 9, which they sometimes touch.

| Review finding | Change in this ADR | Where |
|---|---|---|
| D1: `optional_permissions` not considered; a permission increase disables the extension on update | Added the lint-rejected route and the update risk, marked WEB-RECALLED | 4.1 |
| D2: update channel, store-policy clauses and `allowed_origins` id pin missing | Added the three omissions as listed, undecided items | 5.1 item 1, 9.1 |
| D3: local checkouts should be stated out of scope | Added a scope statement | 1 |
| N2: fallback secret storage not possible under the `storage` lint rejection | Stated N2 as fallback only, not feasible as written | 4.2 |

The recorded findings match the summary this change was requested from. Two points of wording follow the record: the record says the N2 fallback is "under-specified" and that secret storage "is not possible given the `storage` permission is lint-rejected", and it flags Private Network Access as NOT_VERIFIED; the text above says the same and no more. The other findings of the record (D4, D5, D8, N1, sandboxing, extraction, telemetry, failure modes, F1) are not blocking and are not changed here.

What this does not do:
- Decisions D1, D2, D6 and D7 of section 9 stay with the owner (decision J). Nothing here decides or recommends a change to them.
- ADR-0022 stays PROPOSED. Acceptance is NOT_RUN.
- An independent re-review of this revised text is NOT_RUN. The status line and section 10 row 6 still read that a review has not been run; the recorded review of `5c2528f5` exists but predates these edits and is not a review of them.
- Every platform fact added here is WEB-RECALLED and NOT_VERIFIED. No test, build or measurement was run.

## 11. Consequences

If ACCEPTED with N0 as default, nothing changes in the product until criterion 4 is evidenced. If N1 is approved later, this ADR's section 8 becomes the requirement list for CIB-47, the manifest, `manifest-lint.ts`, `gates.test.ts`, `docs/discovery/threat-model-draft.md`, `DATA-RETENTION.md` and the website security and privacy page must change in the same release, and CIB-115 verifies each browser and OS combination. This document changes no code, test, dependency, manifest, CSP or protected path.
