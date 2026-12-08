# CIB-69 / X3: Gecko touch-input run of the existing extension build (2026-12-08)

**Label: `DESKTOP_EMULATION` (not a device).** Desktop Firefox 161.0.1 (Gecko, macOS 15.7.9 x86_64, headless) driven by geckodriver 0.37.1.
Touch is WebDriver pointer actions with `pointerType: "touch"` (synthesised input, no touchscreen). In mode B two groups of Gecko prefs
make the desktop report a coarse, hover-less pointer and 5 touch points. It proves nothing about Firefox for Android, a phone, or any
real touch stack. It records only what the EXISTING source does when Gecko hands it touch-derived events. n = 1 per mode. No product
touch feature was implemented or changed.

## What ran

| Item | Value |
|---|---|
| Browser | Firefox 161.0.1 (build 20261130185826), taken read-only from `Firefox-161.0.1.dmg` (SHA-512 equals `SHA512SUMS` for `mac/en-US/Firefox 161.0.1.dmg`), mounted `-readonly -nobrowse` at a scratch mountpoint, detached afterwards. **It was not under `~/.cache/codebax-toolchain`** (that directory holds Chromium, ffmpeg and `scc` only); it was the campaign-scratch dmg named in the matrix section 4. No install into `/Applications` |
| Extension | the built `firefox-mv3` of the #338 review worktree (`a9b5134b`), copied and **not modified or rebuilt**. `git diff a9b5134b cd44e091 -- apps/extension` is empty, so the sources equal `mvp-1.1@cd44e091`. Tree hash (sha256 of sorted per-file sha256 lines) `6815780dc6fc206b491e1823e0148fe50fac4ddf95f41d49bf0010b3a73ac039`. Installed as a temporary add-on (`moz/addon/install`); its `https://github.com/*` content script ran (controls below) |
| Page | the G1 blob-page fixture (`tools/chrome-e2e/ghLib.mjs buildBlobPage`, `fixture.mjs`, `src/util.ts` line 7 token `add`) served at its github.com URL through WebDriver BiDi `network.provideResponse`. Window 500 x 815 CSS px (not a phone size) |
| Fake API | **BiDi interception does not see the extension background's requests in Firefox 161** (zero api.github.com requests logged in the BiDi log). The two API hosts therefore resolve to 127.0.0.1 (`network.dns.localDomains`), port 443 is mapped to an ephemeral local HTTPS server (`network.socket.forcePort`, self-signed certificate generated in a temp dir and deleted, accepted through `acceptInsecureCerts`). 4 API requests were served locally per mode. Every other request failed (BiDi `failRequest`, plus a manual proxy on closed port 1). Nothing left the machine |
| Isolation | fresh `mkdtemp` profile root per mode (geckodriver `--profile-root`); `--port 0 --websocket-port 0`: ports in `results.json` (geckodriver 53251/53286, websocket 53258/53289, API server ephemeral); none of 9333, 9339, 9340, 3333, 9350 (asserted in the harness); `founder-test/chrome-profile*` not touched; only the harness's own geckodriver and Firefox pids were signalled |
| Admission | `memory-admission.py check --weight heavy` ran inside the harness before each launch and ADMIT was required: run.log shows `ADMIT heavy` before mode A and before mode B |
| Modes | **A**: stock prefs (Gecko reports `(pointer: fine)`, `maxTouchPoints` 0, no `TouchEvent`). **B**: `ui.primaryPointerCapabilities=1`, `ui.allPointerCapabilities=1`, `dom.w3c_touch_events.enabled=1`, `dom.maxtouchpoints.testing.value=5` (observed: `(pointer: coarse)` true, `(hover: none)` true, `maxTouchPoints` 5, `TouchEvent` defined; `"ontouchstart" in window` stays false, informational) |
| Files | `touchProbe.mjs.txt` (the harness, stored as text like the CIB-59 X1 probe so no test or lint suite picks it up; run with `node touchProbe.mjs --repo <worktree> --firefox <bin> --geckodriver <bin> --ext <firefox-mv3 copy> --scratch <dir> --out <dir> --modes A,B --admission <memory-admission.py>`), `results.json` (all observations, event logs, request logs), `run.log` |

## Reading the result vocabulary

`PASS` = the stated expectation held. `FAIL` = it did not hold. In `results.json`, the checks named `C6c-*-no-definition` / `*-is-not-Go-to-Definition` are
written as "the existing code gives no Go to Definition from touch"; their logged PASS therefore **confirms the gap** (capability absent). This document labels such a cell `GAP_CONFIRMED (log PASS)`, never FAIL. A harness
or input-path limit is `NOT_VERIFIED`, never FAIL. `NOT_RUN` = not attempted and why.

## Results (n = 1 per mode, emulation)

| Check | Mode A (fine pointer) | Mode B (coarse, touch on) | Observation |
|---|---|---|---|
| env controls | PASS | PASS | A: fine, no touch points. B: coarse, hover none, 5 points, as configured |
| fixture control | PASS | PASS | the transparent textarea overlay is the element at the token point; the page came through BiDi |
| H1 dormant before any input | PASS | PASS | no extension UI before the first input |
| CONTROL mouse Meta-click reaches Go to Definition | PASS | PASS | notice "This version is not indexed yet." with "Index this version" (the definition notice). Also proves the content script ran and the lazy chunk imported (`import(browser.runtime.getURL("/lazy.js"))`) in Gecko 161 |
| CONTROL mouse Alt-click reaches Find Usages | PASS | PASS | "Code indexing" view with "Start indexing" (a closed shadow root, read through WebDriver shadow-root commands). This is the discriminator between the two surfaces |
| touch tap fires trusted `pointerover` with `pointerType: "touch"` | PASS | PASS | full sequence `pointerover, pointerdown, touchstart, pointerup, touchend, mousedown, mouseup, click`; the `click` has `pointerType: "touch"` and `metaKey` false |
| no `preventDefault` on a touch tap | PASS | PASS | none of the 8 events prevented |
| C6a touch tap is intent (toggle mounts after the first tap) | NOT_RUN | PASS | A: the toggle is not offered on a fine pointer, so intent has no observable effect. B: toggle mounted OFF after a touch tap. The toggle mount is the only observable of the chunk loading on the touch `pointerover` |
| C6c T2: plain touch tap (Navigate OFF) reaches Go to Definition | **GAP_CONFIRMED** (log PASS): no surface | **GAP_CONFIRMED** (log PASS): no surface | the expectation of the existing source, confirmed |
| C6b toggle ON by a touch tap | NOT_RUN | PASS | `aria-pressed="true"`; toggle 79.3 x 48 px at (444, 695), inside the 500 x 815 visual viewport |
| C6b Navigate ON + touch tap reaches Find Usages | NOT_RUN | PASS | "Code indexing" view; same surface as the Alt-click control |
| C6c T3: Navigate ON + touch tap reaches Go to Definition | NOT_RUN | **GAP_CONFIRMED** (log PASS): it opens usages, not a definition notice | the Navigate tap calls only `openUsagesAt` (matrix C6c, SRC) |
| C6c T4: Meta held through a keyboard source + touch tap | NOT_VERIFIED | NOT_VERIFIED | the modifier did **not** reach the touch-derived events (`metaKey` false on every touch event and on the `click`), although the same input path delivered it for the mouse control. The input path cannot produce a modified touch tap, so the question is unanswered. Irrelevant on a phone (no Meta key) |
| T5 a 60 px drag opens no surface | PASS | PASS | control |
| C6e long-press | NOT_RUN | NOT_RUN | not producible faithfully with WebDriver synthesised touch |
| C6d hover | KNOWN as control | KNOWN as control | B: `(hover: none)` true. No product dependency |

## Run history and caveats

| Run | Outcome | Harness fix that followed |
|---|---|---|
| 1 (mode B) | mouse Meta control FAIL | the modifier key was released in the same tick as the pointer-up, so `metaKey` was false on `click`; key-up moved to tick 5 |
| 2 (B) | mouse control reached the "Go to definition is unavailable." notice; touch rows as final | none yet; the usages surface was not yet controlled |
| 3 (B, A) | mouse Alt control FAIL, so C6b was marked NOT_VERIFIED | BiDi does not see the extension background's requests, so the fake API never answered; added the local HTTPS API server |
| 4 (B) | all controls PASS | none |
| 5 (A, B, one invocation) | cited: `results.json`, `run.log` | none |

ADMIT was required before every launch (the harness refuses to start otherwise). Runs 1 to 4 are not retained.

Not claimed: any device, Firefox for Android, a real touchscreen, multi-touch, long-press, a viewport of phone size, repeated trials, github.com itself (a fixture), a
real indexed repository (the snapshot is "not indexed", so only the "which surface opens" question is answered, never a definition result).

Note: one trailing space at the end of the mode-B `env-reported` line of `run.log` was stripped (with the other trailing whitespace) so `git diff --check` passes; no other change was made to `run.log`.
