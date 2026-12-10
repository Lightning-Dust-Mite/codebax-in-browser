# CIB-31 real-browser accessibility run (axe-core in Chrome for Testing)

Date: 2026-12-10. Revision under test: `94d0d81f` (origin/mvp-1.1 at run time; the harness commit is on top of it, product code unchanged).

Follow-up to PR #369 (happy-dom axe tests), which had to disable four rules because happy-dom has no layout. This run enables them in a real browser.

## Environment

- Browser: Chrome for Testing `143.0.7499.4` (macOS x64 binary from the local toolchain cache), `--headless=new`, own temp profile, ephemeral debug port, loopback fixture server only (no github.com, no other network).
- axe-core: `4.14.1` (apps/extension devDependency), read from node_modules and injected with CDP `Runtime.evaluate`. Never imported by the bundle (the fixture bundle contains only the production surface modules).
- Note: tools/chrome-e2e/chrome-for-testing.json pins 158.0.8127.107 for the hosted linux lane; this local run used the macOS Chrome available here. The hosted lane was not run: NOT_RUN.

## Command

```
CHROME_BIN="$HOME/.cache/codebax-toolchain/browsers/chromium-1200/chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" \
  node tools/chrome-e2e/a11yReal.mjs --out docs/engineering/evidence/CIB-31/real-browser-a11y-2026-12-10
```

Exit 0 (2 if a control fails). Raw results: `results.json` in this directory.

## What ran

26 product surface states x 2 colour schemes (light, dark; `prefers-color-scheme` emulated and the fixture page recoloured; prefers-reduced-motion: reduce) x 3 viewports (1280x800, 390x844 phone/mobile emulation, 320x480 reflow) = 156 axe runs. All axe rules that apply were run, with color-contrast, color-contrast-enhanced, target-size and scrollable-region-focusable explicitly enabled.

Surfaces: usages panel (loading, 3 of 25 with Show more, 20 rows scrolling, partial, none, unknown, unavailable, stale, needs-reload, unindexed, unsupported-language), S1 menu (actions, pending), stale chip, back chip, notices (unindexed offer, no-definition, incomplete, unavailable), index view (idle, running, cancelling, completed, completed partial, failed), navigate toggle.

## Per-rule verdict (156 runs each; 0 violations of any rule, 0 incomplete)

| Rule | PASS runs | FAIL runs | not applicable runs | Verdict |
|---|---|---|---|---|
| color-contrast | 156 | 0 | 0 | PASS |
| color-contrast-enhanced (AAA 7:1) | 156 | 0 | 0 | PASS |
| target-size | 102 | 0 | 54 (no interactive target on that state) | PASS |
| scrollable-region-focusable | 6 | 0 | 150 (nothing scrolls) | PASS where applicable |

- Lowest measured text contrast over 392 text nodes (AA rule data): 14.83:1.
- scrollable-region-focusable was applicable only for the 20-row panel (the panel host scrolls at 60vh); the scroll container there is keyboard-focusable (PASS).
- All other axe rules: 0 violations, 0 incomplete in all 156 runs.
- Findings: none. No UI change was made.

## Controls (the rules are live in this browser)

A deliberately defective block (`control:defects`, not a product surface) is audited each run; all four rules report a violation on it (`controlViolated` in results.json: all true). This rules out "PASS because the rule did not run". Note: axe's AAA rule reports a null (non-failing) result for text that already fails AA, so the enhanced rule is meaningful only together with color-contrast, as here.

## Keyboard in the real browser (trusted CDP key events)

| Surface | Result |
|---|---|
| usages 3 of 25 | Tab order: row (roving single stop) -> Show more -> leaves the document (no trap) -> back to the page; ArrowDown moves rows, End goes to the last row; Escape returns focus to the opener, onClose called once. PASS |
| usages partial | same, PASS |
| S1 menu actions | Tab order: group -> Go to definition -> Find usages -> Close -> leaves; Escape returns focus to the opener, onClose once. PASS |
| index view (running) | Only Cancel is a Tab stop; no trap. Escape/dismiss focus return NOT_RUN (the view does not take focus). |
| back chip | Single Back button Tab stop; no trap. PASS |

## Limits (stated, not hidden)

- axe cannot see into closed shadow roots. The panel is mounted with the module's `shadow: "open"` option (as the happy-dom tests do); production uses a closed root by default, so the audited DOM and CSS are the production ones but the root mode differs. The partial "Open" notice mounts a closed root and was not audited (NOT_VERIFIED).
- The host page here is a fixture, not GitHub. Contrast against GitHub's real themes (the card is self-contained: light card, fixed colours) is therefore verified for light and dark page backgrounds only. Real GitHub pages: NOT_RUN.
- Chrome 143 local build, not the 158 pinned for hosted: NOT_RUN on 158.
- No real screen reader: NOT_RUN. No screenshots are included.
