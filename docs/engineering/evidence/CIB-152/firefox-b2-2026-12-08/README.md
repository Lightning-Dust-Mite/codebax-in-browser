# CIB-152 B2: Firefox Worker analyzer host, real-Firefox run (evidence)

Date 2026-12-08. Evidence only, not an acceptance. A run in this directory does not make Firefox "supported" (tiers doc, section 2, note 2). Design: ADR-0008 section 14. Harness: `tools/firefox-e2e/` (`run.mjs`, `harnessExtension.mjs`, `judge.mjs`, `extension/`).

Labels: DESKTOP_REAL means a real Firefox on a real desktop. NOT_RUN means not executed.

## Environment

| Item | Value |
|---|---|
| Browser | Firefox 161.0.1 (release), buildID 20261130185826, macOS x86_64 (`platformName: mac`), headless, a fresh throwaway profile per mode (geckodriver `--profile-root` in a scratch directory) |
| Driver | geckodriver 0.37.1. The archive `geckodriver-v0.37.1-macos.tar.gz` has SHA-256 `d02b3f7003f999caf90974a2ef5da0286c05d01cee19112c86846d759fdba4f5`, equal to the digest GitHub publishes for the release asset (checked with `gh api repos/mozilla/geckodriver/releases/tags/v0.37.1`). The binary was extracted fresh from that archive |
| Build | `wxt build -b firefox --mv3`, then `copyPyEngine.ts`, `thirdPartyNotices.ts` and `check-built.ts --browser firefox`, all at `4a89997e` (exit 0; `check-built-firefox.log`). `analyzerWorker.js` sha256 `c18f3fc4…623a`; `background.js` sha256 `bcc4bbe4…5b8f`. The py engine is NOT_INCLUDED (`CODEBAX_PY_ENGINE_DIR` unset) |
| Resource admission | `memory-admission.py check --weight heavy` returned ADMIT before every build and run |
| Not touched | ports 9333, 9339, 9340, 3333 and 9350; `founder-test/chrome-profile*`. The recorded run used the fixed ports 18551 (fixture) and 18554 (geckodriver); since the #338 review the harness binds ephemeral ports instead (the fixture on port 0, geckodriver `--port 0`) and kills only the Firefox and geckodriver it started |

## What ran

Each mode runs once:
- `default`: Firefox's base extension CSP left at its default.
- `emptied`: `extensions.webextensions.base-content-security-policy` set to `""`.

The steps in each mode:

1. **Product install.** The built `firefox-mv3` (the product) is installed as a temporary add-on. This checks the install only. The product's own background, content script and UI were not driven: NOT_RUN.
2. **Harness install.** The harness extension is installed. It contains:
   - the REAL built `analyzerWorker.js` and `pyWorker.js`;
   - the production `content_security_policy`, copied from the built manifest and asserted equal;
   - no permission;
   - a harness event page, `tools/firefox-e2e/extension/background.js`.

   The event page constructs `new Worker("/analyzerWorker.js")` and talks to it over the real analyzer protocol. The product's compiled `background.js`, with `workerLifecycle.ts` inside it, is NOT what runs here. Those modules are covered by unit tests with fakes. The harness reproduces their keep-alive policy: `runtime.getPlatformInfo()` once at job start, then every 10 s, and only during a job.
3. **Probe.** Two TypeScript analyses (a 3-file project) and one Python analysis through the Worker.
4. **Two jobs of 65 000 ms each.** During each job the event page holds the Worker and runs real TypeScript analyses back to back, with 1 s gaps. One job uses the keep-alive and the other (the control) does not. While a job runs, the driver sends no message to the extension. The job record is in IndexedDB. A record that is still `running` afterwards, together with a new `bootId`, means the event page was unloaded.

## Results (DESKTOP_REAL, Firefox 161.0.1, n = 1 per mode)

| Check | default base CSP | emptied base CSP |
|---|---|---|
| Product `firefox-mv3` installs as a temporary add-on (install only) | PASS (`codebax-in-browser@codebax.invalid`) | PASS |
| Real TypeScript analysis in the event-page Worker, under the production CSP | PASS: `complete`, 2 shards, cold 1069 ms, warm 658 ms | PASS: `complete`, 2 shards, 819 ms / 446 ms |
| No `securitypolicyviolation` in the event page, no Worker `error` | PASS (0 / 0) | PASS (0 / 0) |
| 65 s job with the keep-alive finishes in the same event page | PASS: 44 analyses, all `complete`, 66 454 ms, 7 pings, same bootId | PASS: 45 analyses, all `complete`, 66 433 ms, 7 pings |
| Control: 65 s job without the keep-alive is unloaded | PASS (as expected): record stays `running`, bootId changed | PASS (as expected) |
| Python through the nested `pyWorker.js` | NOT_RUN: no engine in the build. The reply was `unavailable/analyzer-error` | NOT_RUN (same) |

Files: `run-65s-both-csp.json` (raw results with verdicts) and `run-65s-both-csp.log`. Local paths are replaced by `<repo>` and `<scratch>`.

**Reading.** The keep-alive policy is load-bearing, and it is sufficient for a 65 s job in this setting. This closes the section 13 gap "(b) not re-run with the default base CSP" for this harness. The real TypeScript engine (the compiler plus the packed lib files, decoded with `DecompressionStream`) runs in a dedicated Worker of a Firefox event page under the production CSP, in both base-CSP modes.

## Ad hoc Python probe (not a product result)

`adhoc-python-unlocked-engine.json` comes from one extra run, mode `default`, with a 2 s job. Its input was a scratch copy of the same build plus `pyright/codebaxEngine.js` and `pyright/typeshed-stdlib.js`, taken from an older local overlay build. That `codebaxEngine.js` has sha256 `fc947cc9…d539`. It is **NOT** the locked engine (`py-engine.lock.json` pins `d5e0bda2…c318`). The typeshed file does equal the lock.

The Python request answered `partial` with `index-partial` and `files-skipped`, 0 files indexed and 1 skipped, after 240 ms. The engine-less build answers `analyzer-error` after about 10 to 40 ms. So the nested `new Worker("/pyWorker.js")` inside the Firefox analyzer Worker started under the production CSP, and its `importScripts` of the engine files got as far as per-file indexing. The file was then skipped, and the reason is not carried on the wire.

**A real Python result in Firefox is NOT_VERIFIED.** The locked engine was not available locally (building it is a separate heavy step) and was not run. This probe does not show that Python analysis works on Firefox.

## NOT_RUN / NOT_VERIFIED

- The product's own `background.js` driving the Worker host. This includes the index flow from a github.com page, the snapshot download, storage and UI: NOT_RUN. Only the install is checked.
- The keep-alive during the snapshot download, which happens before the analyzer lease is taken: NOT_VERIFIED.
- Real Python analysis with the locked engine: NOT_RUN.
- Jobs longer than 65 s and intervals other than 10 s: NOT_RUN.
- Non-headless use, a real user profile, ESR 153 and Firefox 147 (the manifest floor): NOT_RUN.
- Memory, CPU and cold-start cost: not measured beyond the analysis times above.
- Hosted CI for Firefox: none exists. The protected `.github/workflows/**` were not edited.
- Limits of the background Worker-site lint (`backgroundWorkerErrors`, `src/gates/manifest-lint.ts`): it is a regular expression over the minified text, not an AST check. A comment or string containing `new Worker("/analyzerWorker.js")` counts as the one allowed site, and an obfuscated construction such as `new (self["Wor"+"ker"])(u)` is not seen. It is a lint, not a security control. Comment stripping was not added, because a naive stripper is not safe on minified output (a `//` or `/*` inside a string or regex literal); the same limit is documented for the other text lints in that file.
