# GitHub DOM fixtures (hand-written approximations)

These HTML files are **hand-written approximations** of the structure of GitHub's react-based blob (code) view, written from
publicly known structure. They are **NOT captured from github.com** and have never been compared with a live page. Passing tests
here prove only that our code agrees with _this approximation_; real-DOM agreement is NOT_VERIFIED until the live-GitHub contract
run (ADR-0002 validation V4) exists. When GitHub changes its markup, these fixtures will not notice: the fixture/selector consistency tests only catch
accidental edits to the fixtures or the selector list, not drift on github.com.

## Files

- `blob-python.html`: Healthy view: comment line, `def` line with token spans, a line with plain (unwrapped) identifiers, a number, an inline comment, and a planted 40-hex SHA in an anchor `href` and a `data-permalink` attribute (the content script must never read it).
- `drift-renamed-classes.html`: Region and line classes renamed (`react-code-lines`, `react-file-line`).
- `drift-missing-cursor-area.html`: `#read-only-cursor-text-area` removed.
- `drift-renamed-line-wrapper.html`: `react-code-line-contents` renamed. Since the live-markup fix the wrapper is not required, so this is now a compatibility case (rows still resolve), not drift.
- `blob-live-ssr.html`: CAPTURED 2026-12-06 from the server-rendered HTML of a public github.com blob page (one logged-out GET; lines 1-4, code region only): rows are `.react-file-line` with `data-line-number` inside `.react-code-line-contents` wrappers; no `#read-only-cursor-text-area` (the client adds it).
- `blob-live-hydrated.html`: the rows as OBSERVED in a live Chrome run (live-run REPORT.md): `<div id="LC<n>" class="react-code-text react-code-line-contents-no-virtualization react-file-line html-div">` with NO `data-line-number`, NO `data-code-text`, NO wrapper; the number exists only on the gutter. Attributes and classes are recorded from the DOM probe; the inner token spans are the server-rendered ones (the hydrated inner markup was not captured: NOT_VERIFIED). The hand-written files above remain approximations; these two are the only ones with a live source.

## Selectors and attributes the code depends on

Defined once in `apps/extension/src/githubDom.ts` (`SEL` and the constants beside it):

- `#read-only-cursor-text-area`: must exist, else the page is not treated as the react code view.
- `.react-code-lines`: container of all lines; the hover intent and the hit test only act inside it.
- `.react-code-lines .react-file-line`: one rendered line in either shape. Its number is its own `data-line-number` and/or its `id="LC<n>"` (a positive integer, 1-based); when both exist they must agree, when neither exists or the row sits inside another row the page is refused (`bad-line-number`). The gutter's `data-line-number` is never used.
- `data-code-text` on a line (optional): when present it must equal the line's rendered text, else the hit test refuses (`text-mismatch`).
- Class `pl-c` on an element wrapping a token: marks a comment; tokens inside are refused (`comment`).

Nothing else in the page is read. In particular no SHA, permalink, `href` or text outside the lines is ever used.
