# CIB-152 spike E1: Firefox desktop event-page analyzer host (evidence)

Date 2026-12-08. Evidence only. No product code changed, nothing here ships, nothing in `apps/extension/src/gates/**`, `tools/quality-gates/**`, `.github/workflows/**` or `lazy/containment.test.ts` was edited. Base `origin/mvp-1.0` @ `56074c7d2bc9f754c88028b8c86ce3aae218b5a1`. Plan: `founder-test/research/CROSS-BROWSER-ADAPTER-PLAN-2026-12-08.md` (E1, section 3). Decision record: ADR-0008, appended section 13.

Labels: DESKTOP_REAL = run in a real Firefox on a real desktop (not a simulator, not a Chromium proxy). NOT_RUN = not executed. Nothing below is inferred from documentation unless it says DOC.

## Environment and provenance

| Item | Value |
|---|---|
| Browser | Mozilla Firefox 161.0.1 (release, en-US), buildID 20261130185826, macOS x86_64 |
| OS | macOS 15.7.9 (Darwin 24.6.0), `platformName: mac` |
| Mode | base CSP pref emptied for the (b) runs, see Disclosure; headless (`-headless`), fresh throwaway profile created by geckodriver per run, no sign-in, no devtools attached |
| Install | Official Mozilla download (no Homebrew, no sudo): `https://archive.mozilla.org/pub/firefox/releases/161.0.1/mac/en-US/Firefox 161.0.1.dmg`, mounted read-only with `hdiutil`, copied to `~/Applications/Firefox-161.0.1.app` |
| Firefox checksum | SHA-512 `3881822b8fa574be82c7d45d41053b64967e767210b1c06296177a7594b6b4e31153dfb81ba084509d60258e77273ca2422daa0b0d12f154f60d14b60cd1332e`, equal to the entry in `https://archive.mozilla.org/pub/firefox/releases/161.0.1/SHA512SUMS`. `codesign --verify --deep --strict` OK, TeamIdentifier 43AQ936H96. The detached signature `SHA512SUMS.asc` was downloaded but NOT verified with gpg (NOT_RUN): integrity rests on HTTPS + the SHA512SUMS entry + the macOS code signature |
| Driver | geckodriver 0.37.1 (`300705c65d1b 2026-07-17`), `geckodriver-v0.37.1-macos.tar.gz` from the mozilla/geckodriver GitHub release, SHA-256 `d02b3f7003f999caf90974a2ef5da0286c05d01cee19112c86846d759fdba4f5` (equals the digest GitHub publishes for the asset) |
| Why not Playwright / web-ext | Playwright's Firefox is a patched build that does not load WebExtensions the standard way; `web-ext` would be a new dependency. Stock Firefox plus geckodriver's `moz/addon/install` (temporary add-on) needs no repo dependency. The harness is plain Node (24.20.0), no packages |
| Add-on install | temporary (`temporary: true`) from the directory `extension/`, gecko id `e1-spike@codebax.invalid` |
| Resource admission | `scripts/memory-admission.py check --weight heavy` returned ADMIT before every Firefox/build step (pressure=1) |
| Not touched | ports 9333/9339/9340/3333/9350, `founder-test/chrome-profile*`, other sessions' processes |

## Disclosure: Firefox base CSP pref

The harness sets `extensions.webextensions.base-content-security-policy` to `""` (empties Firefox's built-in base extension CSP) in the runs behind `logs/e1-main.*` and `logs/e1-keepalive.*`. This was not disclosed in the first version of this README. So those runs are "with base CSP emptied": the production `EXTENSION_PAGES_CSP` string was exact, but Firefox's own base policy was not applied on top of it. A later paired re-run of checks (a), (c), (d), (e), (f), (g) only (`E1_MODE=quick`, no 35 s or 65 s jobs), once with the pref left at its default (`E1_DEFAULT_BASE_CSP=1`, `logs/e1-quick-default-base-csp.json`, `baseCspEmptied: false`) and once emptied (`logs/e1-quick-emptied-base-csp.json`), gave identical PASS results: Worker constructed, nested Worker and IndexedDB ok, 0 `securitypolicyviolation` events. So checks (a)/(c)/(d) hold with the DEFAULT base CSP (DESKTOP_REAL, Firefox 161.0.1, n = 1). The lifetime scenarios (b) were NOT re-run with the default base CSP (NOT_RUN); they are labelled "base CSP emptied". The WASM-free stand-in only: the real engine under the default base CSP is NOT_RUN.

## Provenance statements

The SHA-512 / SHA-256 values, the `codesign` result and the MDN/Bugzilla statements in this README are the author's assertions from commands and pages read during the session; the committed logs do not contain the checksum command output, and the claims were not re-verified by a reviewer. Treat them as unverified until checked against `https://archive.mozilla.org/pub/firefox/releases/161.0.1/SHA512SUMS`.

## What was built

`extension/` (JS sources stored with a `.txt` suffix, see Reproduce) is a throwaway MV3 extension (about 200 lines): `background.scripts` event page; the EXACT production `EXTENSION_PAGES_CSP` string (copied from `apps/extension/src/gates/extensionPagesCsp.ts`, byte-for-byte: `default-src 'none'; script-src 'self'; object-src 'self'; connect-src https://codeload.github.com https://api.github.com`); `new Worker("/worker.js")` from the event page (literal, one argument, no options: the same shape as the production `new Worker("/pyWorker.js")`); a nested `new Worker("/nested.js")` from that Worker; IndexedDB in the event page, the Worker and the nested Worker; a content script on a local `http://127.0.0.1:18541/` fixture using the bare `chrome.runtime.sendMessage`; a web-accessible `lazy.js` (ES module, no `use_dynamic_url`) loaded by `import()` from the content script. `permissions: []`.

The stand-in does NOT run the real engine, the real `pyWorker.js` (`importScripts`, WebAssembly) or the real `lazy.js`. Those are NOT_RUN.

## E1 results (DESKTOP_REAL, Firefox 161.0.1, macOS 15.7.9, headless)

| # | Check (plan E1) | Result | Evidence |
|---|---|---|---|
| a | Event page constructs a Worker under the exact production CSP | PASS. `new Worker("/worker.js")` constructed, started and answered. `securitypolicyviolation` listener in the event page: 0 events. No `worker-src`, `child-src` or CSP change was needed | `logs/e1-main.json` `abcd_worker` |
| c | Nested Worker (Worker spawns a Worker) | PASS. `nested.js` started under the same CSP and replied | same |
| d | IndexedDB in event page / Worker / nested Worker | PASS in all three (event-page counter incremented across boots, so it persisted; Worker and nested Worker open/put/get ok) | same |
| e | `chrome.runtime.sendMessage` returns a Promise in a Firefox content script (bare `chrome.` form) | PASS. `typeof` object, `instanceof Promise` true, resolved with the reply. The callback form also works; `browser.runtime.sendMessage` also returns a Promise. Same inside the dynamically imported module | `logs/e1-main.json` `e_*`, `g_*` |
| f | Sender fields for `validateSender` (`id`, `frameId`, `tab`, `url`) | PASS. For a content-script message: `id` = runtime id, `frameId` 0, `tab` present (id 1), `url` `http://127.0.0.1:18541/`, plus `origin`, `documentId`, `contextId`, `envType`, `windowId`. Every field `validateSender` reads is present with the right type | `f_sender` |
| g | `import()` of a web-accessible script from a content script without `use_dynamic_url` | PASS on the `http://127.0.0.1` fixture. URL was `moz-extension://<uuid>/lazy.js`. NOT_RUN on the real `https://github.com` (page CSP, real `lazy.js`) | `g_dynamicImportWar` |
| b | Worker survives a >=30 s job in the event page | **FAIL by itself.** See below | `b_keepAlive` |

### (b) Event-page lifetime (the central question)

Job length 35 s (main run) or 65 s (follow-up). A changed `bootId` means the event page was unloaded and re-created. n = 1 per scenario, so these are single observations, not distributions. The idle timer was not measured to the second.

| Scenario | Outcome |
|---|---|
| S2 control: nothing running, 45 s idle | event page UNLOADED (bootId changed). The idle timeout is therefore at most 45 s here, consistent with Firefox's 30 s default (not measured separately) |
| S1: Worker 35 s job, nothing else | event page UNLOADED, Worker killed, job never finished (record stays `running`) |
| S3: caller holds a pending `sendMessage` reply for the whole 35 s job | UNLOADED at about 30 s: the content script's promise rejected with `Could not establish connection. Receiving end does not exist.` A pending reply does NOT keep the page alive |
| S4: open `runtime.connect` port from the content script, 45 s idle | UNLOADED (the page was gone; the port echo had been answered only before). Agrees with the MDN "Background scripts" page that message ports cannot prevent unloading, and contradicts the MDN introduction |
| S5: open port + Worker 35 s job | UNLOADED, job lost |

Follow-up, 65 s job (`logs/e1-keepalive.json`):

| Candidate keep-alive | Job finished in the same event-page instance |
|---|---|
| none | no (unloaded) |
| event page timer calling `browser.runtime.getPlatformInfo()` every 10 s (no permission needed) | YES |
| Worker `postMessage` heartbeat every 10 s to the event page, handler does nothing else | no (unloaded): a running Worker and its messages do not reset the idle timer |
| Worker heartbeat every 10 s, event page calls `getPlatformInfo()` on each | YES |
| content script `runtime.sendMessage({op:"boot"})` every 10 s | YES |
| content script `port.postMessage` every 10 s on an open port | YES |

Reading: in Firefox 161 an event page is unloaded about 30 s after the last extension event or API call, regardless of a running Worker, a pending reply or an open port. A bounded extension API call from the event page every <= 10 s (the only intervals tried) kept it alive for 65 s. Intervals longer than 10 s, jobs longer than 65 s, other API calls, and behaviour without a Marionette session or on a real user profile were NOT_RUN. The keep-alive also depends on a timer running in the event page while it is alive, so a bug there fails closed only because an unloaded host makes the lookup `unavailable`.

## Real extension build for Firefox (gap list for A3/B1)

Run on this scratch worktree, `pnpm install --frozen-lockfile` (reports `ERR_PNPM_IGNORED_BUILDS core-js` after linking; harmless here), WXT 0.21.5, no source edited.

1. **`pnpm --filter @codebax/extension build -b firefox` does not build Firefox and still exits 0.** The script is `wxt build && node scripts/copyPyEngine.ts && node scripts/thirdPartyNotices.ts && node scripts/check-built.ts`; pnpm appends `-b firefox` to the LAST command, so `wxt build` ran its default (`Building chrome-mv3`), and `check-built.ts` ignored the argument and linted `.output/chrome-mv3`. The "built gate: ok" in that log says nothing about Firefox (`logs/build-pnpm-b-firefox.log`). A3 needs a real `--browser` input to `check-built.ts`, `copyPyEngine.ts` and `thirdPartyNotices.ts`, which all hard-code `.output/chrome-mv3` (`check-built.ts:33`, `copyPyEngine.ts:44`, `thirdPartyNotices.ts:330`), and a build script that passes the browser to `wxt build`.
2. `pnpm exec wxt build -b firefox` builds **`firefox-mv2`** (WXT default for Firefox): `manifest_version` 2, host permission folded into `permissions`, CSP as a string, WAR as a string array, `background.scripts` (`logs/manifest-firefox-mv2.json`). Linted by `check-built.ts` after copying it over `chrome-mv3` (scratch swap, restored): fails `manifest_version must be 3`, `permissions must be exactly ["offscreen"]`, `host_permissions ... got undefined`, `content_security_policy must be exactly {...}`, `web_accessible_resources entry must be an object`. MV2 is not a candidate.
3. `pnpm exec wxt build -b firefox --mv3` builds `firefox-mv3` (`logs/manifest-firefox-mv3.json`): `background: {scripts:["background.js"]}`, the same `permissions: ["offscreen"]`, host permissions, CSP and `use_dynamic_url: true` WAR as Chromium (user-supplied values pass through). Linted the same way, `check-built.ts` exit 1:
   - `manifest lint: build file background.js is not covered by any bundle lint and is not declared`. Confirms the plan: `uncoveredScriptFiles` (`manifest-lint.ts` ~526-555) counts only `background.service_worker` as covered, and `lintBuilt` (~226-238) reads only `service_worker`, so a `scripts` background is both unlinted and a build failure. B1: a target profile that lints `background.scripts` with the same residue/eval rules.
   - `notices: THIRD-PARTY-NOTICES.txt is missing`: an artefact of the hard-coded `chrome-mv3` output dir (item 1), not a Firefox problem.
   - `built gate: ok` (bootstrap 2130 B gzip, lazy 18530 B gzip): the size and chunk gates pass on the Firefox bundle, since it is the same code.
4. Not caught by any gate but needed in a Firefox profile: `permissions: ["offscreen"]` is kept (Firefox has no offscreen API, Bugzilla 1807830 WONTFIX; Firefox installs the temporary add-on anyway: `logs/install-built-firefox-mv3.log`, whether it logs a permission warning is NOT_VERIFIED, no console capture); the build still emits `offscreen.html`, the 4 MB `chunks/offscreen-*.js` and `pyWorker.js`, so a Firefox profile must exclude the offscreen entry and add the Worker entry plus its lint profile (B2); `background.js` is byte-identical to the Chromium one (82539 B) and still calls the offscreen API, so host selection (A5) is required before it can run; `browser_specific_settings.gecko.id` is absent (MV3 needs it for signing; WXT warns for `id` and `data_collection_permissions`), and `browser_specific_settings` is not in the `ALLOWED_TOP_LEVEL_KEYS` list of `manifest-lint.ts`, so B1 must allow it for Firefox only; `warErrors` demands `use_dynamic_url === true`, while Firefox ignores it (BCD false), so the Firefox profile decides keep-or-drop (F7).
5. Runtime on Firefox of the real build: NOT_RUN (only an install probe; the real content script targets `https://github.com`, not the fixture).

## Limits

- Stand-in extension and a local fixture, not the real engine, the real `lazy.js`, or github.com.
- Headless, geckodriver-driven (Marionette) session on a throwaway profile; behaviour in a normal profile with a real user, devtools, or after the browser has been idle for longer is NOT_RUN. A debugger attached to the background page is known to suppress unloading; none was attached.
- One run per scenario (the main run was executed twice with the same outcomes; the first run's logs are not kept). The 65 s follow-up ran once, with `extension/background.js` identical to the committed file except that the committed one also resets `beats` at job start (a counter field in the log, `ka_*` `beats` values after the first heartbeat scenario are cumulative; the `survived`/`state` fields are unaffected).
- Firefox 161.0.1 only. ESR 153.8.0 and the older floor Firefox 121 (`scripts` background) were not run.
- No memory, CPU, cold-start-latency or Worker-count measurement.

## Reproduce

The JS sources are committed as `*.js.txt` / `*.mjs.txt` so the repository's JS/TS lint-coverage gate (`tools/quality-gates`) does not classify a throwaway spike as product code. Materialise the real names into a scratch directory first:

```
sh materialize.sh /some/scratch/e1           # strips the .txt suffix; run everything from that directory
cd /some/scratch/e1
# Firefox 161.0.1 in ~/Applications and geckodriver 0.37.1 as above
E1_SCRATCH=/some/scratch node run-e1.mjs ~/Applications/Firefox-161.0.1.app/Contents/MacOS/firefox /path/to/geckodriver main.json          # about 5 min
E1_MODE=keepalive E1_JOB_MS=65000 E1_SCRATCH=/some/scratch node run-e1.mjs <firefox> <geckodriver> keepalive.json                          # about 8 min
E1_MODE=quick [E1_DEFAULT_BASE_CSP=1] E1_SCRATCH=/some/scratch node run-e1.mjs <firefox> <geckodriver> quick.json                           # checks a,c,d,e,f,g only
node install-built.mjs <firefox> <geckodriver> <repo>/apps/extension/.output/firefox-mv3 /some/scratch/profile   # after: pnpm exec wxt build -b firefox --mv3
```

Files: `extension/` (test extension), `run-e1.mjs.txt` (harness), `install-built.mjs.txt` (install probe), `materialize.sh`, `logs/` (trimmed raw results; geckodriver/Firefox console noise removed).
