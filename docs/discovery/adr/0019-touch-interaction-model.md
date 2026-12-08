# ADR-0019: Touch interaction model (status: PROPOSED, CIB-69; docs only, no code; Level 1 architecture inside founder decision B8, except the items in section 9.3, which are founder decisions and are NOT assumed here)

Status: PROPOSED. An independent review precedes ACCEPTED. Nothing in this ADR is implemented, built or run in a browser.

Base: `origin/mvp-1.1` at `94566d07`. Every `file:line` below was read at that commit. Paths are under `apps/extension/src/` unless stated otherwise.
Evidence classes: SRC (read from this repository), DOC (stated in a repository document, cited), RUN-EMU (a merged run under
`DESKTOP_EMULATION` or `DESKTOP_THROTTLED`: functional evidence of what our own code does with synthesised touch, **never a device fact**),
NOT_RUN (nothing executed), NOT_VERIFIED (real device, real browser on a phone, or live github.com behaviour).

Numbering: on 2026-12-08 no `0019` existed on `main`, `mvp-1.0` or `mvp-1.1`, and no open pull request added one. The collision rule of
ADR-0018 applies unchanged: if another ADR merges `0019` first, this one is renumbered in its own PR; a merged id is never renumbered.
The ADR index (`apps/website/site-content/docs/adr/index.md`) is deliberately **not** edited here (one-document scope; no gate checks
the index). The row is added in a follow-up or when this ADR is accepted.

Authority and inputs:
- Jira CIB-69 "[MVP1.2] Touch-native interaction model". **The live ticket was NOT read for this ADR** (no Atlassian tool was available
  to the authoring agent): NOT_RUN. Scope is taken from the ux-spec, which read the ticket on 2026-12-03, and from the brief. Before
  ACCEPTED, a reviewer checks this ADR against the live acceptance text.
- Founder decisions: B8 (mobile UX requirements: preserve native gestures, navigation requires explicit intent; founder owns the
  principles, the agent owns UI details, `FOUNDER-DECISIONS-2026-12-03b.md`), Q-4 (gestures are experimental candidates the agent
  adjusts), Q-8 (Navigate mode not persisted), Q-9/B2 (true lazy delivery), D7 (wrong-commit navigation is release-blocking, no waiver,
  `FOUNDER-DECISIONS-2026-12-04.md`), and the two ADR-0009 budget notes of 2026-12-07.
- `docs/discovery/mobile/ux-spec.md` sections 1 (interaction), 5 (accessibility), 6 (footprint), 7 (verification).
- ADR-0004 (navigation conventions), ADR-0008 section 5.5 (`InteractionSource`), ADR-0009 (lazy delivery), ADR-0013 (displayed-snapshot identity).
- Evidence: X3, `docs/engineering/evidence/CIB-69/x3-gecko-touch-2026-12-08/` (PR #347), and X1,
  `docs/engineering/evidence/CIB-59/mobile-emulation-2026-12-08/`, both summarised in `docs/discovery/mobile/FEASIBILITY-MATRIX-2026-12.md`
  rows C6a to C6e and C8.

## 1. Context: what the code does today (SRC) and what the runs showed (RUN-EMU)

| Piece | Behaviour | Source |
|---|---|---|
| Intent | A trusted `pointerover` in the code region, or a Control/Meta/Alt `keydown`, loads `lazy.js` once. A touch tap fires `pointerover`, so the first tap on code is intent. | `intent.ts:72`; X3 C6a PASS (mode B) |
| Touch capability | `coarse()` = `(pointer: coarse)` or `maxTouchPoints > 0`. | `lazy/boot.ts:107-108` |
| Navigate toggle | Mounted only on a coarse device once the route is shown; OFF by default; in memory only; `position: fixed; right: 16px; bottom: 96px`, 48 px minimum. | `lazy/usagesWiring.ts:225-232`, `lazy/navigateToggle.ts:10` |
| Navigate tap | While ON, capture-phase `pointerdown/up/cancel` on `document`. A tap qualifies when one primary touch or pen pointer moved at most `TAP_SLOP_PX` = 10 px, the target is in the code region and not in a link, and the selection is collapsed. It then calls `advanced.openUsagesAt(x, y)` **only**. Nothing is prevented. There is no duration bound. | `lazy/usagesWiring.ts:51`, `:193-224` (`onPointerUp` `:200-211`) |
| Usages run | `openUsagesAt` -> `run` -> `locate` (the definition lookup, which already returns the declaration `target` and the reply `identity`) -> usages panel. A null target shows nothing. | `lazy/advancedController.ts:440-479`, `:518`; `lazy/chunk.ts:16-25` |
| Go to Definition | Only a trusted Cmd (mac) or Ctrl click (`classifyGesture === "definition"`). The handler calls `preventDefault()` on that page click. | `lazy/gesture.ts:35-44`; `lazy/definitionController.ts:321-327` |
| Navigation trust | `mint` accepts only (a) `classifyGesture === "definition"` or (b) `via: "row"` with `isPlainActivation` (a trusted, unmodified, not-prevented primary click or Enter). `commit` re-checks route, hint, URL shape and user activation synchronously, then calls the one sink. | `lazy/navigate.ts:75-79`, `:116-137`; `lazy/gesture.ts:50-62`; `lazy/sink.ts:31` |
| Row jump | `navigateRow` takes the core's own captured activation: the same trusted event object, one that passed through the panel host, fresh (at most `MAX_ACTIVATION_AGE_MS` = 5000 ms), live user activation. It then mints `via: "row"` and commits. A same-file target scrolls and pushes the Back stack. | `lazy/usagesWiring.ts:146-171` |
| Precedent | The desktop partial-index **Open** button already mints `via: "row"` from a plain trusted click on an extension-owned button, to reach a **definition**. | `lazy/definitionController.ts:247-262` |

What the runs showed (n = 1 per mode, emulation only):
- **The gap.** A plain touch tap (Navigate OFF) reaches no surface. A Navigate-ON touch tap opens usages and never Go to Definition.
  The mouse Meta-click control on the same token reaches the definition surface. Source: X3 C6c, `GAP_CONFIRMED`, Gecko 161
  `DESKTOP_EMULATION`.
- **Meta plus touch is NOT_VERIFIED** (X3 T4): the driver does not carry the modifier into touch events. It does not matter on a phone,
  which has no Meta key.
- **The toggle can be off-screen.** The fixed toggle's centre was outside the visual viewport when the layout viewport overflowed
  (X1, Chromium 390 x 844 `DESKTOP_THROTTLED`). Whether github.com mobile pages overflow the same way is NOT_VERIFIED.
- **Long-press: NOT_RUN.** It cannot be produced faithfully with WebDriver or CDP synthesised touch (C6e).

## 2. Decision drivers (invariants, not trade-able here)

| ID | Invariant | Source |
|---|---|---|
| I1 | **Never hijack native GitHub or browser behaviour.** No `preventDefault`, `stopPropagation` or `touch-action` on any page event or element. Tap, long-press, selection, callout, `contextmenu`, scroll and pinch behave as without the extension. A long press is never a navigation. | B8; ux-spec IX-1, IX-4, IX-5, IX-8, 1.4 |
| I2 | **Wrong-commit navigation is release-blocking, with no waiver.** Every cross-file jump goes through `mint` -> `commit` -> the one sink (`lazy/sink.ts`, the owner pinned by the protected `lazy/containment.test.ts`), with identity re-checked at both steps. | D7; ADR-0004; ADR-0013 |
| I3 | **Navigation requires an explicit user act.** A partial-index target never navigates without an explicit Open. | B8; `lazy/chunk.ts:23` |
| I4 | **Budgets.** Bootstrap at most 5120 B gzip. `lazy.js` at most 20480 B gzip. Review triggers: total over 19968 B, or any one slice over 500 B. | `gates/size-gate.ts:7`, `:55`; ADR-0009 note 2026-12-07 (second) |
| I5 | **Desktop is unchanged.** Cmd/Ctrl-click and Alt-click keep their behaviour and tests. | ADR-0004; golden journeys |

## 3. Options

Each option is held to four admissibility questions:
- (a) Does it reach `mint` without a **new** trust path in `navigate.ts`?
- (b) Does it avoid `preventDefault` on page events (I1)?
- (c) Does it honour the explicit Open for partial targets (I3)?
- (d) Does exactly one deliberate user act cause each navigation?

### O1. Navigate mode, tap = Go to Definition, plus a second affordance for usages

A Navigate-ON tap runs the definition lookup and navigates. Usages are reached in one of two ways:
- a three-state toggle (Off / Definition / Usages);
- a "Find usages" offer on the definition result.

Findings:
- **(a) fails.** The tap is an unmodified page click, so `classifyGesture` returns null and `isPlainActivation` alone would accept *any*
  plain click on code. A new `via` (for example "touch-tap, Navigate ON, `pointerType` touch") must be added to `mint`. That widens the
  trust predicate of the wrong-commit guard (I2). It needs its own seeded-mutation tests, and on review it is the riskiest edit in the
  design.
- **(b) holds only by not reusing the desktop handler,** which prevents the click (`definitionController.ts:326`). GitHub then also
  receives the same tap. On the live mobile DOM it may place a caret, select a line or focus the hidden textarea, which might raise the
  keyboard (NOT_VERIFIED, ux-spec R-1 and D-12). One event would cause two reactions, one of them a page navigation.
- **(c) and (d).** A partial target still needs an Open button (I3), so a second surface exists anyway. A tap meant to dismiss
  something or place the caret becomes a cross-file navigation while Navigate is ON.
- **Three-state toggle.** It adds mode errors: the user forgets which mode is on.

Verdict: **not recommended.** It is the only option where a single tap on page content navigates. Whether that is acceptable under B8's
"explicit intent" is a founder question (F1).

### O2. Long-press

Findings:
- **(b) fails, or it cannot be verified.** On touch, the OS uses a long-press for word selection and its callout (B8 preserves both).
  Claiming the gesture means suppressing `contextmenu` or the selection (I1 violation). Not claiming it means our surface and the OS
  callout coexist, which is the overlap problem the ux-spec ship-gates on a device (D-5).
- **Thresholds.** The press needs a timestamp bound. Platform long-press thresholds differ (NOT_VERIFIED).
- **Contradiction.** ux-spec 1.4 states that a long press is never a navigation.
- **No evidence possible.** It cannot be produced under emulation (C6e NOT_RUN), so no automated evidence of any kind is possible. It
  would be device-only.
- **The non-hijacking variant already exists:** ux-spec Route B, the selection chip on `selectionchange`. It reacts to the native
  selection without claiming the gesture and stays ship-gated on D-5. This ADR does not change it.

Verdict: **rejected.**

### O3. Navigate tap opens a small action menu with both actions (tap-sheet)

The design is the minimal subset of ux-spec 1.2 Route A and 1.3:
- **The tap.** A qualifying Navigate-ON tap runs the same single `locate` it runs today. On an `answer` with a non-null target, the
  existing panel host shows a compact menu:
  - a header with the token text;
  - **"Go to definition"**, with the target `path:line` in its accessible name; for a partial-index target it is labelled
    "Partial index: ...";
  - **"Find usages"**;
  - **"Close"**.
- **Other outcomes are handled as today:** `stale` shows the stale chip, `unindexed` offers indexing, and every other outcome (including
  `no-token` and `no-symbol`) opens nothing (ux-spec IX-3).
- **"Go to definition".** The press is a trusted, plain click inside the panel host. It goes through the existing
  `handle.navigate({binding: identity, target, event})` -> `navigateRow` -> `mint(via: "row")` -> `commit` -> sink. That is the same path
  as a usages row and as the desktop partial Open. A same-file target scrolls and pushes the Back stack (existing behaviour).
- **"Find usages"** shows the existing usages view for the already-resolved declaration. The usages page is requested only now, not on
  every tap.

Findings:
- **(a) holds:** `gesture.ts`, `navigate.ts` (logic) and `sink.ts` are unchanged.
- **(b) holds:** the page tap is never prevented, and the menu lives in the extension's own host.
- **(c) holds:** the press is the explicit Open.
- **(d) holds:** the page tap only opens a menu. The navigation is a second, deliberate press on our own button.

Verdict: **admissible.**

### O3' (size fallback): the usages panel with a definition row

The tap opens the usages panel as today. The panel already renders `Declaration: path:line` as plain text
(`lazy/usagesView.ts:251-255`, `lazy/panelHost.ts:143`); O3' makes it a button through the existing `jump` path
(`lazy/advancedController.ts:426-437`).

It passes (a) to (d) with the fewest bytes and keeps one-tap usages, but it has three costs:
- a usages page is requested on every tap;
- the definition is offered only after the usages reply arrives, and not in error states;
- the action order is the reverse of ux-spec 1.3.

It is kept only as the fallback if O3's measured slice crosses the 500 B review trigger.

## 4. Decision (recommended)

**O3.** The tap opens an action menu. "Go to definition" and "Find usages" are buttons in the extension's own host. Navigation reuses
`via: "row"`.

| ID | Rule |
|---|---|
| D1 | **Trigger.** The trigger is unchanged: the Navigate toggle and the `onPointerUp` qualification. The one change is that `onPointerUp` calls a new `advanced.openMenuAt(x, y)` instead of `openUsagesAt`. `openUsagesAt` stays for the menu's "Find usages". |
| D2 | **No new trust path.** `mint`'s predicate is unchanged. The only edit to `lazy/navigate.ts` allowed is the doc comment of `MintInput.via`, from "a usages row" to "a row or button in the extension's own panel host" (it already covers partial Open). `gesture.ts`, `sink.ts`, `definitionController.ts` and `intent.ts` are not touched. |
| D3 | **Identity.** The binding is the reply `identity` of the tap-time lookup. The existing re-checks apply: the hint is re-read after the reply (`advancedController.ts:454`); a route change closes the menu (session subscription); `navigateRow` requires the press to be fresh (5000 ms, measured from the **press**, not the tap); `mint` and `commit` re-read hint and route. Stale branch pages inherit D7's default (refuse with `stale`). |
| D4 | **Duration bound.** The tap gets a duration bound compared at `pointerup` from `timeStamp` (no timer), CANDIDATE 350 ms (ux-spec 1.4), so a long press never opens anything (I1). The slop stays 10 px (SRC; the ux-spec's 8 px is a CANDIDATE; Q-4 delegates the value). |
| D5 | **Toggle reachability.** The toggle must stay inside the visual viewport (X1 finding). The mechanism is chosen and measured in its own slice under ux-spec FP-6: passive `visualViewport` listeners only while the toggle is mounted, no timer, no observer, removed on destroy, and the current CSS position kept when `visualViewport` is absent. |
| D6 | **Desktop unchanged.** The menu is reachable only through a Navigate tap. The toggle is offered only on a coarse pointer. Cmd/Ctrl-click and Alt-click are unchanged (I5). |
| D7 | **Bootstrap unchanged.** No bootstrap change: the ux-spec `focusin` intent signal (1.2 c) is **not** included (it costs bootstrap bytes and belongs to the CIB-71 assistive-technology path). It is DEFERRED; owner CIB-71; trigger: the CIB-71 keyboard/AT slice. |

What is given up:
- **Go to Definition costs two taps** on touch, against one Cmd/Ctrl-click on desktop.
- **Find Usages costs one more tap than today:** tap, then "Find usages". This is a regression of the current one-tap C6b behaviour,
  accepted to make the definition reachable without a new trust path.
- **The menu opens on every qualifying Navigate tap.** If that proves noisy on a device, the remedy is a UI change under Q-4, not an
  interception.

## 5. Trade-offs against the invariants

| Invariant | O1 tap = definition | O2 long-press | O3 tap -> menu (recommended) |
|---|---|---|---|
| I1 never hijack | Holds only if the desktop handler is not reused; GitHub also reacts to the navigating tap (NOT_VERIFIED) | Violated (claim) or unverifiable (coexist, D-5) | Holds; the page tap is only observed |
| I2 wrong-commit | New `via` widens the guard's predicate; new mutation tests; highest review risk | Same as O1 | No predicate change; same path as usage rows and partial Open, already tested |
| I3 explicit act | A single page tap navigates; partial needs a second surface anyway | A press-and-hold navigates | Navigation only on our own button |
| I4 budget | Not smaller than O3 (new `via` plus a second affordance) | Timer or timestamp logic plus selection coexistence | Smallest admissible; O3' smaller still |
| I5 desktop | Unchanged | Unchanged | Unchanged |
| Automatable evidence | Emulation: yes | **None** (C6e NOT_RUN) | Emulation: yes |

## 6. Size budget impact

| Item | Value | Class |
|---|---|---|
| Bootstrap budget | 5120 B gzip (`gates/size-gate.ts:7`) | SRC |
| Bootstrap measured | `content.js` 2151 B gzip at `a9b5134b` | DOC (matrix C8) |
| Bootstrap delta of this design | **0 B**: no change to `intent.ts`, the content script or the manifest (D7) | design |
| Lazy chunk budget | **20480 B gzip** (`gates/size-gate.ts:55`, `LAZY_CHUNK_BUDGET_GZ_BYTES`). **The 18432 B figure (named in the CIB-69 brief and in ADR-0009's first 2026-12-07 note) is superseded by 20480 B** (ADR-0009 second note, same day, whole-scope). 18432 B must not be used as the budget for this work: the measured chunk is already above it. | SRC; ADR-0009 notes |
| Lazy chunk measured | 18530 B gzip (CI run 47859668866) and 18496 B gzip (`a9b5134b`) | DOC, not re-measured here (NOT_RUN) |
| Headroom | about 1438 B to the 19968 B review trigger; about 1950 B to the budget | derived from DOC |
| Slice estimates | O3 menu: 250 to 500 B. D4 duration bound: under 50 B. D5 toggle anchoring: 100 to 200 B, as its own slice. O3': under 200 B. | CANDIDATE, NOT_VERIFIED (no build was run) |

Gate for implementation (no gate edit):
- Each slice PR reports the CI-measured `lazy.js` gzip before and after.
- A slice over 500 B, or a total over 19968 B, fires the ADR-0009 review trigger. The budget does not rise automatically. The
  implementer cuts, switches to O3', or takes the budget question to the founder (F3).

## 7. Accessibility (CIB-71 alignment)

- **Controls:** all are real `<button>`s, at least 48 x 48 CSS px, with the accessible name containing the visible text (2.5.3).
  "Go to definition" carries the target `path:line`.
- **Focus:** on menu open, focus moves to the menu region (AX-8). Esc and Close restore focus through the existing `panelHost`
  focus-restore rule. Focus is never stolen on a later update.
- **Pointer:** activation happens on `pointerup` for the page tap and on `click` for our buttons (2.5.2, pointer cancellation). No
  path-based, multipoint or long-press gesture is required (2.5.1).
- **Toggle reachability (D5)** fixes a defect in which the only touch entry point can be off-screen.
- **Known gap, NOT_VERIFIED.** VoiceOver and TalkBack double-tap synthesise a click whose pointer events and coordinates are unknown
  (ux-spec 5.3). The Navigate tap listens for `pointerup` with `pointerType` touch, so a screen-reader user may have **no** way to
  activate a token. This design neither fixes nor worsens that. The assistive-technology path stays ux-spec Route B (selection chip) and
  the keyboard chord, both owned by CIB-71 and not implemented. Device row D-8 decides.

## 8. Test plan

### 8.1 Automatable in the repository (Vitest + happy-dom, existing `trusted()` helper pattern), required in the implementation PR

| # | Test | Guards |
|---|---|---|
| U1 | Navigate OFF: pointer and click sequences on a qualifying token open nothing, prevent nothing, and register no pointer listener | I1 |
| U2 | Navigate ON, qualifying tap, `answer` with a target: the menu shows "Go to definition" and "Find usages". With a null target, `no-symbol` or `no-token`, nothing opens. `stale` shows the chip and `unindexed` offers indexing (as today) | D1 |
| U3 | "Go to definition", trusted plain click: the sink is called once with the same-commit `#L` URL; same-file scrolls and pushes Back | D2 |
| U4 | **Wrong-commit (mandatory, release-blocking class).** The hint changes to another SHA between tap and press -> no sink call. The route key changes -> the menu is closed and there is no sink call. An untrusted click -> no sink. A press older than 5000 ms or without user activation -> no sink. A partial target -> labelled, and navigates only on the press | I2, I3 |
| U5 | No-hijack (ux-spec AC-4): every page event dispatched `cancelable: true` through our handlers stays `defaultPrevented === false`, and a probe listener registered after ours still receives it | I1 |
| U6 | Disqualifiers: press over 350 ms, move over the slop, a second pointer, `pointercancel`, a non-collapsed selection, a link, the gutter | D4 |
| U7 | Teardown: add and remove listener spies balance after toggle OFF and after route leave; no timers pending | FP-6/7 |
| U8 | Seeded mutations: (i) a handler that navigates on the page tap itself fails U4/U1; (ii) a handler that calls `preventDefault` on `pointerup` or `click` fails U5 | non-vacuity |
| U9 | Desktop regression: the existing Cmd/Ctrl-click, Alt-click and golden-journey tests pass unchanged; `git diff` of `lazy/gesture.ts`, `lazy/sink.ts` and the logic of `lazy/navigate.ts` is empty | I2, I5 |
| U10 | **The tap's own click on a freshly drawn button (mandatory).** The lookup can settle within microtasks when the core already holds the shard, so the menu can exist before the browser hit-tests the tap's compatibility `click`. That click must not activate "Go to definition" (or "Find usages"). Required construction: the menu buttons are rendered **through `lazy/panelHost.ts`**, keeping its `pressed` guard (`panelHost.ts:109`, `:206-214`: a click counts only if it is trusted and its `pointerdown` started on the same button, or it is a keyboard activation with `detail === 0`), and the menu's host is reported through `onPanelHost`, otherwise `navigateRow` refuses (`inPanel` false or `panelHost === null`, `usagesWiring.ts:151-158`). Test: page `pointerdown` on the token, menu mounts synchronously under the point, then the trusted `click` of that same tap lands on the new button -> **no sink call and no usages request**; positive control: a fresh `pointerdown` + `click` on the button navigates once. Seeded mutation: a menu rendered outside `panelHost` (no `pressed` guard) must fail this test | I3, (d) |

### 8.2 Automatable under emulation (functional evidence only; run on demand with heavy admission; labelled, never a device result)

| # | Lane | Checks |
|---|---|---|
| E1 | Gecko `DESKTOP_EMULATION`: the X3 harness `touchProbe.mjs.txt`, mode B prefs | Tap -> menu. "Go to definition" -> definition surface. "Find usages" -> usages view. A 60 px drag -> nothing. None of the 8 events prevented. **Compat-click check (U10 under emulation):** a single tap on a token whose answer is already held (second tap on the same token) leaves the menu open with no definition surface and no usages view until a separate tap on a menu button; the event log shows the tap's `click` target and that nothing navigated. A real definition **navigation** needs an indexed fixture snapshot (X3 used an unindexed one), so it is NOT_RUN until that fixture is used. |
| E2 | Chromium `DESKTOP_THROTTLED`: CDP touch (X1) and `tools/chrome-e2e/extras-late/previewMobile.mjs` | Same checks as E1, plus the toggle centre inside the visual viewport at 390 x 844 with an overflowing layout viewport (D5). Same compat-click check as E1 (CDP `Input.dispatchTouchEvent` tap on a token with a held answer -> menu only, no navigation, no usages view). **`previewMobile.mjs` update (required in S1):** it currently expects "a tap in Navigate mode opens the usages sheet" (`previewMobile.mjs:92`, `:98`); S1 changes it to: tap -> the action menu is present (screenshot `navigate-menu`), then a separate tap on "Find usages" -> the usages sheet (the existing screenshot), and it fails if the sheet appears after the first tap alone. Whether it runs in hosted CI was not established here (no touch or mobile match in `.github/workflows/ci.yml`): NOT_VERIFIED. |

Not producible under any emulation available here:
- long-press and native selection handles (C6e);
- Meta plus touch (X3 T4);
- assistive-technology activation.

### 8.3 Device only (`REAL_DEVICE`; every row NOT_RUN today)

These are the ux-spec 7.3 rows that matter to this decision:
- D-1: default touch behaviour unchanged with Navigate OFF.
- D-2: Navigate ON on a token, a link, the gutter and selection handles.
- D-4: long-press, copy and paste unchanged.
- D-8: VoiceOver and TalkBack.
- D-12: GitHub's live mobile reaction to the same tap, including the hidden textarea and the keyboard.

Also device-only:
- the B7 acknowledgement latency;
- Firefox for Android itself. Matrix C4 (WAR `matches` on Android) is a potential blocker before any of this can run there.

No `DESKTOP_EMULATION` or `DESKTOP_THROTTLED` result is reported as a device PASS. CIB-69 device rows stay NOT_VERIFIED or DEFERRED
until a device record exists.

## 9. Decision ownership

### 9.1 Already decided (cited, not re-asked)

| Decision | Record |
|---|---|
| Preserve native gestures; navigation needs explicit intent | B8 |
| Gestures and thresholds are experimental candidates the agent adjusts | Q-4 |
| Navigate mode is not persisted; no `storage` permission | Q-8 |
| True lazy delivery | Q-9/B2 |
| Wrong-commit navigation is release-blocking, no waiver | D7 |
| Lazy budget 20480 B and its review triggers | ADR-0009 note, 2026-12-07 (second) |
| Xcode install deferred | matrix section 4 |

### 9.2 Delegated to the agent (Level 0/1, decided by this ADR, subject to review)

These sit inside B8's "UI details" and Q-4:
- O3 over O1 and O2;
- the menu labels and the omission rules;
- the 350 ms and 10 px values;
- the toggle-anchoring mechanism;
- O3' as the size fallback;
- accepting the extra tap for usages.

### 9.3 Open Level 2 founder decisions (listed only; **NOT decided here**)

| ID | Question | Why it is the founder's | Default if not decided |
|---|---|---|---|
| F1 | May a single tap on page code navigate cross-file without a second deliberate act (O1)? | It reads B8's founder-owned principle "navigation requires explicit intent" | No: O3, a two-step act |
| F2 | Any relaxation of never-hijack: `preventDefault` or `touch-action` on page content; suppressing the long-press callout or `contextmenu`; long-press as a navigation trigger that coexists with the OS callout (O2) | B8 principle, I1 | No relaxation |
| F3 | Raising the lazy budget above 20480 B or the bootstrap above 5120 B, or accepting a slice over the 500 B or 19968 B review triggers without cuts | Founder-owned budgets (ADR-0009) | Cut, or use O3' |
| F4 | D7 open item 1: navigation on stale branch pages (hint differs from the fresh tip). Touch Go to Definition inherits it unchanged. | Already listed as an open founder item in D7 | Refuse with `stale` |
| F5 | The touch support claim (which browsers or platforms), and whether CIB-69 may close while its device rows remain NOT_VERIFIED or DEFERRED, if the live acceptance text requires device evidence | Product claim (Q-7 follow-on); relaxing a written criterion. Whether the live CIB-69 acceptance text requires device evidence was **not checked** (Jira read NOT_RUN, section 12), so this row is NOT_VERIFIED against the ticket | No claim; the ticket stays open on device rows |

Owner actions (not decisions): O1 (a real Android phone) and X4 (an Android emulator, heavy) from the matrix section 6 are what turn the
8.3 rows from NOT_RUN into results.

## 10. Implementation boundaries

In scope, as two separate PRs after this ADR is accepted, each with measured `lazy.js` gzip:

| Slice | Files | Tests |
|---|---|---|
| S1: menu and duration bound | `lazy/usagesWiring.ts` (`onPointerUp`), `lazy/advancedController.ts` (`openMenuAt`, menu state reusing `run`/`locate`/`jump`), `lazy/panelHost.ts` or `lazy/usagesView.ts` (menu render), the `via` doc comment in `lazy/navigate.ts`, `tools/chrome-e2e/extras-late/previewMobile.mjs` (expectation) | U1 to U10; E1/E2 compat-click check |
| S2: toggle reachability | `lazy/navigateToggle.ts` (and its wiring in `lazy/usagesWiring.ts`) | U7; E2 viewport check |

Out of scope, not to be edited by either slice:
- the logic of `lazy/gesture.ts`, `lazy/navigate.ts` and `lazy/sink.ts`;
- `lazy/definitionController.ts`, `intent.ts`, the content script and the manifest;
- protected paths: `src/gates/**`, `lazy/containment.test.ts`, `tools/quality-gates/**`, `.github/workflows/**`;
- `tools/chrome-e2e/golden/scenarios.mjs` (change control).

DEFERRED, with owners:
- Peek, signature, the bottom-sheet detents and the result states of ux-spec 3.4 (CIB-70);
- Route B chip, the keyboard chord and the `focusin` intent (CIB-71; Route B also ship-gated on D-5).

## 11. Risks

| ID | Risk | Handling |
|---|---|---|
| R1 | GitHub's live mobile page reacts to the same tap (caret, line select, hidden-textarea keyboard) | NOT_VERIFIED, D-12; the remedy is a different activation, never `preventDefault` (ux-spec R-11) |
| R2 | The menu covers the tapped code on a small screen | Use the existing panel placement; layout is device-checked (D-2) |
| R3 | Users of today's one-tap usages need an extra tap | Accepted (section 4); reversible under Q-4 |
| R4 | The lazy chunk may not load at all on Firefox for Android (matrix C4) | Then the touch design is moot there until C4 is resolved; no claim is made |
| R5 | `caretPositionFromPoint` on mobile browsers | NOT_VERIFIED (ux-spec 0.4, R-2); the hit test fails closed |

## 12. Verification of this document

Read-only authoring. Nothing was built, tested or run in a browser, and no live measurement was taken, so every number marked DOC or
CANDIDATE stands as labelled.

| Check | Result |
|---|---|
| Live Jira CIB-69 read | NOT_RUN (retried on request for the follow-up commit: the plugin Atlassian `getJiraIssue` tool and a tool-search loader were not available to the authoring agent). F5 is therefore NOT reconciled with the live acceptance text: NOT_VERIFIED |
| `git diff --check` | run on the commit; see the PR |
| Pre-commit hooks | none are installed or configured in the repository (no `.pre-commit-config.yaml`, no `core.hooksPath`) |
