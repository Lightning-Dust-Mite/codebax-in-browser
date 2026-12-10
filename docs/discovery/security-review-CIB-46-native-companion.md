# Security review record: native companion bridge, ADR-0022 (CIB-46)

Status: ADR-0022 stays **PROPOSED** (this file does not change it; acceptance is a separate owner decision). Independent review of ADR-0022: **PASS as a PROPOSED design record, blocking=0**. Review of any implementation: **NOT_VERIFIED** (none exists).
Written 2026-12-10 by an agent acting as scribe. It did not perform the review and gives no verdict of its own. The review text lives in the coordinator's session, not in the repository, so this file is its durable copy.

## 1. What was reviewed, and by whom

| Item | Value |
|---|---|
| Document | `docs/discovery/adr/0022-native-companion-bridge.md` (status PROPOSED) |
| Reviewed commit | `5c2528f51ec5f393ff3aec2b82970b3efed9a2e9` (`origin/mvp-2.0`) |
| Reviewer | independent read-only reviewer agent |
| Reviewer identity | An AI agent, not a human, and not the `qa-handoff` Codex run. Review identity is therefore **AI-advisory**. |
| Record line | `REVIEW adr=0022 sha=5c2528f51ec5f393ff3aec2b82970b3efed9a2e9 verdict=PASS blocking=0` |
| Drift | The ADR header says base `b152d6ee`, which is behind the tip. ADR-0008 `type ProviderId` moved from `:225` to `:244`; the ADR anchor was corrected in a separate mechanical commit. No other drift found. |
| Evidence directory | `docs/engineering/evidence/CIB-46` does not exist. |

## 2. Conditions for ACCEPTED and for development entry

ACCEPTED needs founder decisions D1, D2, D6 and D7, plus an evidence refresh. Development entry additionally needs E1, the measured run (section 4, criterion 4).

- D1: `nativeMessaging` permission delta (Level 2).
- D2: distribution and signing, plus the update channel and an auto-update ban. The ADR omits these and should list them.
- D6, D7: as written in the ADR (Level 2).

## 3. Findings

| Id | Finding | Blocking |
|---|---|---|
| D1 | The ADR never considers `optional_permissions`. The CIB-32 hardening addendum makes `manifest-lint` fail on any `optional_permissions` value, so that route needs its own gate edit and a Level 2 packet. The ADR also omits that a permission increase on update disables the extension until the user re-accepts (WEB-RECALLED, NOT_VERIFIED). | No |
| D2 | The ADR omits the update channel. Chrome Web Store policy risk is one clause; it should cover extra review, the user-visible warning, disclosure and single purpose (WEB-RECALLED; V1 must cover). There is no pin or distribution story for the host manifest `allowed_origins` extension id across store, dev and unpacked builds. | No |
| D3, D4, D5 | Sound: companion on demand, extension-only network, companion holds no credential, no path arguments. The ticket says "indexes large repos locally"; the ADR should state that local checkouts are out of scope. Throughput of 100+ MB over stdio is NOT_VERIFIED. | No |
| D8 | Rust and crates is a new-dependency approval. | No |
| N1 | Native messaging over stdio has no listening socket, so no rebinding or port squatting. A same-user forged caller is stated in section 5.2. Section 5.1 item 3 (session nonce) proves nothing and is correctly not claimed as security. | No |
| N2 | The fallback is under-specified: secret storage is not possible given the `storage` permission is lint-rejected; Private Network Access is NOT_VERIFIED. | No |
| Sandbox | Recommend sandboxing the companion (App Sandbox, seccomp). | No |
| Extraction | Hazards are named (symlinks, hardlinks, devices, case collisions); all tests NOT_RUN. | No |
| Telemetry | None. A network-capture test is specified. | No |
| Failure modes | Only version mismatch is explicit fail-closed. CIB-47 should enumerate host not installed, crash, timeout, resource-bound and partial index. | No |
| F1 | ADR-0008 `ProviderId` amendment is tracked as F1. | No |

## 4. Acceptance criterion 4: NOT_VERIFIED

Criterion 4 is that the MVP1 gates and CIB-20 results show where the browser path falls short. It is **NOT_VERIFIED**, honestly:

- CIB-20 V2 is itself NOT_VERIFIED (attribution NOT_VERIFIED, C6 NOT_RUN, n=2).
- V2 measures browser memory growth, not large-repo capacity, so it cannot show a shortfall either way.
- The ADR cites the older replicates (+20.9, +24.6) and not `docs/engineering/evidence/CIB-20/current-build-arms-2026-12-10.md` (active current build +0.1 printed PASS and +10.4 FAIL; control deltas +1.3 and +6.0 MB).
- VERSION-DAG section 6 item 4 (about line 215) makes criterion 4 a development-entry condition, so E1 (measured run on about 10k, 100k and 1M LOC repositories) is the real gate.

## 5. Level split

| Level | Items |
|---|---|
| Level 2 (founder) | D1; D2 (including update channel, auto-update ban, optional-permission lint change); D4 if the companion fetches or is given a credential; D3 if a listening socket is added; D6; D7 |
| Level 1 | D3 on demand; D5 once measured; F1 |
| Level 0/1 | wire format, cache layout, test design; D8 as a dependency approval |

## 6. Verification status

NOT_VERIFIED: all WEB-RECALLED platform facts, cancel within 250 ms in the companion, OS limits, idle footprint, signing cost.
NOT_RUN: every N-T verification.

## 7. Anchors read at `5c2528f5`

All hold: `wxt.config.ts:22-23`, `manifest-lint.ts:95-96`, `extensionPagesCsp.ts:13`, `gates.test.ts:52` and `:109`, `messages.ts:228-233`, `0002-runtime-topology.md:14`, `language-support-policy.md:191`, VERSION-DAG section 6 item 4. Exception: the ADR-0008 `ProviderId` line (see section 1).
