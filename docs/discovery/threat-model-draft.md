# Threat model (draft v0, 2026-12-02) — status: PROPOSED, unreviewed

Assets: user's private source code and derived indices, GitHub credentials/tokens, browsing context, local storage quota/CPU.
Trust boundaries: (1) host page DOM/JS (untrusted, GitHub-controlled but also user-content such as READMEs/comments), (2) content script (isolated world), (3) extension service worker (control plane), (4) analysis worker/offscreen document (parses untrusted repository content), (5) GitHub network endpoints, (6) future optional cloud (out of scope, parked).

| # | Threat | Mitigation (requirement) | Verification |
|---|---|---|---|
| T1 | Malicious repo content exploits analyzer (parser bug, resource bomb, path traversal in archive) | Analyzer runs only in extension-owned worker/offscreen context with no network and no DOM; byte/file/depth/time caps; archive entries path-normalized, symlinks rejected; never execute repo code, scripts, plugins, build hooks | fuzz/adversarial fixtures (zip-slip, huge file, deep nesting, 1M-token line); caps tested |
| T2 | Host page script spoofs messages to extension / reads index | Content script uses isolated world; extension messaging validates sender (`sender.id`, `sender.tab`, origin) and schema-validates every message; no `externally_connectable`; no page-world injection of data | contract tests with forged messages |
| T3 | Wrong-commit / stale index gives false navigation | Snapshot identity = host+repo id+commit SHA+config fingerprint+analyzer+schema version; refuse mismatch; branch URLs resolved to SHA before use | wrong-commit negative tests (release blocking) |
| T4 | Credential leakage (token in logs, storage, messages, cross-origin fetch) | Prefer no token (public repos); optional read-only fine-grained token stored in `chrome.storage.local` only, never logged, only sent to api.github.com; explicit user action; revocation = delete | permission audit, log scan test |
| T5 | Unauthorized source/index exfiltration or telemetry | No telemetry, no analytics, no cloud code path in OSS build; network allow-list (github.com, api.github.com, codeload.github.com, raw.githubusercontent.com) enforced in code and by CSP `connect-src`; idle network = 0 | network-capture test with zero non-allow-listed requests |
| T6 | Over-broad permissions (store review, blast radius) | Host permissions limited to github.com on-demand (optional host permissions); no `<all_urls>`; `activeTab`/`scripting` only if needed; document each permission | manifest lint in CI |
| T7 | Local resource exhaustion (CPU/memory/disk) by large repo or malicious repo | Single heavy job, size/file caps with visible partial state, cancellation, quota-aware storage with LRU and user delete | stress benchmarks, cancel latency test |
| T8 | Cache cross-contamination between private repos/accounts | Index keyed by repo id+commit; per-profile storage only; delete-on-revoke; no shared cache across origins | isolation test |
| T9 | XSS via rendered snippets/symbol names in our UI | All UI built with textContent/DOM APIs or sanitized templates; Shadow DOM; strict extension CSP (no remote code, no eval except where an analyzer bundle strictly requires WASM `wasm-unsafe-eval`) | UI injection fixtures (`<img onerror>` in identifiers/paths) |
| T10 | Supply chain (analyzer/WASM/npm deps) | Pin versions + lockfiles, license + vulnerability scan in CI, reproducible build, checksum of bundled WASM, no postinstall scripts | CI gates |

Open: MV3 CSP requirement for WASM (`wasm-unsafe-eval`) and its store-review implications; GitHub token model for private repos (fine-grained PAT vs OAuth device flow vs session cookies — session-cookie reuse rejected as unsafe).
