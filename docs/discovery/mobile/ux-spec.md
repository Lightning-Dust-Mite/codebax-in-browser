# CIB-69 / CIB-70 / CIB-71: Mobile and tablet touch-native UX interaction specification

Status: **DRAFT SPEC for review. Design only: no product code, no test code, nothing was built or run.** Written 2026-12-03 by the implementing agent; not an independent review.
Tickets: CIB-69 (touch interaction model), CIB-70 (bottom-sheet results, history, restore), CIB-71 (accessibility on touch). Epic CIB-59.

North Star: *Your browser is not an IDE. But reading code should feel like one.*
Principles: *IDE-grade navigation. Without the IDE footprint.* and *Read anywhere. Navigate precisely.*

## 0. How to read this document

### 0.1 Evidence labels

| Label | Meaning |
|---|---|
| `SRC` | Read from this repository at `origin/main` d42bfd2 (path cited). |
| `DOC` | Stated in a repository document under `docs/discovery` (cited). Those documents are themselves docs-only for mobile. |
| `SPEC` | A design decision made here. Requirements carry IDs (`IX-`, `SH-`, `NV-`, `AX-`, `FP-`, `OF-`) so tests can cite them. |
| `CANDIDATE` | A number proposed here. It is a starting value to be calibrated, never an accepted criterion. |
| `NOT_VERIFIED` | A real-device or real-github.com behaviour. **Every behaviour of Safari, Firefox for Android, iOS, iPadOS, Android, VoiceOver, TalkBack, GitHub's live DOM and any layout-dependent API is NOT_VERIFIED** unless it is cited as DOC below. No mobile run of any kind exists (`measurement-plan.md` section 1, 14). |

Result vocabulary for later test reports: PASS, FAIL, BLOCKED, NOT_RUN, DEFERRED, WAIVED, NOT_VERIFIED (never collapsed into each other).

### 0.2 What this spec does not claim

- It makes **no support claim** for Safari, Firefox for Android or any mobile browser. What is verified is only this (`safari.md`, `firefox-android.md`, both docs-only): content scripts, messaging and `host_permissions` are *documented* as supported on Safari (macOS/iOS); `offscreen` is UNKNOWN on Safari and absent on Firefox; Firefox Android is "feasible in principle, NOT_VERIFIED on a device". The interaction layer below lives entirely in the content script and the lazy chunk, so it is specified browser-neutrally; whether the product runs on a phone at all is a separate, open question (CIB-61/CIB-62, OQ-8 in `measurement-plan.md`).
- It does not decide a product claim such as "works on iPhone". That is a founder decision after device evidence.
- Chrome on Android does not run Chrome extensions; this spec does not assume otherwise and does not discuss it further.

### 0.3 Inputs read (all `SRC` or `DOC`)

| Source | Facts used |
|---|---|
| `FOUNDER-DECISIONS-2026-12-03.md` row 3 | Constructor call: class is the default definition target, hover may show constructor signatures. Unresolved import: **abstain with an explicit indication**. Find-references line context fetched **on demand from the local snapshot**. Row 2: permissions exactly `offscreen` + `codeload.github.com`, no telemetry. Row 4: content-script budgets unchanged. Row 8: cold click P95 AND max <= 100 ms. Row 9: no unsolicited indexing; unindexed first index has no numeric budget. |
| ADR-0004 | Answer set not guess; abstain over wrong; usages exclude the declaration site and are per file with line context; everything is snapshot-scoped; external = outside the snapshot, no dependency fetching. Click target is an identifier token only (keywords, strings, comments never navigate). Same-file targets scroll in place; cross-file targets go to the SAME snapshot SHA URL with `#L<line>`. Hover shows signature text from the index, no type inference. Overloads/multiple declarations return a picker. |
| ADR-0002 | Dormant content-script bootstrap (target <= 5 KB gz), lazy chunk (<= 50 KB gz total), no React in the page runtime, **shadow DOM for UI**. Click path must never wait for a service-worker cold start (hypothesis). Offscreen analyzer only for an explicit, consented job. |
| `measurement-plan.md` | Candidate budgets B2 (initial content JS <= 30 KiB gz), B3/B4 (idle CPU and network indistinguishable from baseline / zero polling), B6 (warm references **first page** P95 <= 150 ms), B7 (interaction acknowledgement P95 <= 100 ms). OQ-3 (does 30 KiB cover bootstrap only or bootstrap + lazy), OQ-6 (what is "first page"). |
| `oss-reuse.md` | T5: Navigation API primary for soft navigation; Turbo/`soft-nav:*` events are an ADAPT-as-fallback only after a spike and an ADR amendment. T7: per-route `AbortSignal` teardown. T12: capability detection (`matchMedia('(pointer: coarse)')`, `navigator.maxTouchPoints`), not user-agent sniffing. T17: **touch interaction for code navigation has NO PRECEDENT**; this is net-new design. |
| `firefox-android.md` D9 | `window.navigation` ships in Firefox 147, Chrome 102, Safari 26.2 (DOC, from browser-compat-data). Without it the bootstrap stays dormant. |
| `apps/extension/src/intent.ts` | Intent trigger listens (capture) for `keydown` of Control/Meta/Alt and `pointerover` inside the code region; fires once, detaches, never polls. **`pointerover` also fires for a touch contact**, so the first touch over code is the earliest touch signal; modifier keys do not exist on a phone. |
| `apps/extension/src/githubDom.ts`, `src/lazy/domHit.ts`, `src/lazy/chunk.ts`, `src/lazy/boot.ts`, `src/lazy/lookup.ts` | Selectors (`#read-only-cursor-text-area`, `.react-code-lines`, `.react-code-line-contents .react-file-line[data-line-number]`, optional `data-code-text`, comment class `pl-c`). Hit test takes a caret from `document.caretPositionFromPoint` (layout dependent, not testable in happy-dom); typed outcomes `answer | no-token | not-a-blob-route | unsupported-dom | refused | unavailable`. The request carries only `href` + `line/start/end` positions, never page text or a SHA. `DefinitionTarget` is a single `{path,line,start}` or `null`. Every lookup is `unavailable` today (transport not built). |
| `apps/extension/tests/fixtures/github/README.md` | **The GitHub DOM contract is a hand-written approximation, never compared with live GitHub (V4).** Only the listed selectors/attributes are read; no SHA, permalink, href or text outside lines. The hidden cursor textarea may sit above the lines and receive the pointer (NOT_VERIFIED). |
| `apps/extension/entrypoints/content.ts`, `wxt.config.ts` | `runAt: document_idle`, soft navigation through Navigation API only, no polling; manifest lint forbids `web_accessible_resources`, `scripting`, `<all_urls>`. |

### 0.4 Gaps in the existing contract this spec depends on (not fixed here)

| Gap | Why the UX needs it | Owner task |
|---|---|---|
| `LookupReply` carries one `DefinitionTarget` or `null`. `null` conflates *unresolved import*, *external*, *not a symbol* and *index has no answer*. | Distinct states with distinct copy (section 3.4) require a classified reply and a multi-candidate answer (ADR-0004 rule 1). | CIB-69 task T2 (contract amendment; analyzer/transport side owned by CIB-30/31) |
| `domHit.ts` refuses only comment tokens (`pl-c`); string tokens are not refused there. | ADR-0004: strings never navigate. The UI must not open a sheet for a string; the classified reply (`not-a-symbol`) must make the sheet stay closed. | T2 |
| `boot.ts` uses `document.caretPositionFromPoint` only. Availability of it (and of any fallback) on Safari/Firefox Android is **NOT_VERIFIED**. | Touch hit test depends on it. | T3 (device capability probe, CIB-63 style) |
| No references-page, snapshot-id-bearing reply type exists. | Stale refusal and pagination (3.3, 3.5). | T2 / CIB-31 |
| Delivery of the lazy chunk is currently inline (bytes not deferred; `entrypoints/lazy.ts`). | Footprint budget (section 6) must hold even if the lazy code ships inline. | FP-3 |

---

## 1. Interaction model (CIB-69)

### 1.1 Design position

A phone has no hover and no modifier key, and **every plain touch gesture on code already means something to the browser or to GitHub**: tap places a caret or selects a line, long-press selects a word and shows the OS callout with selection handles, drag scrolls, pinch zooms, double-tap may zoom. A product that treats "tap = navigate" breaks reading, which is the thing the North Star says must stay intact. So:

- **IX-1 No default interception.** In the default state the extension changes nothing about touch behaviour on the page. A plain tap, long-press, drag, pinch, double-tap, selection, copy and paste behave exactly as without the extension.
- **IX-2 Two deliberate, opt-in activation routes** (below). Neither uses a timer to guess intent; neither calls `preventDefault`.
- **IX-3 Precision over reach.** The sheet opens only for an identifier token that passes the existing hit test; an uncertain hit opens nothing (a wrong sheet is worse than no sheet; ADR-0004 abstain-over-wrong).

### 1.2 Activation routes

**Route A: Navigate mode (explicit affordance, primary).**
A small toggle button ("Navigate", 48 x 48 CSS px minimum, bottom corner, inside the extension's shadow host) is mounted only when (a) the route is a supported blob route, (b) the lazy chunk has loaded, and (c) the device reports a coarse primary pointer or touch support (`matchMedia('(pointer: coarse)')` or `navigator.maxTouchPoints > 0`; capability detection per oss-reuse T12). It is mounted after the first touch `pointerover` in the code region (the existing intent signal), never at page load, so a user who never touches code pays nothing. The mode is off by default and **in memory only**: no `storage` permission exists (manifest lint), so the preference does not persist across page loads in MVP1.2 (listed as an open question).

While Navigate mode is on:
- a tap that qualifies (1.4) on an identifier token opens the action sheet for that token;
- everything else is untouched (1.5);
- the button shows a pressed state and has `aria-pressed`; leaving the route turns the mode off.

**Route B: Selection chip (deliberate native gesture, secondary, SHIP-GATED).**
The user long-presses a word. The OS makes the native word selection (we do nothing to it). When the resulting selection is a **single identifier token inside the code region** (collapsed-range test on `selectionchange`, same token boundaries as `domHit.ts`), a small "Navigate" chip appears adjacent to the selection, outside the OS callout and handle areas, and stays while the selection stays. Tapping the chip opens the action sheet for that token. The chip never moves or alters the selection, and disappears when the selection changes or collapses.
- `selectionchange` is listened to only after the first touch intent and only while the route is supported; it is removed on route leave (IX-9).
- The chip dwell uses no timer: it appears on the first `selectionchange` that yields a qualifying single-token selection, and is placed using `Range.getClientRects` of the selection.
- **Ship gate:** the chip must not overlap the OS callout, selection handles or the "Look up"/"Copy" menu. Whether that is achievable on iOS Safari or Firefox Android is **NOT_VERIFIED**. If the real-device protocol (section 7.3, D-5) shows overlap that cannot be avoided, Route B is dropped and Route A alone ships. This is a legitimate outcome, not a failure.

**Pointer, pen and keyboard routes (iPad with trackpad/mouse/hardware keyboard, desktop-class).**
- `pointerType: "mouse"` or `"pen"`: hovering a token for 400 ms (CANDIDATE) shows a signature tooltip (the existing hover rule: signature text from the index, no type inference). The dwell uses a timer that exists **only while the pointer is over a token** and is cleared on leave (IX-9).
- Cmd-click (macOS/iPadOS) or Ctrl-click (others) on a token = Go to Definition directly, no sheet (extends the existing modifier intent). Because Meta/Control/Alt `keydown` is already the intent signal, the chunk is typically loaded before the click.
- Alt-click on a token opens the action sheet (right-click equivalent). **The native `contextmenu` event is never intercepted** (IX-5); Alt-click is a candidate choice and its conflict with OS/browser gestures is NOT_VERIFIED (open question Q-4).
- Keyboard: see section 5.5.

### 1.3 Action menu (the "semantic action sheet")

Opened for a token, it shows a header (token text, kind if known, e.g. `parse_url` · function) and a vertical list of actions. Every action row is >= 48 x 48 CSS px, labelled by text (not icon alone).

| Action | Enabled when | Behaviour | Notes |
|---|---|---|---|
| Go to Definition | classified reply has >= 1 definition target | one target: navigate (same-file: scroll in place; cross-file: SAME-SHA URL + `#L<line>`, ADR-0004). Several (overloads, `ambiguous`): show the candidate picker (3.4) | Constructor call `C(...)`: the **class** is the target (founder row 3). |
| Find References | the symbol has a reference answer | opens the grouped, paginated usages view (3.3), **declaration site excluded** (ADR-0004 rule 3) | Copy never says "all": reference recall target is 95%, so the label is "References found in this snapshot". |
| Find Usages | same | In ADR-0004 terms "usages" and "references" are the same set (declaration excluded, import/export specifier tokens counted). **SPEC: one action, labelled "Find usages"**, and "Find References" is NOT shown as a second row, to avoid two rows that do the same thing on a small screen. The founder-requested naming of both is kept as an alias in the accessible description. Open question Q-2 asks if the founder wants both visible. | |
| Peek | exactly one resolved definition, file present in the local snapshot | shows the definition's source in the sheet (<= 12 lines, CANDIDATE) without leaving the current position | Justified only here: touch has no hover, so Peek is the touch replacement for "look without leaving". Not offered for ambiguous, external, unresolved. Cost: reuses on-demand line context (3.3.4). If the footprint gate (FP-1) is at risk, Peek is the first feature cut (DEFERRED). |
| Signature / type | the index holds a signature for the symbol | shows the signature text as the index stored it, monospace, wrapping | **No type inference** (ADR-0004 display rules). If the index has no signature the row is absent, not disabled with a guess. |

Rows that cannot apply are **omitted**, not greyed, so the list never has a dead control on a small screen. The sheet always offers "Close".

### 1.4 Qualifying tap (Route A hit-test rules, Pointer Events)

All listeners are registered on `document` in the capture phase, `{passive: true}`, only while the route is supported and Navigate mode is on (plus the intent listener that already exists). Pointer Events are used so touch, pen and mouse share one path; pointer type selects defaults.

A **candidate** begins on `pointerdown` when ALL hold:
1. `pointerType` is `touch` (or `pen`) and `isPrimary` is true, and no other pointer is active (multi-touch is never a candidate; a second `pointerdown` cancels the candidate immediately: pinch/zoom).
2. The event target and the point are inside the code region: `isCodeRegionTarget(target)` (existing) **and** the hit test (below) finds an identifier. The hidden cursor textarea can be the target in the live page (NOT_VERIFIED); therefore the decision uses the **coordinates**, not `event.target` (hit test via `caretPositionFromPoint`, as `domHit.ts` already does).
3. The target is **not** inside an interactive element: `a`, `button`, `summary`, `input`, `textarea` (except the cursor textarea, which GitHub uses as a passive overlay, NOT_VERIFIED), `select`, `[role=button]`, `[role=link]`, `[tabindex]`, `[contenteditable]`, or any element of the extension's own host. The check is `target.closest(INTERACTIVE_SELECTOR)` evaluated on the target and on the element the caret node belongs to.
4. The point is not in the line-number gutter (the caret node is outside `.react-code-line-contents`: existing `no-token` outcome).
5. There is **no active non-collapsed selection** (`getSelection().isCollapsed`), so a tap that is dismissing a selection or adjusting selection handles is never treated as navigation.

The candidate **resolves to activation** on `pointerup` when ALL hold (a tap is judged at `pointerup`; WCAG 2.5.2 pointer cancellation):
- movement from the `pointerdown` position <= **8 CSS px** (CANDIDATE, a slop value; platform touch slop is commonly 8-16 px, not verified here) measured on every `pointermove` as a cheap distance check, and
- elapsed time `pointerup.timeStamp - pointerdown.timeStamp` <= **350 ms** (CANDIDATE; compared at `pointerup`, **no timer**), and
- no `pointercancel` occurred (the browser fires it when it takes the touch for scrolling or zoom), and
- no `selectionchange` that made the selection non-collapsed happened during the press (long-press word select), and
- the same token is under the point at `pointerup` as at `pointerdown`.

Anything else is silently dropped. **A long press is never a navigation**: a press longer than 350 ms is a native long-press and is left entirely to the OS.

On activation: the interaction acknowledgement (B7, <= 100 ms CANDIDATE) is rendered in the **same frame as `pointerup` processing**: a highlight box over the token (an element in the shadow host positioned from `Range.getClientRects`; **no node in GitHub's DOM is modified, no class added, no selection created**) and the sheet at its smallest detent in a "loading" state. Results fill in as they arrive. Position correctness is therefore independent of GitHub's markup: the extension reads positions, never rewrites them.

### 1.5 What is never done (non-hijacking contract)

| ID | Rule | Test form |
|---|---|---|
| IX-4 | Never call `preventDefault()`, `stopPropagation()` or `stopImmediatePropagation()` on `pointerdown/up/move/cancel`, `touchstart/move/end`, `wheel`, `scroll`, `click` (outside the extension's own host), `selectionchange`, `copy`, `cut`, `paste`, `dragstart`, `gesturestart/change/end`, `contextmenu`, `keydown`/`keyup` (outside the extension's own host). Listeners are `passive`. | Static scan of the UI source (CI gate, see FP-7) plus a DOM test asserting `event.defaultPrevented === false` after dispatching each event through the registered handlers. |
| IX-5 | `contextmenu` and OS/browser callouts are never suppressed or replaced. | scan + test |
| IX-6 | Links, buttons and form controls, and anything inside them, are never activated or delayed. GitHub's own click on a link target still happens even in Navigate mode. | DOM test: dispatch pointer sequence on `a` inside the code region; assert no sheet, event not defaulted-prevented. |
| IX-7 | Selection handles and an existing non-collapsed selection are never treated as taps (condition 5 above). Native copy of a selection works unchanged. | DOM test with a prepared selection; device protocol D-4. |
| IX-8 | No `touch-action` is set on any page element. `touch-action` is set only inside the extension's own shadow host (the sheet drag handle uses `touch-action: none`; the list uses `pan-y`), so page scrolling and pinch are never affected. | Style scan + computed style test on fixtures. |
| IX-9 | Listener lifecycle: every listener the module adds is removed on route leave (`setRoute(null)`) and when Navigate mode turns off; a per-route `AbortController` signal is passed to `addEventListener` so teardown is one `abort()` (oss-reuse T7). No timers outside an active interaction. | Test: add/remove listener spy count returns to the baseline after route leave. |

**Coexistence with GitHub's own tap behaviour.** We do not stop GitHub's handler. In Navigate mode a tap on code may also cause GitHub to place its caret or select/highlight a line while our sheet opens; that is acceptable. The line-number column is never ours (condition 4), so GitHub's tap-the-line-number-to-select-a-line is untouched. What GitHub does on tap of code text in the real mobile DOM is **NOT_VERIFIED** (the fixtures are an approximation). If a real-device run shows that GitHub's response to the same tap is disruptive (for example a keyboard popping up from focus on the hidden textarea), the remedy is a spec change (a different activation) rather than `preventDefault`.

### 1.6 State machine

```mermaid
stateDiagram-v2
    [*] --> Dormant
    Dormant --> Armed: supported blob route (watchRoute)
    Armed --> Dormant: route unsupported / left (abort listeners)
    Armed --> ChunkLoading: first intent (key modifier or pointerover in code)
    ChunkLoading --> Ready: chunk loaded
    ChunkLoading --> Armed: load failed (no retry, page unchanged)
    Ready --> NavigateOff: mount toggle (touch capable)
    NavigateOff --> NavigateOn: toggle pressed
    NavigateOn --> NavigateOff: toggle pressed / route leave
    NavigateOn --> Candidate: pointerdown passes 1.4 conditions 1-5
    Candidate --> NavigateOn: pointercancel / 2nd pointer / move > 8px / press > 350ms / selection non-collapsed / token changed
    Candidate --> Acknowledged: pointerup qualifies (highlight + sheet skeleton, same frame)
    NavigateOff --> ChipShown: selectionchange = single identifier token (Route B)
    ChipShown --> NavigateOff: selection changes or collapses
    ChipShown --> Acknowledged: chip tapped
    Acknowledged --> Looking: lookup request sent (request id n)
    Looking --> SheetResult: reply (resolved / ambiguous / partial / stale / unresolved / external / unindexed)
    Looking --> SheetUnavailable: unavailable / refused / timeout
    Looking --> Closed: new token tapped (cancel request n, start n+1)
    SheetResult --> ActionRunning: user picks an action
    ActionRunning --> SheetResult: results paged / peek shown
    ActionRunning --> Navigating: Go to Definition chosen
    Navigating --> Armed: same-file scroll in place (history entry recorded)
    Navigating --> Armed: cross-file URL navigation (route change, Navigation API)
    SheetResult --> Closed: close / swipe down from lowest detent / Esc
    SheetUnavailable --> Closed: close
    Closed --> NavigateOn: mode was on
    Closed --> NavigateOff: mode was off
```

Equivalent transition table (for tests):

| From | Event | Guard | To | Side effects |
|---|---|---|---|---|
| NavigateOn | `pointerdown` | conditions 1-5 | Candidate | store x,y,t,token; no `preventDefault` |
| Candidate | `pointermove` | distance > 8 px | NavigateOn | drop |
| Candidate | `pointercancel` / second `pointerdown` | always | NavigateOn | drop |
| Candidate | `pointerup` | dt <= 350 ms, same token, collapsed selection | Acknowledged | paint highlight + sheet skeleton in same frame |
| Candidate | `pointerup` | otherwise | NavigateOn | drop silently |
| Acknowledged | (next microtask) | - | Looking | `lookup({href,line,start,end})`, request id++ |
| Looking | reply for id n | n is the latest | SheetResult / SheetUnavailable | replies for older ids are discarded |
| any sheet state | route key changes (not caused by our jump) | - | Closed | abort per-route signal, clear in-flight |

### 1.7 First-touch race

The intent trigger fires on the first touch `pointerover` and starts loading the chunk, so on a cold chunk the first tap can arrive before the chunk exists. SPEC: the first tap in that situation is **not queued or replayed**. The toggle appears when the chunk is ready (Route A needs the toggle first anyway), so a user cannot have a Navigate-mode tap before the chunk is loaded. A Route-B chip likewise cannot appear before the chunk exists. This keeps the dormant bootstrap free of gesture logic. Cold-chunk load time on a phone is **NOT_VERIFIED** and is measured as part of the cold-start metric (`measurement-plan.md` section 3).
