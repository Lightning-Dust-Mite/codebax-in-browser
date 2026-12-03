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
- `drift-renamed-line-wrapper.html`: `react-code-line-contents` renamed.

## Selectors and attributes the code depends on

Defined once in `apps/extension/src/githubDom.ts` (`SEL` and the constants beside it):

- `#read-only-cursor-text-area`: must exist, else the page is not treated as the react code view.
- `.react-code-lines`: container of all lines; the hover intent and the hit test only act inside it.
- `.react-code-line-contents .react-file-line[data-line-number]`: one rendered line; `data-line-number` must be a positive integer (1-based).
- `data-code-text` on a line (optional): when present it must equal the line's rendered text, else the hit test refuses (`text-mismatch`).
- Class `pl-c` on an element wrapping a token: marks a comment; tokens inside are refused (`comment`).

Nothing else in the page is read. In particular no SHA, permalink, `href` or text outside the lines is ever used.
