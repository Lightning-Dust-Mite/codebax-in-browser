# ADR-0025: Optional managed-cloud index provider for the OSS client (status: PROPOSED; docs only, no code; founder decision F1 of 2026-12-25)

Status: PROPOSED. An independent security and privacy review precedes ACCEPTED. Nothing here is implemented, built, published or run in a browser; no live permission is granted and nothing is deployed.

Base: `origin/mvp-1.1` at `37e3aa6a`. Paths are repository-relative. Evidence classes: SRC (read from this repository), DOC (a repository document), DECISION (a recorded founder decision), NOT_VERIFIED (not exercised or not readable from this repository).

Numbering: `0021` is the highest on `mvp-1.1`. `0022` (native companion) exists only on `mvp-2.0`, `0023` (PR diff mapping) only on `mvp-2.1` and `0024` (GitLab adapter) only on `mvp-3.0`; no branch or open PR carries `0025`. This ADR takes `0025`; if another ADR merges `0025` first, this one is renumbered in its own PR.

## 1. Authority, and exactly what this supersedes

DECISION F1 (founder, 2026-12-25), quoted word for word from the instruction relayed to this engineering session: "F1 approved for OSS client design and implementation in a new ADR superseding the parked scope only as needed: optional SaaS provider off by default, repo-specific opt-in, minimum optional host, OSS works fully offline. Coordinate versioned SHA-pinned interface with Cloud, no live permission grants or publication." The Cloud repository records the same decision in `docs/campaign/FOUNDER-DECISIONS.md` (NOT_VERIFIED here: another repository). Local coordination files are not authority and are not cited as such.

Every clause this ADR supersedes, and no other:

| Parked clause | Where | Treatment here |
|---|---|---|
| "**PARKED and UNAUTHORIZED. Constraints only; no interface, no type, no design, nothing built; it is not a `ProviderId`.**" | ADR-0008 section 6 row D | Superseded: `managed-cloud` becomes a designed, off-by-default `ProviderId`. |
| "explicit **per-use** opt-in" | row D | RELAXED by F1 to per-repository opt-in (F1: "repo-specific opt-in"). Named here so it is not read as unchanged. |
| "no silent upload of repository code or metadata" | row D | Kept. The snapshot key and the shard name are repository metadata that DO leave the device after opt-in; the opt-in consent states this (section 3.4). |
| "no silent switch to cloud when local fails"; "free local path unchanged" | row D, invariants 1 and 2 | Kept unchanged. |
| "privacy/retention/IAM/payment review" | row D | Kept as pre-ACCEPT review items (section 5). This ADR spends nothing and grants no IAM; payment and IAM live on the Cloud side. |
| "default A (when `AnalyzerHost` is available) then abstain; B only if the user supplied a source for that repo; C only if configured" | invariant 4 | Extended: for an opted-in repository the cloud provider is consulted first, then A. |
| "No new permissions, hosts, dependencies or telemetry"; "No `optional_host_permissions`"; "D is not even designed"; "No providers C or D implementation" | ADR-0008 section 7 | Lifted for exactly ONE optional host and the cloud provider's own code. Telemetry stays forbidden; provider C is unchanged. |
| "Managed cloud SaaS remains parked" | `docs/discovery/FOUNDER-DECISIONS-2026-12-04.md` P2-8 | Superseded by F1 for the client side. |
| `optional_host_permissions` rejected; manifest `connect-src` is exactly the two GitHub hosts | `apps/extension/src/gates/manifest-lint.ts:362`, `apps/extension/src/gates/extensionPagesCsp.ts:13` | Changed by the implementing task (section 3.3, criteria 1 and 2). |
| "only ... two GitHub hosts"; "the extension's own pages are blocked ... from contacting any other host" | `apps/website/site-content/docs/security-and-privacy.md:15`, `:42-43` | True only while the provider is off; the implementing PR updates the page (criterion 9). |

Other documents that still say SaaS is parked (`docs/discovery/browser-support-tiers.md:127`, `docs/discovery/adr/0001-build-vs-reuse.md:31`, `docs/engineering/VERSION-DAG.md:200` "SaaS 4.0", and ADR-0008's own restatements) concern the managed PRODUCT and the client provider designed here; they are reconciled when this ADR is ACCEPTED, not edited now.

Not changed: ADR-0021 and the page line "does not work with private repositories and never asks for a GitHub token" (`security-and-privacy.md:71`). The cloud provider adds no GitHub credential to the client. **It serves PUBLIC repositories only, and decides that BEFORE any request**: visibility is established on the client from an anonymous, credential-free GitHub repository-metadata read. Today `apps/extension/src/githubApi.ts` makes that kind of read (`repoId`, `GET /repos/{owner}/{repo}`) but returns only the numeric id and reads no `private` or `visibility` field; the implementing task adds a typed visibility result. An anonymous success means public (an anonymous caller gets 404 for a private repository); `not-found`, `rate-limited` and `error` all mean "unknown". "Unknown" is the default. Visibility is re-read on every session start and before every request batch, so a repository that turns private after opt-in stops being sent at once. This mechanism is NOT_VERIFIED against live GitHub. For a private or unknown-visibility repository the provider answers `refused: policy` locally and makes ZERO calls to the cloud host, because the snapshot key itself discloses a repository's id and commit. Private support needs its own ADR-0021 amendment.

## 2. Context (SRC)

- The manifest permits one network host: `host_permissions` is exactly `["https://codeload.github.com/*"]`, `permissions` exactly `["offscreen"]` (`manifest-lint.ts:95-96`); the extension-pages CSP is `default-src 'none'; script-src 'self'; object-src 'self'; connect-src https://codeload.github.com https://api.github.com` and a gate pins it exactly (`extensionPagesCsp.ts:13`). An optional host permission alone would not let the service worker reach another origin: the CSP must allow it too.
- The provider seam is a design (`ProviderId = "local-ondemand" | "prebuilt-import" | "personal-remote"`, ADR-0008 section 6). Every result is bound to an immutable snapshot key and checked with `checkShard`; the content script cannot tell which provider produced a shard.
- The extension has no telemetry and does not persist raw source-line text for convenience (`docs/engineering/DATA-RETENTION.md`); hover headers (CBXH, at most 512 bytes) are source-derived and their persistence is a separate founder question there. This ADR does not change it.

## 3. Decision

1. **A new provider id `managed-cloud`** joins `ProviderId`. Default status `disabled-by-policy`. Without an explicit opt-in the provider is never constructed, loaded or reachable (its code is its own lazy chunk behind the ADR-0020 bundle-isolation boundary, not in the bootstrap or content script).
2. **Per-repository opt-in.** The user enables it for one repository at a time on the options page, with a user gesture and a consent text (3.4). The setting is `chrome.storage.local` state keyed by host and repository id. No global switch, no organisation-wide default.
3. **One optional host.** `optional_host_permissions` carries exactly one origin, the Cloud API origin (a Cloud-side decision; not named or published here), requested with `chrome.permissions.request` from the opt-in gesture and removed with `chrome.permissions.remove` on the last opt-out. It is never added to `host_permissions`. The implementing task changes BOTH gates, for every manifest profile the lint builds (Chromium and Firefox): `manifest-lint.ts` pins exactly that one optional origin, and the extension-pages CSP `connect-src` and its exact-match gate gain exactly that one origin. Residual risk (T-C7): once the CSP lists the origin, the CSP no longer blocks connections to it while the provider is off; the barrier is then the absent optional permission, the never-constructed provider and the pinned gates.
4. **What leaves the device, and consent.** Only: the snapshot key (host, repository id, commit SHA, config fingerprint, analyzer id and version, schema version) and the shard name wanted. **A shard name can be a repository-relative file path** (`refShardName(declaringPath)`, `apps/extension/src/store/refBundle.ts:24`), so the sequence of requests is a trail of the files the user navigates; the consent text says so. Also visible to Cloud and the network by nature: the Cloud session identity, the IP address and timing, and the extension's origin header. Never sent: source text, file contents, GitHub credentials, tab URLs, anything about other repositories. Every request is shown in a user-readable record on the options page (what, to which host, when).
5. **Fail closed, never fail up.** On any error, refusal, timeout, identity mismatch, missing opt-in, or private or unknown visibility (the last two before any request is made), the provider returns a typed `refused` or `unresolved` result and provider A answers as today. A cloud failure never selects a MORE remote provider; a local failure never selects the cloud unless the user opted that repository in. Order for an opted-in repository: cloud, then local; for every other repository: local only.
6. **Responses are data, verified like provider B (ADR-0008 section 6).** Identity (`builtFrom` equals the wanted key exactly), integrity (digest checked before decode), provenance (producer id and version, signature or pinned-digest source), analyzer compatibility (else `refused: analyzer-incompatible`), resource bounds before allocation. A mismatch is `stale` or `refused`, never served. A response may contain source-derived strings (for example hover headers); persistence rules stay those of DATA-RETENTION.
7. **Demand-driven.** One shard per lookup need; no prefetch, polling or background sync (ADR-0008 invariant 5).
8. **Offline and the free path unchanged.** With the optional host denied, the network blocked or the provider disabled, every existing feature works as today; nothing is gated behind the cloud provider.

## 4. Contract with Cloud: versioned and SHA-pinned (DECISION F4, from the Cloud record and NOT_VERIFIED here: "pin the OSS contract by a reviewed Git SHA. No npm publication.")

- Cloud depends one way on this repository: it records a reviewed OSS commit SHA, never an npm version (Cloud ADR 0002, PROPOSED in `Lightning-Dust-Mite/codebax-in-browser-cloud`; NOT_VERIFIED here). This repository never references Cloud code.
- The wire contract is a versioned `/v1` owned by Cloud. The client declares the (analyzer, schemaVersion) pairs it supports; the server serves only those, otherwise `analyzer-incompatible`.
- OSS-side deliverables the pin needs (each its own reviewed PR, none started by this ADR): an importable contract module (snapshot key schema, `keyString`, `checkShard`, shard codecs) and a tagged headless Node entry that runs the existing `indexSnapshot` for TypeScript and Python. Until they exist the Cloud side is blocked on exactly those two items.
- Contract tests: the existing golden vectors and shard-codec tests run against the pinned SHA; the byte-identity test (Cloud output equals local output for the same key) lives on the Cloud side.

## 5. Security and privacy review items (closed before ACCEPTED)

- T-C1 credential custody: Cloud session credentials stay in the service worker, never in a content script or page-reachable message; per-request tokens are not persisted beyond their lifetime.
- T-C2 cross-repository leakage: state and any cached shard are keyed by tenant and repository; opting out of one repository never reveals or deletes another's.
- T-C3 revocation: opt-out and uninstall remove the optional host permission and local cloud state; server-side loss of access and removal of derived artifacts within 24 hours are Cloud's F3 obligations (DECISION F3, from the Cloud record and NOT_VERIFIED here: immediate loss of access on revocation or uninstall; derived artifacts removed within 24 hours subject to required retention; no destructive live purge), referenced and not duplicated here.
- T-C4 hostile responses: bounds, digest, identity and analyzer checks before any decode; no code is ever executed from a response.
- T-C5 consent record: the request log is complete and cannot be disabled while the provider is on.
- T-C6 publication: the Chrome Web Store disclosure of an optional host and data handling is a publication step (founder level), not part of this ADR.
- T-C7 CSP residual risk (section 3.3), and the privacy/retention/IAM/payment review inherited from ADR-0008 row D.

## 6. Acceptance criteria for the implementing tasks (offline-testable unless marked)

1. `manifest-lint` accepts exactly one optional origin; rejects a second one and any `host_permissions` change.
2. The extension-pages CSP gate accepts exactly the current policy plus that one origin in `connect-src` and nothing else.
3. With no opt-in the provider module is not loaded (bundle-isolation test) and a fake transport sees zero calls.
4. Fail-closed table test: every refusal class leaves provider A's answer unchanged and never triggers another remote provider. Visibility test: with the opt-in set and the repository private or of unknown visibility (including a failed or rate-limited anonymous read, and a repository that becomes private after opt-in), the fake transport sees ZERO calls to the cloud host.
5. Offline gate: with the host denied and the network blocked, the full existing lookup journey passes unchanged.
6. Request-log test: every request to the cloud host is recorded (what, to whom); an unrecorded request fails the test. The consent text names the repository-path trail.
7. Payload-shape test: no field outside section 3.4 can be sent; no source text, GitHub credential or tab URL is reachable from the send path.
8. Last opt-out calls `chrome.permissions.remove` and clears the repository's cloud state; opting out of repository X leaves repository Y's state and cache unchanged (T-C2); credentials are unreachable from a content-script message (T-C1).
9. The website security page statements about "two GitHub hosts" and blocked other hosts are updated in the same PR and a docs check pins their wording to the provider-off behaviour.
10. Contract test against the pinned SHA golden vectors. A live Cloud round trip is NOT_RUN until Cloud has a deployed environment and a founder-approved grant.

## 7. Explicit non-goals and what stays held

- No code, manifest or CSP change, UI, website edit, publication, tag, deployment, live grant or Cloud-side change in this PR. The Cloud API host name, authentication UX and signature scheme are Cloud decisions (Cloud ADR 0004 and 0006), referenced by number only.
- Provider C is unchanged and still interface-only. Private-repository support is out of scope (section 1).
- CIB-42 real 100 cycles and cancel timing, Decision N and release readiness are unrelated and unchanged; `READY_FOR_RELEASE` stays false.

## 8. Consequences and follow-ups

- Opens implementing tasks: provider seam type and `managed-cloud` stub (off by default); options-page opt-in, consent text and request log; optional-host manifest, CSP and lint changes; website page update; contract module and headless entry for the SHA pin; offline and bundle-isolation gates.
- Risk: an optional host and a network provider enlarge the attack surface; mitigated by default-off, per-repository opt-in, one host, public repositories only, data-only verified responses and the review items in section 5.

## 9. Implemented subset (CIB-228 PR2, signed-in definition lookup)

Status: NOT_VERIFIED against a deployed Cloud; the server contract is taken from the Cloud record as relayed.

- Done: a signed-in definition lookup for one click, asked only in a build with the Cloud origin, with Cloud on (flag and host permission) and a token. Sequence: session (exactly one workspace), provider (`cloud`, pinned at the commit the page shows), one `definition` query whose reply must echo that commit and the file. The answer is offer-only ("not checked on this device"), never cached, never auto-followed. Any failure ends in the local `unindexed` reply; no retry, no timer but a 5 s abort per request.
- Deviation from section 3.5: the order is local-first. Cloud is asked only when no local snapshot of the commit exists; a local index of any kind, a stale or unverifiable commit, a private or unavailable repository and an unsupported language never reach Cloud. The ADR's cloud-first order is not implemented.
- Deferred: the per-repository opt-in (3.2), the request log (3.4) and the consent trail, usages, hover, several workspaces (no query unless exactly one), and any cached Cloud answer.
- Unverified wire details, each fail-closed by an exact parser: the line and column base (the local convention is used, see `CLOUD_POSITION_BASE`), the `keyDigest` and `disclosureVersion` formats, and the unit of the column.
