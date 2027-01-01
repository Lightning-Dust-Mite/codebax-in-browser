# CIB-45 live Python journey: same-file row press and product Back chip (2027-01-02)

Label: **LOCAL** (real Chrome for Testing 152.0.7977.75 on macOS, live github.com, not hosted CI). Result: **FAIL** (exit 1), one finding.

- Command: `node tools/chrome-e2e/golden/cli.mjs --layer g2 --lang python --ext-dir <HOME>/.cache/codebax-eval/32d9bc3f/unpacked --chrome <CfT 152> --out <dir> --port 9373` (run through `scripts/heavy-run`, class python-gate; exit 0 of the wrapper, exit 1 of the run).
- Extension: the engine-built tip build of `32d9bc3f` (product code unchanged by this change). Harness: this branch, 44.6 s.
- Subject: `hukkin/tomli@36ef51d6a5a55e0eca077b58695390d041061bd4`. GitHub API quota before the run: 32 of 60 remaining (unauthenticated view).
- Report: `golden-report.json` (home paths redacted to `<HOME>`).

## Observed per step

| Step | Result | Observation |
|---|---|---|
| Offer, index job, Open -> `_re.py#L52`, scripted history back, usages (partial; rows line 16, line 626), dashboard, Clear | PASS (no reason reported) | as before |
| Usages row `_parser.py line 626` pressed (trusted mouse press) | PASS | URL unchanged, page not reloaded, `LC626` on screen (top 470 px), chip `Back to line 16` shown |
| Product Back chip pressed | **FAIL** | chip pressed and removed, URL unchanged, no reload, but `LC16` stayed at top = -11730 px (page still at line ~626, screenshot `g2-journey-08-chip-back.png`); judged "line 16 is not back on screen after Back" |

## Finding (product, not worked around)
The Back chip pops its stack entry and disappears, but the page is not scrolled back to the origin line on this live long file. Hypothesis (unverified): `goBack` (`apps/extension/src/lazy/usagesWiring.ts` ~136-140) pops and ignores the result of `scrollToLine` (`apps/extension/src/lazy/scroll.ts`), which returns false when GitHub has virtualised the row of line 16 away while the view is at line 626 (or the row lookup is ambiguous); the user loses the chip and the position. Same family as the earlier "Could not read this line" at far lines. One run only: not reproduced twice.

## Design fact (not a finding)
A cross-file jump (Open -> `_re.py#L52`) never shows the Back chip by design (`backChip.ts` header: undone by the page's own Back). The scripted `history.back()` therefore stays as the cross-file return step. The chip is exercised on the same-file row press.

## Still NOT_VERIFIED
Stability across runs/repositories, the chip's success path on live github.com (it failed this run), Python row press to another file, touch/mobile.
