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
- Chrome on Android: the first draft asserted it does not run Chrome extensions; that claim is unsourced here and is **dropped**. This spec makes no statement about it.

### 0.3 Inputs read (all `SRC` or `DOC`)

| Source | Facts used |
|---|---|
| `FOUNDER-DECISIONS-2026-12-03.md` row 3 | Constructor call: class is the default definition target, hover may show constructor signatures. Unresolved import: **abstain with an explicit indication**. Find-references line context fetched **on demand from the local snapshot**. Row 2: permissions exactly `offscreen` + `codeload.github.com`, no telemetry. Row 4: content-script budgets unchanged. Row 8: cold click P95 AND max <= 100 ms. Row 9: no unsolicited indexing; unindexed first index has no numeric budget. |
| ADR-0004 | Answer set not guess; abstain over wrong; usages exclude the declaration site and are per file with line context; everything is snapshot-scoped; external = outside the snapshot, no dependency fetching. Click target is an identifier token only (keywords, strings, comments never navigate). Same-file targets scroll in place; cross-file targets go to the SAME snapshot SHA URL with `#L<line>`. Hover shows signature text from the index, no type inference. Overloads/multiple declarations return a picker. |
| ADR-0002 | Dormant content-script bootstrap (target <= 5 KB gz), lazy chunk (<= 50 KB gz total), no React in the page runtime, **shadow DOM for UI**. Click path must never wait for a service-worker cold start (hypothesis). Offscreen analyzer only for an explicit, consented job. |
| `measurement-plan.md` | Candidate budgets B2 (initial content JS <= 30 KiB gz), B3/B4 (idle CPU and network indistinguishable from baseline / zero polling), B6 (warm references **first page** P95 <= 150 ms), B7 (interaction acknowledgement P95 <= 100 ms). OQ-3 (does 30 KiB cover bootstrap only or bootstrap + lazy), OQ-6 (what is "first page"). |
| `oss-reuse.md` | T5: Navigation API primary for soft navigation; Turbo/`soft-nav:*` events are an ADAPT-as-fallback only after a spike and an ADR amendment. T7: per-route `AbortSignal` teardown. T12: capability detection (`matchMedia('(pointer: coarse)')`, `navigator.maxTouchPoints`), not user-agent sniffing. T17: **touch interaction for code navigation has NO PRECEDENT**; this is net-new design. |
| `firefox-android.md` D9 | `window.navigation` ships in Firefox 147, Chrome 102, Safari 26.2 (DOC, from browser-compat-data). Without it the bootstrap stays dormant. |
| `apps/extension/src/intent.ts` | Intent trigger listens (capture) for `keydown` of Control/Meta/Alt and `pointerover` inside the code region; fires once, detaches, never polls. Pointer Events are specified to fire `pointerover` for a touch contact, which would make the first touch over code the earliest touch signal (**NOT_VERIFIED** in the target browsers, with this extension, on the live GitHub DOM); modifier keys do not exist on a phone, and a keyboard or screen-reader user may produce neither signal (see 1.2 mount rule). |
| `apps/extension/src/githubDom.ts`, `src/lazy/domHit.ts`, `src/lazy/chunk.ts`, `src/lazy/boot.ts`, `src/lazy/lookup.ts` | Selectors (`#read-only-cursor-text-area`, `.react-code-lines`, `.react-code-line-contents .react-file-line[data-line-number]`, optional `data-code-text`, comment class `pl-c`). Hit test takes a caret from `document.caretPositionFromPoint` (layout dependent, not testable in happy-dom); typed outcomes `answer | no-token | not-a-blob-route | unsupported-dom | refused | unavailable`. The request carries only `href` + `line/start/end` positions, never page text or a SHA. `DefinitionTarget` is a single `{path,line,start}` or `null`. Every lookup is `unavailable` today (transport not built). |
| `apps/extension/tests/fixtures/github/README.md` | **The GitHub DOM contract is a hand-written approximation, never compared with live GitHub (V4).** Only the listed selectors/attributes are read; no SHA, permalink, href or text outside lines. The hidden cursor textarea may sit above the lines and receive the pointer (NOT_VERIFIED). |
| `apps/extension/entrypoints/content.ts`, `wxt.config.ts` | `runAt: document_idle`, soft navigation through Navigation API only, no polling; manifest lint forbids `web_accessible_resources`, `scripting`, `<all_urls>`. |

### 0.4 Gaps in the existing contract this spec depends on (not fixed here)

| Gap | Why the UX needs it | Owner task |
|---|---|---|
| `LookupReply` carries one `DefinitionTarget` or `null`; `messages.ts` `parseRequest` accepts **only** `{kind:"defShard", href}` (exactly two keys) and `DefShardRequest` is the only kind, so there is no message for a position lookup, a references page or line context. | A lookup, a references page and a line-context request each need a new message kind that still carries only `href` + positions (threat model T2/T3), and the reply must be an ADR-0008 `QueryOutcome` (section 3.4). | T2 (amends `messages.ts`, `lookup.ts`; N5 transport) |
| `domHit.ts` refuses only comment tokens (`pl-c`). **Keywords are not refused at all** (`def`, `return`, `class` pass `IDENT_UNIT` and come back as `token`), and string-literal contents are not refused either. | ADR-0004: keywords, strings and comments never navigate. The UI must not open a sheet for them; the classified reply (`no-symbol`) must make the sheet stay closed, and until T2 lands a tap on a keyword would reach the transport. | T2 |
| `boot.ts` uses `document.caretPositionFromPoint` only. Availability of it (and of any fallback) on Safari/Firefox Android is **NOT_VERIFIED**. | Touch hit test depends on it. | T3 (device capability probe, CIB-63 style) |
| No references-page type exists, and ADR-0008 (PROPOSED, CIB-66; on branch `mvp0/CIB-66/docs/adapter_adr`, not yet on `main`) defines the outcome shape. `InteractionSource` (ADR-0008 5.5) has `intent` (`pointer-hover`, `modifier-key`, `touch-start`) and `activate` (`modifier-click`, `tap`, with x,y) only: it has **no** selection/chip activation, **no** Navigate-mode toggle, **no** keyboard-chord activation, **no** `focusin` intent, and no way to carry a token range instead of a point. | Stale refusal, pagination (3.3, 3.5) and the routes of 1.2 | T2, plus an ADR-0008 amendment (3.4, 1.2) |
| Delivery of the lazy chunk is currently inline (bytes not deferred; `entrypoints/lazy.ts`). | Footprint budget (section 6) must hold even if the lazy code ships inline. | FP-3, Q-9 (hard precondition) |

---

## 1. Interaction model (CIB-69)

### 1.1 Design position

A phone has no hover and no modifier key, and **every plain touch gesture on code is expected to already mean something to the browser or to GitHub** (expected, **NOT_VERIFIED** on the target browsers and on GitHub's live mobile DOM; the device protocol D-1/D-12 records what really happens): tap may place a caret or select a line, long-press may select a word and show the OS callout with selection handles, drag scrolls, pinch zooms, double-tap may zoom. A product that treats "tap = navigate" breaks reading, which is the thing the North Star says must stay intact. So:

- **IX-1 No default interception.** In the default state the extension changes nothing about touch behaviour on the page. A plain tap, long-press, drag, pinch, double-tap, selection, copy and paste behave exactly as without the extension.
- **IX-2 Two deliberate, opt-in activation routes** (below). Neither uses a timer to guess intent; neither calls `preventDefault`.
- **IX-3 Precision over reach.** The sheet opens only for an identifier token that passes the existing hit test; an uncertain hit opens nothing (a wrong sheet is worse than no sheet; ADR-0004 abstain-over-wrong).

### 1.2 Activation routes

**Route A: Navigate mode (explicit affordance, primary).**
A small toggle button ("Navigate", 48 x 48 CSS px minimum, bottom corner, inside the extension's shadow host) is mounted only when (a) the route is a supported blob route, (b) the lazy chunk has loaded, and (c) the device reports a coarse primary pointer or touch support (`matchMedia('(pointer: coarse)')` or `navigator.maxTouchPoints > 0`; capability detection per oss-reuse T12). It is mounted by the chunk after the first **intent signal**, never at page load, so a user who never touches code pays nothing. **Mount rule (keyboard/AT path, SPEC):** the intent signals are (a) touch/pen `pointerover` in the code region (existing), (b) a modifier `keydown` (existing), and (c) a new `focusin` into the code region (the hidden cursor textarea or a line receiving keyboard or screen-reader focus). Signal (c) is a small addition to the bootstrap listener set (cost counted in FP-1) so that a keyboard-only or screen-reader user, who may never produce a touch `pointerover`, still gets the toggle. When the chunk loads from signal (c) the toggle is mounted regardless of the coarse-pointer check. The keyboard chord of 5.5 does not depend on the toggle at all. The mode is off by default and **in memory only**: no `storage` permission exists (manifest lint), so the preference does not persist across page loads in MVP1.2 (listed as an open question).

While Navigate mode is on:
- a tap that qualifies (1.4) on an identifier token opens the action sheet for that token;
- everything else is untouched (1.5);
- the button shows a pressed state and has `aria-pressed`; leaving the route turns the mode off.

**Route B: Selection chip (deliberate native gesture, secondary, SHIP-GATED).**
**Route B works in both Navigate-mode states** (on and off): it is independent of the toggle, so a user who never turns Navigate mode on can still reach the sheet from a native selection. The user long-presses a word. The OS makes the native word selection (we do nothing to it). When the resulting selection is a **single identifier token inside the code region** (collapsed-range test on `selectionchange`, same token boundaries as `domHit.ts`), a small "Navigate" chip appears adjacent to the selection, outside the OS callout and handle areas, and stays while the selection stays. Tapping the chip opens the action sheet for that token. The chip never moves or alters the selection, and disappears when the selection changes or collapses.
- `selectionchange` is listened to (passive) after the first intent signal, **regardless of Navigate mode**, only while the route is supported; it is removed on route leave (IX-9). Consequently the interaction layer always has one listener beyond the intent ones once a touch intent occurred.
- The chip dwell uses no timer: it appears on the first `selectionchange` that yields a qualifying single-token selection, and is placed using `Range.getClientRects` of the selection.
- **Ship gate:** the chip must not overlap the OS callout, selection handles or the "Look up"/"Copy" menu. Whether that is achievable on iOS Safari or Firefox Android is **NOT_VERIFIED**. If the real-device protocol (section 7.3, D-5) shows overlap that cannot be avoided, Route B is dropped and Route A alone ships. This is a legitimate outcome, not a failure.

**Pointer, pen and keyboard routes (iPad with trackpad/mouse/hardware keyboard, desktop-class).**
- `pointerType: "mouse"` or `"pen"`: hovering a token for 400 ms (CANDIDATE) shows a signature tooltip (the existing hover rule: signature text from the index, no type inference). The dwell uses a timer that exists **only while the pointer is over a token** and is cleared on leave (IX-9).
- Cmd-click (macOS/iPadOS) or Ctrl-click (others) on a token = Go to Definition directly, no sheet (extends the existing modifier intent). Because Meta/Control/Alt `keydown` is already the intent signal, the chunk is typically loaded before the click.
- Alt-click on a token opens the action sheet (right-click equivalent). **The native `contextmenu` event is never intercepted** (IX-5); Alt-click is a candidate choice and its conflict with OS/browser gestures is NOT_VERIFIED (open question Q-4).
- Keyboard: see section 5.5.

### 1.3 Action menu (the "semantic action sheet")

Opened for a token, it shows a header (token text, kind if known, e.g. `parse_url` (function)) and a vertical list of actions. Every action row is >= 48 x 48 CSS px, labelled by text (not icon alone).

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
    NavigateOn --> ChipShown: selectionchange = single identifier token (Route B, mode on)
    ChipShown --> NavigateOff: selection changes or collapses (mode was off)
    ChipShown --> NavigateOn: selection changes or collapses (mode was on)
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
| NavigateOn / NavigateOff | `selectionchange` | single identifier token inside the code region | ChipShown (returns to the mode it came from) | place chip; no focus change |
| Acknowledged | (next microtask) | - | Looking | `lookup({href,line,start,end})`, request id++ |
| Looking | reply for id n | n is the latest | SheetResult / SheetUnavailable | replies for older ids are discarded |
| any sheet state | route key changes (not caused by our jump) | - | Closed | abort per-route signal, clear in-flight |

### 1.7 First-touch race

The intent trigger fires on the first touch `pointerover` and starts loading the chunk, so on a cold chunk the first tap can arrive before the chunk exists. SPEC: the first tap in that situation is **not queued or replayed**. The toggle appears when the chunk is ready (Route A needs the toggle first anyway), so a user cannot have a Navigate-mode tap before the chunk is loaded. A Route-B chip likewise cannot appear before the chunk exists. This keeps the dormant bootstrap free of gesture logic. Cold-chunk load time on a phone is **NOT_VERIFIED** and is measured as part of the cold-start metric (`measurement-plan.md` section 3).

---

## 2. Bottom-sheet presentation (CIB-70)

### 2.1 Surface and containment

- **SH-1** One extension-owned host element (a closed shadow root, section 6) holds the toggle, the highlight, the chip and the sheet. The sheet is a sibling of the page content, `position: fixed`, `z-index` at the top of the page's stacking order. No GitHub node is moved, wrapped, styled or annotated.
- **SH-2** The sheet is **non-modal at the `peek` and `half` detents** (code behind stays scrollable and tappable; tapping another token in Navigate mode replaces the sheet content) and **modal at `full`** (focus trapped, `aria-modal="true"`; nothing is set `inert` on the page, because that would mutate GitHub's DOM. Screen-reader treatment of `aria-modal` is NOT_VERIFIED, AX-14).
- **SH-3** There is no scrim over the code at `peek`/`half`; at `full` a scrim is allowed only inside the host.

### 2.2 Responsive layouts (CSS px, CANDIDATE breakpoints; all device behaviour NOT_VERIFIED)

Measured against the **visual viewport** of the browser window (not the screen), so iPad Split View, Slide Over, Stage Manager-style windows and desktop-class narrow windows adapt without special cases. Layout is chosen by `width` and `height` of the window; no user-agent sniffing.

| Window | Layout | Detents |
|---|---|---|
| Portrait phone (`width < 600`) | Bottom sheet, full width, rounded top corners, grab handle | `peek` 30% of height (min 160), `half` 55%, `full` 92% (leaves the status area; respects `env(safe-area-inset-*)`) |
| Landscape phone (`height < 500`) | **Side sheet** on the trailing edge, `width: min(46%, 420px)`, full height minus safe areas, so the code stays visible beside it | `peek` is a 56 px tall header-only bar docked bottom-trailing; `half`/`full` = the side panel (one detent) |
| Tablet (`600 <= width < 1024`) | Bottom sheet, `width: min(100%, 560px)` centered or trailing | as portrait phone |
| Wide (`width >= 1024`, iPad landscape, split view wide pane) | Floating card, trailing-bottom, `width: 420px`, `max-height: 70%` | `half` and `full` only; drag is optional because pointer/keyboard users have the buttons |

Rotation or window resize re-evaluates layout from the visual viewport with a `resize` listener on `visualViewport` that exists **only while the sheet is open** (IX-9). The sheet keeps its logical detent and the scroll position of its list across relayout.

### 2.3 Detents and drag

- Handle: a 48 x 24 CSS px hit area (visually thinner) at the top, the only element with `touch-action: none` (IX-8). Pointer events with `setPointerCapture`; velocity from the last two `pointermove` samples; release snaps to the nearest detent, or to the next one in the fling direction when speed exceeds 0.5 px/ms (CANDIDATE). Drag below `peek` closes.
- Content: `overflow-y: auto; overscroll-behavior: contain; touch-action: pan-y`. When the content is scrolled to top, a downward drag **on the content** does not move the sheet (it only scrolls); only the handle and header move the sheet. This avoids the nested-scroll fight and keeps native scrolling.
- **Dragging is never the only way**: header carries three buttons, "Expand", "Collapse" and "Close" (WCAG 2.5.7 dragging alternative, 2.5.1). Buttons are >= 48 px.
- Animation: transform/opacity only, 180 ms ease-out CANDIDATE, **removed entirely under `prefers-reduced-motion: reduce`** (the sheet then jumps between detents).
- Software keyboard: the MVP1.2 sheet has **no text input**, so it never summons the on-screen keyboard. If a later filter field is added, the sheet must resize with `visualViewport` and this section is reopened. (The page's own hidden textarea may raise the keyboard on a tap; that is GitHub's behaviour, NOT_VERIFIED, see 1.5.)
- Pinch zoom: the sheet is `position: fixed` in the layout viewport and sized from the visual viewport at open and on resize; it is not counter-scaled against the user's zoom (that would fight the gesture). Behaviour under pinch is NOT_VERIFIED and has an explicit device test (D-6).

### 2.4 Pointer, right-click and hardware keyboard on tablets

| Input | Behaviour |
|---|---|
| Hover (mouse/trackpad) | Signature tooltip after 400 ms dwell (1.2). WCAG 1.4.13: dismissible with Esc, hoverable (pointer can move onto it), persistent until dismissed or pointer leaves both. |
| Cmd/Ctrl-click | Go to Definition directly (no sheet; ambiguous results open the picker). |
| Alt-click | Opens the action sheet (right-click equivalent). `contextmenu` itself is untouched. |
| Right-click | Native context menu only (IX-5). |
| Trackpad two-finger scroll, pinch | Native. |
| `Esc` | Closes the tooltip first, then the sheet; focus returns per 5.2. |

---

## 3. Results content (CIB-70)

### 3.1 Sheet anatomy (top to bottom)

1. Grab handle (drag area) and header row: back chip (only when the history stack has an entry, 4.2), title (token text and kind), snapshot chip (short SHA, 7 characters, from the reply), Expand/Collapse, Close.
2. State banner (3.4), a single line with an icon, a short label and detail.
3. Action list (1.3) or the active view (picker, usages, peek, signature).
4. Footer status line (an `aria-live="polite"` region, 5.3).

### 3.2 Loading

The skeleton is shown in the acknowledgement frame (1.4). If a reply has not arrived after 400 ms (CANDIDATE) the banner shows "Looking up..." with no animated spinner under reduced motion (a static label). **No loading state ever lasts longer than 8 seconds** (CANDIDATE): then the state becomes `unavailable` (3.4) and the request is cancelled. Both bounds are decided by comparing timestamps when the reply or the next user event arrives, and by a single timer armed only while a request is in flight and cleared on reply, cancel or close.

### 3.3 Usages view (Find usages)

**3.3.1 Data model of a page.** The transport returns, for a symbol and snapshot id, an ordered list of occurrences `{path, line, start, end}` (UTF-16 columns, ADR-0004), already excluding the declaration site, plus the total count if the index knows it, plus a cursor for the next page. No source text is in the page; text is fetched per row (3.3.4).

**3.3.2 Grouping and order (deterministic, so tests can fix expected output).**
- Primary key: **file path** (one group per file). Group header: the path (directory prefix de-emphasised, file name emphasised) and the occurrence count in that file.
- Group order: the **current file first**, then the remaining files by path, UTF-16 code unit order.
- Row order within a group: ascending `line`, then `start`.
- No second grouping level in MVP1.2. Grouping by usage kind (call, read, write, import) is **not offered**: the index does not store kinds (ADR-0006/0007 store positions), and inventing them would be a guess. Import/export specifier tokens are included as usages as ADR-0004 requires; they are shown in the same list.

**3.3.3 Pagination and "first page".**
- **Page size 20 occurrences** (CANDIDATE), in order, never splitting an occurrence, so a page may end mid-group; the next page continues the same group.
- **"First page" for the B6 budget (answers OQ-6 as a proposal, needs founder confirmation, Q-1):** the first 20 occurrences in the order of 3.3.2 plus the group headers and counts for the files they belong to, delivered as positions only. **Line context is not part of the first-page clock**, because the founder's decision makes it an on-demand fetch (3.3.4). B6 (warm, P95 <= 150 ms) therefore measures `tap on "Find usages"` to `first 20 rows painted with positions (path:line)`, and the line-text fetch is measured separately as B6b (informational, no budget proposed here). Proposing a budget for B6b without a measurement would invent a number.
- Next pages: an explicit **"Show 20 more"** button (>= 48 px, count remaining if known). **No infinite scroll and no scroll-triggered fetching**, so there is no observer to leave running and no unexpected page load for a screen-reader user.
- Total unknown: the header says "20 shown" rather than a count. Never "of N" unless N is exact.
- Large results: after 5 pages (100 rows, CANDIDATE) the button text becomes "Show 20 more (list is long)" with no cap; the memory cost per page is bounded because rows are plain strings.

**3.3.4 On-demand line context.** For each **visible** row the sheet requests the line text (and, for a window, the match offsets) from the local snapshot via the service worker; rows not yet visible are fetched when they scroll into the visible part of the sheet list (a `scroll` listener on the sheet list, active only while the list is shown, evaluated with row offsets; no `IntersectionObserver` is created). Requests are batched per visible set (at most one in flight); results are cached in memory for the life of the sheet. Rendering uses `textContent` only, never `innerHTML`; text is cut to a window of 160 UTF-16 units around the match with ellipses, the match is marked with an element (`<mark>`-equivalent with an accessible text alternative, not colour alone). A row whose context is not yet available shows `path:line` and a placeholder; it is still tappable and correct, because the target is the position, not the text. If the snapshot can no longer supply the line (snapshot gone or text mismatch with the stored hash), the row shows `path:line` and "line text unavailable" and a one-time footer note; positions are **not** displayed as verified. Privacy: the text comes from the local snapshot, no new host is contacted (founder row 2).

**3.3.5 Row activation.** Tap on a row navigates to `path#L<line>` of the **same snapshot SHA** (ADR-0004) and records a history entry (4.1). The tap target is the whole row (>= 48 px high, full width). Rows are separate from group header toggles: a group header is a disclosure button (`aria-expanded`), expanded by default for the first group, collapsed for the rest when there are more than 5 groups (CANDIDATE) so a long list is skimmable.

### 3.4 Result states (distinct copy, icon shape and treatment)

State is signalled by **icon shape + label text + banner position**, never by colour alone (WCAG 1.4.1). Colours below are only an additional cue. All copy is a CANDIDATE and must be reviewed for plain language.

| State | When | Banner copy | Icon / treatment | Content shown | Actions |
|---|---|---|---|---|---|
| `resolved` | Classified reply with exactly one definition (or the usages list is complete as far as the index knows) in the page's snapshot | "Definition" / "Usages in this snapshot" | filled circle with check, neutral/positive | target path:line, signature if known | all actions of 1.3 that apply |
| `ambiguous` | Several declarations are all correct answers (overloads, multiple declarations; ADR-0004 rule 1) | "2 declarations. Pick one." (N from the reply) | stacked-squares icon, neutral | a picker: one row per candidate: path:line + signature, **in the index order, not ranked as best** | Go to (per row), Peek (per row) |
| `partial` | The answer is correct as far as it goes but the index states a limit: some files were not analysed (parse failure, size cap, snapshot truncated), or the page budget stopped the listing | "Partial: usages from 41 of 44 indexed files." (numbers only if the reply carries them, else "Partial results.") | half-filled circle, caution | the results that exist, plus a "What's missing" disclosure that lists skipped file paths if provided | usual actions; never says "no more" |
| `stale` | The service worker reports an identity mismatch (ADR-0008 `stale`), or the page's route changed under an open sheet (3.5) | "These results are for another version (abc1234). This page is def5678." | clock/refresh icon, caution | **nothing from the stale result is shown** (3.5) | "Look up again", "Close" |
| `unresolved` | The analyzer abstained: unresolved import, missing dependency, dynamic access, alias that does not resolve (ADR-0004 abstain rows; founder row 3) | "Can't resolve this name. It is not defined inside this repository snapshot." | slashed-circle icon, neutral (this is a correct abstention, not an error) | the token and the **reason class** if the reply gives one ("import not found in snapshot", "dynamic access") | "Copy name", "Close". **No search, no lexical match list, no "did you mean"** (IX-3, ADR-0004) |
| `external` | Symbol is outside the snapshot (stdlib, `node_modules`, typeshed; ADR-0004 rule 5) | "External symbol. Not part of this repository." | box-with-arrow-out icon, neutral | signature only if the index already holds it | "Signature" if present, "Close" |
| `unindexed` | No index for this SHA | "This version isn't indexed yet." | empty-database icon, neutral | explanation | A single **"Index this version"** button that starts the *consented* indexing flow defined elsewhere (CIB-26/33). **No unsolicited indexing** (founder row 9). Flow UI (progress, cancel <= 250 ms) is out of scope here. |
| `unavailable` | Transport failed, service worker or offscreen unavailable, load bound exceeded, analyzer unsupported on this browser | "Navigation isn't available right now." | plug-with-slash icon, caution | nothing | "Try again", "Close" |
| `refused` | The service worker refused the request (permission / validation, existing `refused` outcome) | "This page can't be looked up." | lock icon, neutral | nothing | "Close" |
| `unsupported-dom` | Hit test returned `unsupported-dom` (GitHub changed markup) | "This page's layout isn't recognised." | question-in-square icon, caution | nothing | "Close". Drift is expected (V4), so the copy is honest and brief. |
| `no-symbol` | The classified reply says the token is a keyword, string, number or comment | **no sheet is opened** | n/a | n/a | n/a |

**Mapping to ADR-0008 `QueryOutcome` (the reply type the UI consumes; ADR-0008 is PROPOSED, not accepted).** The UI states are a presentation of the outcome, not a second taxonomy:

| UI state | ADR-0008 source | Gap / proposed ADR extension |
|---|---|---|
| `resolved` | `{kind:"resolved", value}` as seen by the page: a verdict plus a non-authoritative `display` field (3.5); the ADR-0008 `binding` stays inside the service worker | none |
| `ambiguous` | `{kind:"ambiguous", candidates}` (verdict + `display`) | none |
| `partial` | `{kind:"partial", value, missing: PartialReason[]}` (verdict + `display`) | `PartialReason` set is a pending ADR-0008 amendment (tracked under its "Required amendments before ACCEPTED"); the banner copy needs reasons that map to user text (parse failure, size cap, truncated snapshot, not covered) |
| `stale` | `{kind:"stale"}` produced by the service worker (ADR-0008 `wanted`/`have` stay in the worker) | none (no rows) |
| `unresolved` | `{kind:"unresolved", reason: "import-unresolved" or "dynamic"}` | none |
| `external` | `{kind:"unresolved", reason:"external"}` | none; displayed as its own state because the copy differs (ADR-0004 rule 5) |
| `no-symbol` (no sheet) | `{kind:"unresolved", reason:"no-symbol"}` | none |
| `unindexed` | provider reply `unresolved` with reason `no-index` (ADR-0008 provider interface) | the lookup-level `unresolved.reason` union has no `no-index` or `not-covered`: **extend it** (or return `unavailable`/`refused` with a reason the UI maps) |
| `unavailable` | `{kind:"refused", reason:"unavailable"}` on the lookup path, or transport closed/timeout mapped to `unavailable` (`lookup.ts`) | ADR-0008 uses `refused` for both policy refusal and unavailability on the lookup path; the UI needs them apart (retry offered only for unavailable): **split the reason** |
| `refused` | `{kind:"refused", reason: RefusalReason}` | none |
| `unsupported-dom` | not a `QueryOutcome`: produced by the content script's own hit test (`domHit.ts`) before any lookup | stays a chunk-level outcome |


**Pending ADR amendments.** The extensions named in the "Gap" column (`no-index`/`not-covered` reasons, the `unavailable` versus `refused` split, the `PartialReason` set) are tracked in ADR-0008 under "Required amendments before ACCEPTED"; this spec depends on them and does not define them.

Rules:
- **UX-S1 Abstention is a first-class, honest state.** `unresolved` and `external` are never rendered as a failure banner or an empty list: they say what is known. The copy never contains "no usages", because an unresolved name has *unknown* usages.
- **UX-S2** "No results" for a *resolved* symbol with zero usages says "No usages found in this snapshot" (not "none exist", because recall is a target, not a guarantee).
- **UX-S3** `partial` is never collapsed into `resolved`: if the transport cannot say whether the list is complete, it is `partial`-unknown and the banner reads "Results may be incomplete".
- **UX-S4** Every state has a distinct `data-state` attribute inside the shadow tree (for tests, 7.1) and a distinct accessible announcement (5.3).

### 3.5 Stale-snapshot refusal

> Superseded in part by ADR-0013: the page may send one untrusted observed-commit hint; the worker refuses with `stale` on mismatch and the content side checks the reply `sha` and `path` exactly.

- **Who decides.** Snapshot identity is decided by the **service worker**, not the page. For a branch or tag URL the page cannot know the SHA (it must not treat one read from the DOM as authoritative, threat model T3; ADR-0013 allows one untrusted page-observed hint that can only make the worker refuse); the worker parses the href, resolves and verifies the commit, and builds the key itself (`messages.ts`, ADR-0002 decision 2). The page therefore never compares SHAs on its own authority.
- **What a reply carries (SW is the sole authority).** ADR-0008 5.4 does not return a `SnapshotBinding` to the content script, and this spec follows it. The page receives a **verdict** (`resolved`, `ambiguous`, `partial`, `stale`, `unresolved`, `refused`/`unavailable`) plus a **non-authoritative `display` field** (short SHA of 7 characters, repo/ref label) used only for UI chips such as the snapshot chip. `display` is never used to decide what is rendered or navigated to.
- **UX-S5 Render only on a service-worker verdict.** The sheet renders rows only for a `resolved`, `ambiguous` or `partial` verdict. A `stale` verdict renders the `stale` state with zero rows and no enabled row action. **A reply with no verdict, an unknown `kind`, or a malformed shape is `refused` (if the worker answered) or `unavailable` (closed port, timeout), never rendered as results.** The page never compares snapshot keys.
- **Defence in depth, page side (non-authoritative).** When the route's URL carries a 40-hex SHA claim (`route.sha`), the sheet may sanity-check it by checking that the 7-character `display.shortSha` (ADR `DisplayLabel.shortSha`) equals the prefix of `route.sha` (40-hex); a mismatch only downgrades the display to the `stale` state, a match proves nothing, and the worker's verdict stands. For branch/tag URLs no page-side check exists.
- **Route changes.** The sheet is closed or marked `stale` when the Navigation API reports a different `routeKey` while it is open (page-observable event); a route change to a different *file in the same repo and ref* closes the sheet unless caused by our own jump (4.1). A jump keeps the originating display label and token position; a Back to that entry re-requests rather than reusing the old answer when the worker reports a different key.
- "Look up again" re-sends the lookup if the token is still on the page and never reuses the stale answer. If there is no index for the new SHA the outcome is `unresolved` with reason `no-index` (mapped to the `unindexed` state, 3.4).
- A mismatch is expected when the user soft-navigates to another commit, or a branch moves, while a request is in flight (replies for an older request id are discarded anyway, 1.6); the check guards against a result for another snapshot ever being displayed (ADR-0004 rule 4; CIB-70 acceptance "wrong-snapshot results refused").
- **Message contract amendment needed (T2):** `parseRequest` today accepts only `{kind:"defShard", href}`. A lookup message (`href`, `line`, `start`, `end`), a references-page message (symbol handle from a previous reply, cursor) and a line-context message (path, line from a previous reply) are new kinds that must keep the rule that the page sends no key and no DOM text, and no SHA except the single optional `observed` hint of ADR-0013 (the 40-hex `currentOid` the page's own embedded data shows, read by the lazy chunk; untrusted, it can only make the worker refuse); the worker re-derives the snapshot for every kind. (Superseded: an earlier draft said the page sends no SHA at all.)

---

## 4. Navigation history, restore and soft navigation (CIB-70)

### 4.1 The jump stack (separate from the browser history)

- **NV-1** The extension keeps an in-memory **jump stack** per tab: a list of entries, maximum 20 (CANDIDATE), cleared when the repository or snapshot changes. It is not persisted (no `storage` permission; also avoids storing code locations).
- An entry is recorded **at the moment a jump leaves the current position** (Go to Definition, usage row, peek-to-open) and contains:

| Field | Meaning |
|---|---|
| `snapshotId`, `path` | where we were; `snapshotId` is a **page-local, display-only** label (from `display`), never a key and never used to decide staleness (the service worker decides, 3.5) |
| `origin` | `{line, start, end}` of the token that was tapped (UTF-16 columns, from the hit test) |
| `selection` | the user's selection at the time, **as line/column offsets** `{startLine,startCol,endLine,endCol}` (never as DOM nodes, which GitHub re-renders); null if collapsed |
| `scroll.vertical` | `{anchorLine, anchorOffsetPx}`: the first fully visible line number and how many px it is scrolled past, plus raw `scrollY` as fallback |
| `scroll.horizontal` | `scrollLeft` of the nearest horizontally scrollable ancestor of the code region (found by walking ancestors with `scrollWidth > clientWidth` and an `overflow-x` of auto/scroll at record time) and the raw window `scrollX`; plus the **column of the origin token** as the semantic anchor |
| `sheet` | which view was open (actions / usages), detent, page count, list scroll, the symbol id; so Back returns to the usages list, not to nothing |
| `navKey` | the Navigation API `currentEntry.key` of the page at record time (Navigation API only; the whole feature is dormant without it, `routeWatch.ts`) |

### 4.2 Back semantics

Three different "back"s exist and are kept separate so nothing is hijacked:

1. **Browser/OS Back** (swipe, Android back, toolbar): **never intercepted**; no `pushState`/`replaceState` is added to fake history entries; no `popstate` is cancelled. A cross-file jump is a normal GitHub navigation to `...#L<line>`, so system Back is a normal Back to the origin file. When the page returns to an entry whose `navKey` matches a jump-stack entry, the extension *restores* (4.3). If the sheet is open when the user presses system Back, the sheet closes because the route changed; the system Back is **not** consumed to close the sheet (an open sheet is closable with its Close button, `Esc`, swipe).
2. **Sheet "Back to <origin>" chip** (header, shown when the stack is non-empty): pops the stack and returns to the previous position: same-file: scroll in place; cross-file: navigate to that entry's URL. It restores the sheet view (e.g. the usages list) when the entry had one open.
3. **Same-file jumps** scroll in place and push **no browser history entry** (ADR-0004: "same-file targets scroll in place"); the chip in (2) is the way back. Whether a `#L<line>` entry should also be added for shareability is open question Q-5.

### 4.3 Restore rules (position correctness first)

**NV-2** Restore is ordered by semantic anchors, then pixels:
1. Wait for the code view to be ready: `#read-only-cursor-text-area` and `.react-code-lines` present and the origin line (`[data-line-number=N]`) rendered. GitHub's react view may render only part of a long file (windowing, **NOT_VERIFIED**), in which case the target line is requested by scrolling toward `anchorLine`, and restore completes once the line element exists. No polling: the wait uses the existing route/Navigation events plus one `requestAnimationFrame` chain **bounded to 10 frames** (CANDIDATE), then gives up silently (page left as GitHub rendered it; a one-line footer note "Couldn't restore your position" in the sheet if it is open).
2. Vertical: scroll so `anchorLine` is at the recorded offset; else raw `scrollY`.
3. Horizontal: set `scrollLeft` on the same ancestor found by the **same rule** (the element identity is not stored; the rule is re-run), else window `scrollX`. Then **verify**: the origin token's column must be inside the visible horizontal range; if not, scroll horizontally just enough to reveal it (`inline: "nearest"` semantics). Pixel `scrollLeft` is best-effort because font size, zoom or wrapping settings may have changed since; the column anchor is authoritative.
4. Selection: re-create the user's selection from `{line,col}` offsets **only if the lines still exist and `data-code-text` (when present) still matches the recorded line text hash**; otherwise skip it and do not guess. Restoring a selection is intended not to show the OS callout or steal focus (**NOT_VERIFIED**: whether programmatic selection raises the callout or handles on iOS/Android is unknown, D-10); it uses `Selection.setBaseAndExtent` on the resolved text nodes. If this cannot be done safely it is skipped (selection restore is "relevant selection" in CIB-70; acceptance is "restores when the lines match, never wrong").
5. Highlight: the origin token is briefly outlined (extension host highlight, 600 ms, none under reduced motion; shown without animation) so the reader sees where they were.

**NV-3 Landing on a target** (definition or usage): scroll the target line to about one third from the top of the visible area (CANDIDATE), horizontally reveal the target column, highlight it in the host. Nothing in GitHub's DOM is touched. If the line is not rendered (windowed) the same bounded wait as above applies, then falls back to the URL's own `#L<line>` behaviour of GitHub (not ours).

### 4.4 Soft navigation (Turbo / React)

- **NV-4** Route changes are observed only through the Navigation API (`window.navigation`, `currententrychange`) via the existing `watchRoute` (ADR-0002, `routeWatch.ts`, oss-reuse T5). **Turbo/`soft-nav:*` events are not used** in this spec; supporting browsers without the Navigation API (Firefox < 147; DOC D9) means the feature is **dormant and silent** there. A fallback on Turbo events needs a spike and an ADR amendment first (oss-reuse T5) and is out of scope.
- `routeKey` ignores the fragment, so `#L10` changes are not new routes (existing). The jump stack therefore treats a `#L` update as the same page (no teardown), and a different `routeKey` as a new page.
- On a new route: the per-route `AbortController` is aborted (listeners, in-flight request, host highlight removed), the sheet closes unless the navigation was caused by a jump of ours, in which case the results view is kept in the stack and shown again by Back (4.2).
- GitHub re-renders the code view after a soft navigation, so every node reference is discarded and rediscovered by selector; no node is cached across routes (a DOM test asserts the chunk holds no reference to a removed line element).
- Soft navigation to a **different snapshot** (SHA change) clears the stack (4.1) and marks any open sheet `stale` (3.5).

### 4.5 Failure modes

| Case | Behaviour |
|---|---|
| Entry's snapshot is no longer the page's | Stack entry dropped; chip hidden. |
| Restore finds the origin line missing (file changed, e.g. branch URL) | Land on the nearest line number, footer note, no selection restore. |
| Navigation API absent | No stack, no sheet; dormant. |
| Chunk reloaded (extension update) during use | Stack lost; the page is unaffected. |

---

## 5. Accessibility (CIB-71)

Target: **WCAG 2.2 Level AA** for the extension-owned UI (toggle, chip, highlight, tooltip, sheet). GitHub's own page is out of scope (we do not own it); our additions must not make it worse (no focus theft, no obscured focus, no new keyboard trap). Real assistive-technology behaviour is NOT_VERIFIED throughout.

### 5.1 Targets, text and contrast

- **AX-1 Target size:** every interactive control in the host is >= **44 x 44 pt** (iOS convention) / **48 x 48 dp** (Android), implemented as 48 x 48 CSS px minimum with >= 8 CSS px between adjacent targets. This is stricter than WCAG 2.5.8 (24 CSS px), deliberately. The grab handle hit area is 48 x 24 and is accompanied by 48 px buttons.
- **AX-2 Contrast:** text >= 4.5:1, large text and UI component boundaries/icons >= 3:1 (1.4.3, 1.4.11), in light, dark and forced-colors. Colours are CSS custom properties in the shadow root; `forced-colors: active` uses system colours (`CanvasText`, `Canvas`, `Highlight`, `LinkText`) and borders instead of fills so state remains visible.
- **AX-3 Theme source:** `prefers-color-scheme` and `forced-colors` only. Reading GitHub's own theme attribute would extend the "nothing else in the page is read" contract (fixtures README) and is open question Q-6; until decided, a mismatch between OS theme and the GitHub theme is possible (NOT_VERIFIED, cosmetic).
- **AX-4 Larger text / dynamic type:** all sizes in `rem`/`em`; no fixed `height` on text containers (use `min-height`); body text base `1rem`, `line-height >= 1.5`. As progressive enhancement the base font may use the platform text-style keyword (`font: -apple-system-body`) so iOS text-size settings are honoured; whether it behaves as expected in an extension shadow root on iOS/iPadOS is NOT_VERIFIED, and Android font scale and browser "text zoom" are tested by protocol D-7. Layout must pass at **200% text** and **320 CSS px width reflow** without horizontal scrolling inside the sheet (1.4.4, 1.4.10; CIB-71 "no horizontal scroll regressions at large text"). Code-line context rows wrap (`white-space: pre-wrap; overflow-wrap: anywhere`) because they are a **display copy**; the source view itself is never re-wrapped (OF-1).
- **AX-5 Text spacing:** the sheet tolerates user-overridden line height 1.5, paragraph/letter/word spacing (1.4.12) without clipping.
- **AX-6 Orientation:** no orientation lock (1.3.4); portrait and landscape layouts per 2.2.
- **AX-7 Motion:** every transition is gated by `prefers-reduced-motion`; no flashing; no looping animation at all, so there is nothing to pause (2.2.2).

### 5.2 Focus order, roles and labels

| Element | Role / label | Notes |
|---|---|---|
| Host container | `role="region"` `aria-label="Code navigation"` (the toggle and chip live here; present only when mounted) | one landmark, never `main` |
| Navigate toggle | `<button aria-pressed>` "Navigate" (visible text; the accessible name contains the visible label, 2.5.3) | focusable, tab order: after the sheet if open, else last in the host |
| Selection chip | `<button>` "Navigate to <token>" | appears only on a real selection; **does not take focus** on appearance (3.2.1/3.2.2: no context change on focus) |
| Sheet | `role="dialog"`, `aria-labelledby` = title, `aria-modal` per SH-2 | title is `tabindex="-1"` and receives focus on open |
| Banner | inside the title region; `data-state` per 3.4; text **is** the state name, not colour | |
| Action list | `role="list"` of buttons (actions) or `role="listbox"` only if arrow-key navigation is implemented; MVP: plain buttons in DOM order | each row a `<button>` with name "Go to Definition, `path` line N" |
| Group header | `<button aria-expanded aria-controls>` named "`path`, N usages" | |
| Usage row | `<button>` named "`path` line N: `context`" (context truncated to 120 characters for the name; full text in the visible content) | |
| Detent controls | buttons "Expand", "Collapse", "Close" | with `aria-expanded`-like state expressed in the title text: "Half height" (no custom roles) |
| Live region | one `aria-live="polite"` `aria-atomic="true"` status element in the host | see 5.3 |

- **AX-8 Focus on open:** when the sheet opens (any route) focus moves to the sheet title (`tabindex=-1`). Not moved earlier, not stolen on `loading -> result` transitions (updates are announced, 5.3).
- **AX-9 Focus return:** on close, focus returns to the element focused before open if it is still connected, else to the Navigate toggle, else is left (never forced into the page's code). Route-B chip origin: return to the previously focused element or nothing.
- **AX-10 Focus order** inside the sheet follows DOM order, and visual order matches it (2.4.3): title, then header buttons (Expand/Collapse/Close, so keyboard and switch users reach Close within 3 Tab presses), then the primary action, other actions, the list (groups then rows) and "Show 20 more".
- **AX-11 Focus not obscured (2.4.11):** when the sheet is at `half`/`full` over the viewport and focus returns to a page control, the page control must not be hidden entirely behind the sheet: on focus of any page element the sheet, if open and non-modal, collapses to `peek` if the focused element's rect intersects it (a `focusin` listener on `document`, present only while the sheet is open). **The same check applies to the Navigate toggle, the chip and the tooltip**: if a page element receiving focus would be fully covered by any host element, the toggle moves to the opposite bottom corner; if both corners cover it the toggle is hidden until focus leaves that element, and the keyboard chord (5.5) remains available. NOT_VERIFIED on real pages.
- **AX-12 Trap rules:** modal state (`full`) traps Tab within the sheet and `Esc` always closes (2.1.2: never a trap). At `peek`/`half` there is no trap.
- **AX-13 Pointer gestures (2.5.1, 2.5.7):** every drag has a button alternative; pointer cancellation (2.5.2): actions fire on `pointerup`/`click`, abortable by moving off the control; `down` events never trigger an action (our Route A tap activates on `pointerup` only).
- **AX-14 Status:** see 5.3. `aria-modal` support in VoiceOver/TalkBack is NOT_VERIFIED; if unreliable, `full` falls back to non-modal with the same focus order and the page remains reachable.

### 5.3 Screen-reader behaviour (VoiceOver, TalkBack): spec only, NOT_VERIFIED

- **Announcements** (single polite live region; text replaced, not appended, to avoid chatter): `loading`: "Looking up `token`"; `resolved`: "Definition: `file`, line N"; `ambiguous`: "N declarations found"; usages: "N usages shown, M more available" (N exact only when known); `partial`: "Partial results"; `stale`: "Results are for another version"; `unresolved`: "Can't resolve `token`. Not defined in this repository"; `external`: "External symbol"; `unindexed`: "This version isn't indexed"; `unavailable`: "Navigation isn't available". On navigating to a target: "Moved to `file`, line N" announced after scroll, before highlight.
- **Activation without a pointer-event tap.** VoiceOver's and TalkBack's double-tap delivers a synthesized click, and **both its event sequence and its coordinates are NOT_VERIFIED and may be bogus (for example 0,0 or the element centre)**. The first draft's click fallback bypassed the 350 ms / 8 px gates and is **removed**: a click with unknown coordinates cannot identify a token, and guessing one violates IX-3. SPEC: no click-based activation exists. The screen-reader and keyboard activation paths are (1) Route B: select a word with the screen reader's text selection or with keyboard selection of the code region, and the chip (a real button, reachable by focus order) opens the sheet, and (2) the keyboard chord of 5.5 on that same selection. If neither works on a device, D-8 records FAIL and the finding goes to the ticket; a click path may be reintroduced only with a measured, token-bearing target (a click whose `target` is inside a line AND whose coordinates fall inside that target's client rect AND that passes conditions 2-5 of 1.4) after D-8 shows what the events really are.
- Code is announced by the browser from GitHub's DOM, not by us.

### 5.4 Reduced motion, high contrast, voice and switch

Reduced motion (AX-7); forced-colors (AX-2); no timing-dependent interaction other than the 8 s load bound, which ends in a stated state (2.2.1 is not triggered because the user gets the `unavailable` state and "Try again"); Voice Control / Switch Control: all actions are buttons with visible text equal to the accessible name (2.5.3).

### 5.5 Keyboard (iPad hardware keyboard, desktop)

Only keys that cannot collide with GitHub's single-key shortcuts or the OS are used, and **only while the sheet or toggle has focus**, except one chord:

| Key | Context | Action |
|---|---|---|
| `Tab` / `Shift+Tab` | sheet | focus order 5.2 (`full`: trapped) |
| `Enter` / `Space` | any button | activate (native) |
| `Esc` | tooltip, sheet | close (tooltip first) |
| `ArrowUp`/`ArrowDown` | usage list | move between rows (roving `tabindex`) **only if** the list is a listbox; otherwise not implemented in MVP1.2 |
| `Cmd/Ctrl + Shift + Enter` | page, with a non-collapsed selection that is exactly one identifier token in the code region | open the action sheet for the selection (candidate; conflicts with browser or VoiceOver shortcuts NOT_VERIFIED, Q-4). `Ctrl+Option` combinations are **avoided** because they are the VoiceOver modifier. |
| `Cmd/Ctrl + click`, `Alt + click` | token | 1.2 |

GitHub's own shortcuts remain untouched: no global single-key shortcut is added and no `keydown` is prevented outside the host (IX-4).

### 5.6 WCAG 2.2 AA checklist and test plan

`A` = automated DOM/CSS test on fixtures (7.1); `M` = manual, real device (7.3); `N` = not applicable. **Nothing below is PASS today.** Initial status of every row is NOT_RUN; rows marked `M` can never be PASS from fixtures alone and stay NOT_VERIFIED until a real-device record exists.

| SC | Applies to | Method | Test |
|---|---|---|---|
| 1.1.1 Non-text content | icons | A | every icon has text or `aria-hidden` + adjacent text |
| 1.3.1 Info and relationships | sheet structure, group headers | A | roles/names per 5.2 |
| 1.3.4 Orientation | layouts | A (CSS) + M | no orientation media-lock; D-3 |
| 1.4.1 Use of colour | states | A | each `data-state` has distinct icon and text; screenshot-free check by attribute |
| 1.4.3 / 1.4.11 Contrast | text, controls | A | computed colour pairs from tokens (light, dark, forced) |
| 1.4.4 Resize text | sheet | A (rem units) + M | D-7 at 200% |
| 1.4.10 Reflow | sheet at 320 px | A (no fixed widths; layout test needs a real browser, so also M) | D-7 |
| 1.4.12 Text spacing | rows | M | D-7 |
| 1.4.13 Content on hover | tooltip | A | dismiss, hover, persist behaviours |
| 2.1.1 Keyboard | all controls | A | every control reachable and operable |
| 2.1.2 No keyboard trap | modal | A | Esc closes, Tab cycles |
| 2.4.3 Focus order | sheet | A | DOM order test |
| 2.4.7 Focus visible | controls | A (CSS present) + M | 3:1 focus ring |
| 2.4.11 Focus not obscured | sheet vs page | M | D-9 |
| 2.5.1 Pointer gestures | drag | A | button alternatives exist |
| 2.5.2 Pointer cancellation | tap | A | activation on up only; abort on move |
| 2.5.3 Label in name | buttons | A | name contains visible text |
| 2.5.7 Dragging movements | drag | A | same |
| 2.5.8 Target size (minimum) | all | A (min-size style) + M | we require 48 px (AX-1) |
| 3.2.1 / 3.2.2 On focus / on input | chip, toggle | A | no context change on focus |
| 4.1.2 Name, role, value | all | A | roles per table |
| 4.1.3 Status messages | live region | A (region present, text set) + M | D-8 |
| 2.3.1 Three flashes | n/a | N | no flashing |
| 2.2.2 Pause, stop, hide | n/a | N | no moving content (AX-7) |

**Automated tooling.** An axe-style engine is the natural check, but adding `axe-core` is a **new dev dependency and needs founder approval** (founder row 1 approved only `typescript`, a DOM library and `fake-indexeddb`). Until approved, the A rows are covered by repository-written structural assertions (roles, names, minimum size styles, tab order, `aria-*` presence) over the fixtures. Contrast and layout need a real rendering engine and are therefore M (or a headed-browser harness) and not claimed from happy-dom. Q-3.

---

## 6. Footprint design rules

Principle: *IDE-grade navigation. Without the IDE footprint.* The interaction layer must cost nothing on pages where it is not used and little where it is.

| ID | Rule |
|---|---|
| FP-1 | **Byte budget: the binding constraint today is the 5 KiB gz content-script gate, not 30 KiB.** `size-gate.ts` sums every built content-script file, and `entrypoints/lazy.ts` states that the lazy chunk is **not** delivered lazily (the bootstrap carries the same bytes inline, because `web_accessible_resources` and `scripting` are forbidden by the manifest lint and not authorized). Therefore every byte of interaction, sheet and CSS counts against the 5 KiB gz bootstrap gate, and the founder's decision that content-script budgets are unchanged (row 4) forbids raising it. The B2 candidate of 30 KiB gz initial content JS is **unattainable under the current gate and not a usable target**; the two cannot both be satisfied by a sheet UI. **Plain statement: until a true lazy-delivery mechanism is authorized (Q-9, NOT granted), the interaction and sheet implementation tasks (T5 onward) have a code budget of roughly what fits under 5 KiB gz minus the existing bootstrap, which this document did not measure (T1), and a full sheet with states, history and CSS will not fit; those tasks are BLOCKED, not descoped silently.** If lazy delivery is authorized, the 30 KiB candidate becomes meaningful for the deferred part, with this design allocation (not measured): hit test + lookup client ~2, interaction FSM + toggle/chip ~5, sheet ~14, CSS ~3, slack ~1, and the bootstrap stays <= 5 KiB gz. Cut order if over budget: Peek, then tooltip, then the Route B chip. |
| FP-2 | **No framework mounted per page** (no React, Preact, Lit or similar; ADR-0002 decision 1). Plain DOM construction through one small element-builder helper. No virtual DOM, no template engine, no state library. |
| FP-3 | **Lazy chunk rules and the precondition.** **PRECONDITION of T5-T15 (any task that adds interaction or sheet code): a true lazy-delivery mechanism exists, authorized by the founder (Q-9).** Candidate mechanisms (`web_accessible_resources` with dynamic URL, or `scripting.executeScript`/`registerContentScripts` from the worker) are exactly what the manifest lint forbids and what founder row 2 limits (permissions exactly `offscreen` and the codeload host); each needs a security review and separate authorization. Without it nothing beyond a minimal, measured interaction slice (T1 decides what fits under 5 KiB gz) may be implemented, and `AC-16` cannot be satisfied for the sheet. With it, the code is split into three dynamically imported units: *interaction* (FSM, toggle, chip, highlight; on first intent), *sheet* (on first activation), *peek/usages views* (on first use). The bootstrap contains no gesture, sheet or CSS code beyond the intent listeners (touch `pointerover`, modifier `keydown`, `focusin`). A unit may not import a later unit statically. |
| FP-4 | **Nothing is mounted until needed.** No host element, no stylesheet, no listener beyond the existing intent listeners until the first touch/pointer intent in the code region of a supported route; the sheet DOM does not exist until the first activation; closing the sheet removes its DOM (keep the host and toggle). |
| FP-5 | **CSS strategy.** One closed shadow root (`attachShadow({mode:"closed"})`; the reference is kept in module scope and exposed to tests through the factory) so GitHub's CSS cannot reach us and ours cannot reach GitHub's. One stylesheet, created as a constructed `CSSStyleSheet` and attached with `adoptedStyleSheets` when available, else one `<style>` element in the shadow root. Whether the page's CSP allows an inline `<style>` from an extension content script is **NOT_VERIFIED** on github.com and on each mobile browser (V4-type live check); the constructed sheet is preferred for that reason. Tokens (colours, sizes, radii) are CSS custom properties; no CSS-in-JS runtime. No `!important` against the page; no global selectors. No web fonts, no images other than inline SVG icons (<= 8 icons, shapes defined once). |
| FP-6 | **No idle work.** No `setInterval`, no polling, no `MutationObserver`, no `IntersectionObserver`/`ResizeObserver` while the sheet is closed; no `requestAnimationFrame` loop. Timers exist only during an interaction: tooltip dwell (while the pointer is on a token), the in-flight request bound (3.2) and the bounded restore frames (4.3). Each is cleared on completion/cancel/route leave. Consistent with B3/B4 and the existing `routeWatch.ts` (no polling fallback). |
| FP-7 | **Listener lifecycle.** Every `addEventListener` takes the per-route `AbortSignal`; the sheet's listeners take a child signal aborted on close. Listeners are `passive` unless they call `preventDefault`, and outside the host nothing calls `preventDefault` (IX-4). A CI scan (a new gate in the style of `src/gates/boundaries.ts`) fails the build if UI source under `src/lazy/ui/` contains `preventDefault`/`stopPropagation` outside a sheet-owned handler, a `setInterval`, a `MutationObserver`, or a network API. |
| FP-8 | **No new permission, host or telemetry.** The UI uses only the existing message channel to the service worker. No `storage`, no `scripting`, no `web_accessible_resources` (manifest lint unchanged; founder row 2). |
| FP-9 | **Memory.** Results and caches live in plain arrays/strings, are bounded (page cache <= 5 pages, line-text cache <= 200 rows, jump stack <= 20 entries) and dropped on sheet close / route change. Counted against B1 as part of the content-script share; the figure is not estimated here and is NOT_VERIFIED. |
| FP-10 | **Fail closed and quiet.** Any failure in the chunk (load, parse, exception) leaves the page as GitHub rendered it; errors are never shown as page UI and nothing is reported (matches `intent.ts`). |

---

## 7. Acceptance criteria and verification

### 7.1 Automated tests (fixtures; layout-free)

Test infrastructure today: Vitest + happy-dom 21.0.4 (SRC `apps/extension/package.json`), hand-written GitHub fixtures, **no layout engine**. Therefore tests inject a fake `CaretResolver` and a fake clock/transport, and dispatch synthetic pointer events. **Whether happy-dom constructs `PointerEvent` with `pointerType`, `isPrimary` and `timeStamp` faithfully is NOT_VERIFIED**: the first test task must check it and, if not, add a thin event factory (CIB-69 task T4). Layout-dependent behaviour (detent geometry, reflow, contrast, focus obscuring, scroll restore) is **not** claimed from these tests.

| ID | Testable acceptance criterion | Method | Feature |
|---|---|---|---|
| AC-1 | With Navigate mode off, dispatching `pointerdown/up/move/cancel` and `click` sequences on code (including on a token that would qualify in mode on) never opens a sheet, never changes `defaultPrevented`, and **no pointer or click activation listener is registered** (listener spy lists only: the intent listeners, and `selectionchange` once a touch intent occurred). Positive control in the same file: the identical sequence with mode on opens the sheet, proving the harness can observe an activation. Route B: with mode off and with mode on, a selection of exactly one identifier token shows the chip, a multi-token or collapsed selection does not | DOM test, listener spy, seeded control | CIB-69 |
| AC-2 | With mode on, a qualifying tap (<= 8 px, <= 350 ms, collapsed selection, same token, caret on an identifier) produces the acknowledgement (highlight element positioned from the token range plus a sheet in `loading` state) **while the lookup promise is still pending** (the fake transport is held unresolved), within the same synchronous task as `pointerup` handling; fake clock advance is 0 ms (<= 100 ms budget, B7 candidate; the real P95 is a device metric). Non-vacuity: a mutated handler that awaits the reply before painting makes this test fail (seeded mutation, as the repository's seeded gate tests do) | DOM test + fake clock + seeded mutation | CIB-69 |
| AC-3 | Each disqualifier yields no sheet: movement > 8 px, press > 350 ms, `pointercancel`, second pointer, non-collapsed selection, target inside `a`/`button`/`[role=button]`, gutter point, comment token, string token (via classified reply), `unsupported-dom` fixtures (`drift-*.html`) | DOM tests on `blob-python.html` and drift fixtures | CIB-69 |
| AC-4 | Regression: default GitHub link and selection behaviour preserved. Events are **real `Event` objects created `cancelable: true`** and dispatched through the registered handlers; after each of `pointerdown/up/move/cancel`, `touchstart/move/end`, `wheel`, `scroll`, `click` on `a`, `selectionchange`, `copy`, `cut`, `paste`, `contextmenu`, `dragstart`, `keydown` the test asserts `defaultPrevented === false` and that a probe listener registered AFTER ours on the same target still received the event (no stopPropagation), with mode on and off, plus an assertion that an anchor click inside the region keeps its `href` navigation default. Non-vacuity: a seeded violation (a handler that calls `preventDefault`) is injected and must make the same test and the FP-7 scan fail | DOM test + static scan with seeded violation | CIB-69 |
| AC-5 | Teardown: after `setRoute(null)` and after mode-off, add/remove spies balance; no timers pending (fake timers `getTimerCount() === 0`) | DOM test | CIB-69 |
| AC-6 | Action rows follow 1.3: absent actions are omitted; Peek only for one resolved definition; Signature only if provided. **Find usages row**: the test is parameterized by one constant `FIND_REFERENCES_ROW` that encodes the Q-2 outcome: until Q-2 is decided both rows ("Find References" and "Find usages") are shown and call the same action; if the founder picks one row, the constant is flipped and the test asserts exactly one row | DOM test on reply fixtures | CIB-69 |
| AC-7 | Each state of 3.4 renders its own `data-state`, banner text, icon id and action set; `unresolved` renders no result list and no search affordance; `no-symbol` opens nothing | table-driven DOM test, one case per state | CIB-70 |
| AC-8 | Stale refusal with the service worker as sole authority: (a) a fake transport returning the `stale` verdict renders the `stale` state with zero rows and zero enabled row actions; (b) a reply with no verdict, an unknown `kind` or a malformed shape renders `refused` (worker answered) or `unavailable` (port closed/timeout) and zero rows; (c) the page performs **no** snapshot-key comparison for branch URLs (assert none attempted), and for a 40-hex URL a `display.shortSha` prefix mismatch can only downgrade to `stale`, never upgrade a `stale`/`refused` verdict; (d) a `display` field is never used to build a navigation target. Positive control: a `resolved` verdict with matching `display.shortSha` renders rows | DOM test | CIB-70 |
| AC-9 | Grouping/order/page size: given a fixed occurrence list, groups are current file first then path order, rows ascending, page 1 has exactly 20 rows, "Show 20 more" appends exactly the next 20 without reordering, no "of N" when total unknown | DOM test with fixed arrays | CIB-70 |
| AC-10 | Line context is requested only for visible rows, at most one request in flight, rendered via `textContent` (a row containing `<img onerror>` text renders as text), cut to 160 units around the match | DOM test with a fake transport | CIB-70 |
| AC-11 | Jump stack: record/pop, max 20, cleared on snapshot change, entry holds semantic anchors (line/col offsets) and **no DOM node references** | unit test over the stack module | CIB-70 |
| AC-12 | Restore ordering (4.3) is exercised with a fake scroller: anchor line first, horizontal reveal of the origin column, selection restore only when the line text hash matches, skipped otherwise (assert no `setBaseAndExtent` call) | DOM test with spies | CIB-70 |
| AC-13 | Soft navigation: fake `navigation.currententrychange` with a different `routeKey` closes the sheet, aborts the request (no late render), and a `#L` change does not; with `navigation` undefined nothing is installed | DOM test (existing `routeWatch` fakes) | CIB-70 |
| AC-14 | Structural a11y with concrete assertions: roles and accessible names equal the strings of 5.2 (exact match, per state of 3.4); after open `document.activeElement` is the sheet title element; tab order sequence equals the expected array of element ids (header buttons, primary action, actions, rows, show-more) for each of `peek`, `half`, `full`; Esc closes and focus equals the pre-open element (AX-9); modal trap cycles (focus after the last element is the first); every control has computed `min-width` and `min-height` >= 48 (px) in the style source; the live region text equals the announcement of 5.3 for each state; no control exists whose only activation is drag. Non-vacuity: removing an `aria-label`, or reordering the buttons, in a seeded mutation fails the test | DOM test + seeded mutations | CIB-71 |
| AC-15 | Reduced motion: with `matchMedia('(prefers-reduced-motion: reduce)')` true no transition style is applied | DOM test with matchMedia stub | CIB-71 |
| AC-16 | Footprint gates: (a) **today**: the existing content gate (bootstrap + all content-script files <= 5 KiB gz, `size-gate.ts`) stays green with whatever interaction code is added; the lazy gate is real since ADR-0009 (CIB-29): `lazy.js` is its own file gated at 4 KiB gz (`LAZY_CHUNK_BUDGET_GZ_BYTES`), and the 50 KiB bootstrap + chunk gate is a loose outer bound that must not be cited as headroom; (b) **now that lazy delivery exists (ADR-0009; formerly "only after lazy delivery is authorized")**: bootstrap <= 5 KiB gz and a new measured gate on the deferred units <= the allocation of FP-1 (<= 30 KiB candidate total); (c) FP-7 scan passes (with a seeded violation that must fail it); (d) manifest lint unchanged | CI (`check-built.ts` extension, new scan) | all |

Latency criteria with numbers (B5/B6/B7) are **device metrics**; fixtures only prove the logic, not the milliseconds.

### 7.2 Candidate numeric budgets (restated)

| Budget | Candidate | Where measured |
|---|---|---|
| Interaction acknowledgement (B7) | P95 <= 100 ms | real device, `measurement-plan.md` rules (PASS_BOUNDED needs n >= 59 independent samples, noise floor <= 50% of budget) |
| Warm references first page (B6) | P95 <= 150 ms, "first page" = 20 positions + group headers (3.3.3) | real device |
| Initial content JS (B2) | <= 30 KiB gz | CI (bytes) + device (execution) |
| Idle CPU / idle network (B3, B4) | indistinguishable / 0 | device |
| Cold click (founder row 8) | unchanged: P95 AND max <= 100 ms, headed, n >= 200; **no mobile result exists** | not relaxed |

### 7.3 Real-device validation protocol (NOT_RUN)

Environment labels and record fields follow `measurement-plan.md` section 2 (REAL_DEVICE only; simulators/emulators/desktop emulation give functional evidence only). Each run records device, OS build, browser build, extension build, power/thermal state and outcome (PASS/FAIL/BLOCKED/NOT_RUN/NOT_VERIFIED). **All rows are NOT_RUN today; no device and no Xcode/Android system image exist on this machine.**

| ID | Scenario | Expected (spec) |
|---|---|---|
| D-1 | Plain tap, long-press, drag, pinch, double-tap on code with mode off | identical to a build without the extension (compare side by side) |
| D-2 | Mode on: tap token / tap link / tap gutter / tap on selection handle | sheet only for the token; links, gutter, handles untouched |
| D-3 | Rotate; iPad Split View 1/3, 1/2, 2/3 and Slide Over; resize window | layouts of 2.2; no clipped controls; sheet detent preserved |
| D-4 | Long-press a word, copy, paste elsewhere, with and without Route-B chip | native selection and callout unchanged |
| D-5 | Route-B chip position vs OS callout/handles on every tested browser | no overlap, else Route B dropped (ship gate) |
| D-6 | Pinch zoom with the sheet open at each detent | sheet usable, code zoom unaffected |
| D-7 | OS text size at maximum and 200% browser zoom; 320 px-wide window | no horizontal scroll in the sheet; no clipped text; targets >= 48 |
| D-8 | VoiceOver (iOS/iPadOS) and TalkBack (Android): reach toggle, activate a token via double-tap and via Route-B, hear announcements of 5.3, close, focus return | each step possible; announcements match |
| D-9 | iPad hardware keyboard: Tab order, Esc, Cmd/Ctrl-click, Alt-click, the chord of 5.5, no collision with GitHub shortcuts or VoiceOver | as 5.5 |
| D-10 | Cross-file jump, system Back, repeated; same-file jump, in-sheet Back; vertical and horizontal scroll, selection restored; long file with windowing | positions per 4.3; no wrong selection |
| D-11 | Soft navigation between files and to another commit with the sheet open | closes or `stale`; no stale row shown |
| D-12 | Real github.com DOM: hit test on live page, hidden-textarea target, `caretPositionFromPoint` availability, CSP vs constructed stylesheet, **and coexistence with GitHub's own symbol/code-navigation panel**: whether a tap on an identifier already opens a GitHub symbols/references panel on the mobile web view, and how it interacts with our sheet (both open, ours covering it, event order) | resolves the V4 and FP-5 NOT_VERIFIED items; records GitHub's native panel behaviour (exists or not is NOT_VERIFIED here) |

---

## 8. Optional features (rule: reject if it materially increases footprint or risks source-position correctness)

| ID | Feature | Decision | Reasons | Reopen only if |
|---|---|---|---|---|
| OF-1 | **Smart line wrapping** of the source view | **REJECT** | It changes GitHub's layout, so the caret-based hit test, line/column positions and every stored scroll anchor become layout-dependent; it would need either DOM/CSS changes outside our shadow root (drift-prone, V4) or a re-render of code (footprint). Reading width on a phone is better handled by the user's browser/GitHub settings, which we neither read nor depend on. Rows in the sheet already wrap because they are our own display copy. | A real-device measurement shows the hit test and restore still resolve identical positions with wrapping on, at no more than +1 KiB gz and no page-DOM change |
| OF-2 | **Symbol outline** (list of definitions in the current file) | **REJECT for MVP1.2** | Needs an additional entry point, a long list view and sync with scroll, and a definition list that the per-file shard may not hold for nested symbols (not verified). It adds UI surface beyond the "navigate precisely" core and the 30 KiB candidate budget already allocates all slack (FP-1). Position correctness is not at risk (it would reuse definition positions), which is why the decision is "not now" rather than "never". | The sheet list component exists, the shard is shown to hold all top-level definitions, measured delta <= 1.5 KiB gz and no new idle cost |
| OF-3 | **Focus / reading mode** (dim chrome, hide GitHub UI) | **REJECT** | Hides or restyles GitHub's DOM outside our root: high drift risk, layout shifts that invalidate the hit test and scroll anchors, extra CSS bytes, and it risks hiding GitHub controls a user needs. "Your browser is not an IDE": the browser already offers reader and zoom features. | Never within this epic; a separate product decision |
| OF-4 | **Peek** (for completeness) | **ACCEPT as secondary action**, first to be cut under FP-1 | 1.3 justification: the touch replacement for hover-look; reuses the line-context fetch and the sheet; no extra surface. | n/a |
| OF-5 | Route-B selection chip | **ACCEPT, ship-gated** by D-5 | cheap, native-gesture based, but its geometry is unproven | n/a |

---

## 9. Non-goals, risks and dependencies

### 9.1 Non-goals (MVP1.2)

Find implementations, rename, cross-repo and dependency symbols (ADR-0004 out of scope); a text-search fallback or fuzzy match for unresolved names; editing; settings UI; persistence of the Navigate mode or of history across page loads; swipe-edge gestures; a custom context menu; telemetry; Chrome Android; any claim of Safari or Firefox Android support; indexing progress UI (owned by CIB-26/33); the transport, the shard format and the analyzer (owned elsewhere).

### 9.2 Risks

| ID | Risk | Mitigation / owner |
|---|---|---|
| R-1 | GitHub's real mobile DOM differs from the hand-written fixtures; the hidden textarea may receive taps; tap may trigger GitHub behaviour (keyboard, line select) | D-12 live check; coordinate-based hit test; fail closed on `unsupported-dom` (V4) |
| R-2 | `caretPositionFromPoint` or an equivalent missing on Safari/Firefox Android | capability probe task T3; if absent the touch feature is BLOCKED there, not faked |
| R-3 | Browsers that cannot run the analyzer (offscreen, CIB-61/62) make the sheet mostly `unavailable` | states of 3.4 are honest; product claim decision stays with the founder |
| R-4 | Route B chip collides with the OS callout | ship gate D-5 |
| R-5 | **Superseded by ADR-0009 (lazy delivery is real):** the original risk was that the 5 KiB content gate could not hold the sheet + CSS + FSM while lazy bytes were inline (FP-1). Residual risk: the lazy chunk's own 4 KiB gz gate has about 2 B headroom (NOT_VERIFIED, per the audit), so new interaction code needs an ADR-0009 budget note | T1 measures headroom; any chunk growth needs an ADR-0009 note, otherwise BLOCKED |
| R-6 | Screen-reader activation events differ from assumptions | dual path (5.3), D-8 |
| R-7 | Windowed code rendering prevents restoring a line | bounded wait, honest footer (4.3), D-10 |
| R-8 | Result for a different snapshot shown | service-worker verdict is the only authority (UX-S5), AC-8 |
| R-9 | A first tap races the lazy chunk | no queued tap; toggle appears after chunk ready (1.7) |
| R-11 | GitHub's own symbol/code-navigation panel may respond to the same tap, producing two overlapping surfaces or conflicting navigation | D-12; the sheet never calls `preventDefault` on that tap, so the remedy if it conflicts is a different activation (Route B), not suppression |
| R-10 | New dev dependency (axe-core) not yet approved | Q-3; structural assertions meanwhile |

### 9.3 Dependencies

CIB-66 and CIB-27 (named in CIB-69's Jira text; CIB-27 is the intent trigger/lazy chunk, SRC; CIB-66 not read here), CIB-30 (definition shards) and CIB-31 (reference shards) for CIB-70; CIB-69/70 for CIB-71. Contract amendment of `LookupReply` (0.4). Transport from the lazy chunk to the service worker (today `unavailableClient`).

---

## 10. Task breakdown (refining CIB-69, CIB-70, CIB-71)

Each task is one PR-sized unit. IDs `T*` are proposals, not Jira keys; none was created.

| Task | Parent | Content | Depends on | Output / acceptance |
|---|---|---|---|---|
| T1 | CIB-69 | Footprint spike: measure current bootstrap/lazy gz sizes on `main` (5 KiB gate headroom), decide what interaction code fits under the 5 KiB gate, and prepare the Q-9 decision packet (mechanisms, security review, cost) | none | measured numbers, packet; **gates T5-T15** |
| T2 | CIB-69 | Contract amendment: classified `LookupReply` (resolved/ambiguous/partial/stale/unresolved/external/unindexed/no-symbol), multi-candidate answer, snapshot id; string-token refusal | CIB-27, CIB-30 | types + tests, AC-3 string case |
| T3 | CIB-69 | Capability probe for touch hit testing: `caretPositionFromPoint`/fallback, `PointerEvent` fields, `matchMedia` coarse, CSP vs constructed stylesheet; real-device only where run | none | NOT_RUN or PASS per device |
| T4 | CIB-69 | Test harness: pointer-event factory over happy-dom (or proof it is unneeded), fake clock, listener/timer spies | none | AC-1, AC-5 can be written |
| T5 | CIB-69 | Interaction FSM (Route A): qualifying-tap logic, highlight, toggle, teardown | T2, T4, **Q-9 (lazy delivery) or a T1 proof that it fits 5 KiB** | AC-1..AC-6 |
| T6 | CIB-69 | Pointer/keyboard route: tooltip, Cmd/Ctrl-click, Alt-click, selection chord | T5 | D-9 items; AC-4 |
| T7 | CIB-69 | Route B selection chip (ship-gated) | T5 | AC-3 chip cases, D-5 |
| T8 | CIB-70 | Sheet shell: host, shadow root, constructed stylesheet, detents, layouts, drag + buttons | T1, **Q-9 authorized (hard precondition; BLOCKED otherwise)** | AC-14 (shell), AC-15 |
| T9 | CIB-70 | Result states and stale refusal (3.4, 3.5) | T2, T8 | AC-7, AC-8 |
| T10 | CIB-70 | Usages view: grouping, pagination, on-demand line context | CIB-31, T9 | AC-9, AC-10, B6 device run |
| T11 | CIB-70 | Jump stack, restore and soft navigation | T5, T8 | AC-11..AC-13, D-10, D-11 |
| T12 | CIB-70 | Peek and signature views | T9, T10 | AC-6 |
| T13 | CIB-71 | A11y pass: roles, focus, announcements, keyboard, reduced motion, forced colours | T8..T11 | AC-14, AC-15, WCAG table A rows |
| T14 | CIB-71 | Real-device validation record: D-1..D-12 on whichever devices exist; remaining rows NOT_RUN | T5..T13, device inventory (OQ-2) | recorded table; no row PASS without a device |
| T15 | all | Gate: FP-7 static scan and `check-built.ts` extension | T1 | AC-16 |

---

## 11. Open questions for the founder (resolved by packet B, 2026-12-03)

Resolutions are in the table after this one (source: `../FOUNDER-DECISIONS-2026-12-03b.md` B7). The questions and recommendations below are kept as asked.

| ID | Question | Recommendation |
|---|---|---|
| Q-1 | Define B6 "first page" as 20 positions with group headers, **excluding** on-demand line text (measured separately)? (OQ-6 in the measurement plan) | Yes; it matches founder row 3 (line context on demand) |
| Q-2 | Show "Find References" and "Find Usages" as two rows, or one labelled "Find usages"? ADR-0004 makes them the same set | One row |
| Q-3 | Approve `axe-core` as a dev-only dependency for the a11y gate? | Yes, dev-only, with licence and vulnerability checks (founder row 1 conditions) |
| Q-4 | Accept the candidate keyboard/pointer gestures (Alt-click, `Cmd/Ctrl+Shift+Enter`)? Conflicts are NOT_VERIFIED | Accept as candidates, replaceable after D-9 |
| Q-5 | Should a same-file jump also add a `#L<line>` history entry (shareable, Back-friendly) instead of scroll-in-place only (ADR-0004)? | Keep ADR-0004 (no entry); revisit after D-10 |
| Q-6 | May the UI read GitHub's theme attribute, extending the "nothing else read" contract? | No; use `prefers-color-scheme`/`forced-colors` |
| Q-7 | Is the first mobile claim to be "Firefox Android and desktop Safari only" or does it include iPhone-class RAM (OQ-8)? Decides which device rows can ever be run | Founder decision; the spec is browser-neutral |
| Q-8 | Persist Navigate mode across pages? Needs the `storage` permission (not authorized) | No in MVP1.2 |
| Q-9 | **Authorize a true lazy-delivery mechanism?** Today the lazy bytes are inline and counted by the 5 KiB content gate (section 6, FP-1). Truly deferred bytes need `web_accessible_resources` + dynamic URL, or `scripting`, both forbidden by the manifest lint and **NOT authorized** (founder row 2). Without it, the whole interaction and sheet code must fit under the 5 KiB gz content gate or the work is BLOCKED | Decide before T8 starts; recommended: authorize the narrowest mechanism after a security review, or accept that MVP1.2 ships only what fits 5 KiB gz |

Resolutions (founder packet B, 2026-12-03, B7; other sections of this spec still say "needs founder confirmation" or "NOT authorized" for these items and are superseded by this table where they conflict):

| ID | Resolution | Status |
|---|---|---|
| Q-1 | 20 references per page; line context on demand (measured separately). | Decided |
| Q-2 | One "Find Usages" action; "References" is an equivalent semantic action, not a duplicate row. | Decided |
| Q-3 | `axe-core` approved as a dev-only accessibility test dependency, subject to licence and vulnerability checks. | Decided; dependency not yet added (NOT_RUN) |
| Q-4 | Proposed keyboard, pointer and touch gestures approved as experimental candidates; adjusted autonomously. | Decided; conflicts remain NOT_VERIFIED |
| Q-5 | Keep same-file scroll-in-place initially; evaluate history and shareable anchors by UX testing; reversible behaviour chosen autonomously. | Decided |
| Q-6 | Prefer standard browser theme and accessibility APIs; no unnecessary GitHub page data access. | Decided |
| Q-7 | Research all intended mobile platforms; no unsupported compatibility claims (see also OQ-8 in `measurement-plan.md`). | Decided |
| Q-8 | Navigate Mode is not persisted initially; no extra storage permissions. | Decided |
| Q-9 | True lazy byte delivery approved under the conditions of B2 (packaged chunks, narrow `web_accessible_resources` allowlist, `use_dynamic_url` where supported, no `scripting`, threat-model review and the listed tests). The mechanism is not implemented; the T5-T15 precondition is lifted only when it is implemented and verified. | Approved with conditions; implementation NOT_RUN |

## 12. NOT_VERIFIED summary

Everything about real devices and browsers: gesture timings and thresholds (8 px, 350 ms, 400 ms, 180 ms, 8 s are CANDIDATES), `PointerEvent` details under happy-dom, `caretPositionFromPoint` availability, GitHub's mobile DOM and tap response, hidden-textarea targeting, selection handle and callout geometry, `aria-modal`/live-region/double-tap activation in VoiceOver and TalkBack, text-size and zoom behaviour, constructed-stylesheet vs page CSP, windowed rendering and scroll restore, the Navigation API on each browser beyond the DOC D9 version numbers, all latency budgets, and every byte figure in FP-1 (no build was run). No claim in this document is a PASS; the only machine-checkable statements are the ones tied to a numbered acceptance criterion in 7.1, and none of those tests exist yet.

## 13. Sources

Repository documents and files listed in section 0.3, read at `origin/main` d42bfd2 on 2026-12-03 (still the tip of `main` on re-merge); ADR-0008 read from branch `origin/mvp0/CIB-66/docs/adapter_adr` (PROPOSED, not on `main`); Jira CIB-69, CIB-70, CIB-71 descriptions read 2026-12-03. **WCAG 2.2:** the independent review of PR #93 reports that it verified the W3C text on 2026-12-03 for 19 success criteria, including 2.5.8, 2.5.7, 2.4.11 and 1.4.4; I did not re-fetch them and do not enumerate the other criteria, so any criterion in 5.6 outside that reviewer-verified set remains NOT_VERIFIED against the live text.
