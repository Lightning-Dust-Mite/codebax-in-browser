# ADR-0025: Optional managed-cloud index provider for the OSS client (status: PROPOSED; docs only, no code; founder decision F1 of 2026-12-25)

Status: PROPOSED. An independent security and privacy review precedes ACCEPTED. Nothing here is implemented, built, published or run in a browser; no live permission is granted and nothing is deployed.

Base: `origin/mvp-1.1` at `37e3aa6a`. Paths are repository-relative. Evidence classes: SRC (read from this repository), DOC (a repository document), DECISION (a recorded founder decision), NOT_VERIFIED (not exercised).

Numbering: `0022` (native companion), `0023` (PR diff mapping) and `0024` (GitLab adapter) already exist on `mvp-2.0`, `mvp-2.1` and `mvp-3.0`, and `0021` is the highest on `mvp-1.1`; this ADR takes `0025`. If another ADR merges `0025` first, this one is renumbered in its own PR.

## 1. Authority and what this supersedes

- DECISION F1 (founder, 2026-12-25; recorded in `.claude/dispatch/continuation-directive.md`, section "Founder standing rule and decisions (2026-12-25...)"): approve OSS client design and implementation of an optional SaaS provider that is off by default, opt-in per repository, uses a minimum optional host, and leaves the OSS product fully working offline. Cloud owns the server side; the extension side is owned here. No live grants, no publication.
- This ADR supersedes ONLY these parked constraints, and only as far as the decision below needs:
  1. `docs/discovery/adr/0008-browser-adapters-and-index-providers.md` section 6 row D ("PARKED and UNAUTHORIZED ... not a `ProviderId`"): provider D becomes a designed, off-by-default provider here. The other four constraints in that row (explicit opt-in, no silent upload, no silent switch to cloud when local fails, free local path unchanged) are kept and tightened below.
  2. The non-goals of the same ADR (section 7): "No `optional_host_permissions`" and "D is not even designed". They are lifted for exactly one optional host, not for anything else.
  3. `docs/discovery/FOUNDER-DECISIONS-2026-12-04.md` P2-8 "Managed cloud SaaS remains parked": superseded by DECISION F1 for the client side.
- NOT changed: ADR-0021 (private repositories: no GitHub credential in the extension). The cloud provider does not add a GitHub credential to the client; GitHub App access is linked on the server side (Cloud ADR 0004, PROPOSED in its own repository). The published promises "never asks for a GitHub token" (`apps/website/site-content/docs/security-and-privacy.md`) stay true.

## 2. Context (SRC)

- The manifest permits one network host: `host_permissions` is exactly `["https://codeload.github.com/*"]` and `permissions` is exactly `["offscreen"]` (`apps/extension/src/gates/manifest-lint.ts:95-96`); the lint rejects any `optional_host_permissions` ("not allowed yet", `manifest-lint.ts:362`).
- The provider seam exists as a design (`ProviderId = "local-ondemand" | "prebuilt-import" | "personal-remote"`, ADR-0008 section 6). Every result is bound to an immutable snapshot key and checked with `checkShard`; the content script cannot tell which provider produced a shard.
- The extension has no telemetry and persists only index data, never raw source (`docs/engineering/DATA-RETENTION.md`).

## 3. Decision

1. **A new provider id `managed-cloud`** joins `ProviderId`. Its default status is `disabled-by-policy`. Without an explicit opt-in the provider is never constructed, never loaded and never reachable (its code lives in its own lazy chunk behind the ADR-0020 bundle-isolation boundary, not in the bootstrap or content script).
2. **Per-repository opt-in.** The user enables it for one repository at a time, on the options page, with a user gesture. The setting is `chrome.storage.local` state keyed by host and repository id. There is no global "enable cloud" switch and no org-wide default.
3. **One optional host.** The manifest gains `optional_host_permissions` with exactly one origin, the Cloud API origin (its value is a Cloud-side decision; this ADR does not name or publish it). It is requested at runtime with `chrome.permissions.request` from the opt-in gesture and removed with `chrome.permissions.remove` on the last opt-out. It is never added to `host_permissions`. `manifest-lint.ts` is changed in the implementing task to pin exactly that one optional origin and to keep rejecting any other optional host.
4. **What leaves the device.** Only: the snapshot key (host, repository id, commit SHA, config fingerprint, analyzer id and version, schema version), the shard name wanted, and Cloud session credentials issued by Cloud. Never source text, file contents, file paths beyond the shard name, GitHub credentials, tab URLs or any identifier of other repositories. Every request is shown in a user-readable record on the options page (what, to which host, when).
5. **Fail closed, never fail up.** On any error, refusal, timeout, identity mismatch or missing opt-in the provider returns a typed `refused` or `unresolved` result and the local provider A answers exactly as it does today. A cloud failure never selects a MORE remote provider, and a local failure never selects the cloud unless the user opted that repository in. Order for an opted-in repository: cloud first, then local; for every other repository: local only.
6. **Responses are data and are verified like provider B (ADR-0008 section 6).** Identity (`builtFrom` equals the wanted key exactly), integrity (digest checked before decode), provenance (producer id and version, signature or pinned-digest source), analyzer compatibility (else `refused: analyzer-incompatible`), and resource bounds (size and shard-count caps before allocation). A mismatch is `stale` or `refused`, never served.
7. **Demand-driven.** One shard per lookup need; no prefetch, no polling, no background sync (ADR-0008 invariant 5).
8. **Offline and free path unchanged.** With the optional host denied, the network blocked or the provider disabled, every existing feature works as today. No feature is gated behind the cloud provider. An offline gate in the implementing task proves it.

## 4. Contract with Cloud: versioned and SHA-pinned (DECISION F4)

- Cloud depends one way on this repository (DOC: Cloud ADR 0002 "OSS dependency and contract pinning", PROPOSED in `Lightning-Dust-Mite/codebax-in-browser-cloud`): it records a reviewed OSS commit SHA, never an npm version. This repository never references Cloud code.
- The wire contract is a versioned `/v1` owned by Cloud. The client declares the (analyzer, schemaVersion) pairs it supports; the server serves only those, otherwise `analyzer-incompatible`.
- OSS-side deliverables the pin needs (each its own reviewed PR, none started by this ADR): an importable contract module (snapshot key schema, `keyString`, `checkShard`, shard codecs) and a tagged headless Node entry that runs the existing `indexSnapshot` for TypeScript and Python. Until they exist the Cloud side is blocked on exactly those two items.
- Contract tests: the existing golden vectors and shard-codec tests run against the pinned SHA; a byte-identity test (Cloud output equals local output for the same key) lives on the Cloud side.

## 5. Security and privacy review items (to be closed before ACCEPTED)

- T-C1 credential custody: Cloud session credentials stay in the service worker, never in a content script or page-reachable message; per-request tokens are not persisted beyond their lifetime.
- T-C2 confused deputy and cross-repository leakage: a cached or fetched shard is keyed by tenant and repository; opting out of one repository never reveals or deletes another's state.
- T-C3 revocation: opt-out and uninstall remove the optional host permission and local cloud state; server-side loss of access and removal of derived artifacts within 24 h are Cloud's F3 obligations, referenced and not duplicated here.
- T-C4 hostile responses: bounds, digest, identity and analyzer checks before any decode; no code is ever executed from a response.
- T-C5 consent record: the user-readable request log is complete and cannot be disabled while the provider is on.
- T-C6 store policy: the Chrome Web Store disclosure of an optional host and any data handling is a publication step (founder level, NOT part of this ADR).

## 6. Acceptance criteria for the implementing tasks (all offline-testable unless marked)

1. `manifest-lint` accepts exactly one optional origin and rejects a second one or any `host_permissions` change.
2. With no opt-in, the provider module is not loaded (bundle-isolation test) and no network request is made (fake transport sees zero calls).
3. Fail-closed table test: every refusal class leaves provider A's answer unchanged and never triggers another remote provider.
4. Offline gate: with the host denied and the network blocked, the full existing lookup journey passes unchanged.
5. Request-log test: every request to the cloud host is recorded with what and to whom; a request with no record fails the test.
6. Contract test against the pinned SHA golden vectors. A live Cloud round trip is NOT_RUN until Cloud has a deployed environment and a founder-approved grant.
7. Privacy: a payload-shape test proves no field outside section 3.4 can be sent.

## 7. Explicit non-goals and what stays held

- No code, manifest change, UI, publication, tag, deployment, live grant or Cloud-side change in this PR. The Cloud API host name, authentication UX and signature scheme are decided on the Cloud side (Cloud ADR 0004 and 0006) and referenced here by number only.
- Provider C (personal remote engine) is unchanged and still interface-only.
- CIB-42 real 100 cycles and cancel timing, Decision N, and release readiness are unrelated and unchanged; `READY_FOR_RELEASE` stays false.

## 8. Consequences and follow-ups

- Opens implementing tasks: provider seam type and `managed-cloud` stub (off by default), options-page opt-in and request log, optional-host manifest and lint change, contract module and headless entry (for the SHA pin), offline and bundle-isolation gates.
- Risk: an optional host and a network provider enlarge the attack surface; mitigated by default-off, per-repository opt-in, one host, data-only verified responses and the review items in section 5.
