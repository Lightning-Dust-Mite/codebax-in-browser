# CIB-45 live Python journey: same-file row press and product Back chip (2027-01-02)

Label: **LOCAL** (real Chrome for Testing 152.0.7977.75 on macOS, live github.com, not hosted CI). Result: **PASS** (exit 0, 35.4 s) on the fixed build; an earlier run on the build before the fix was **FAIL** (see History).

- Command: `node tools/chrome-e2e/golden/cli.mjs --layer g2 --lang python --ext-dir <HOME>/.cache/codebax-eval/222ee595/unpacked --chrome <CfT 152> --out <dir> --port 9373` (run through `scripts/heavy-run`, class python-gate).
- Extension: the eval build of `222ee595bf1e` (tree sha256 `3a4314f7801c6d71fbc39eaff3c3bc986edc5937838407249bfc8ee5220bce3f`), which contains the `mainRegion` fix (PR #1035). Harness: this branch.
- Subject: `hukkin/tomli@36ef51d6a5a55e0eca077b58695390d041061bd4`. GitHub API quota before the run: 31 of 60 remaining (unauthenticated view).
- Report: `golden-report.json` (home paths redacted to `<HOME>`).

## Observed per step (PASS run)

| Step | Result | Observation |
|---|---|---|
| Offer, index job, Open -> `_re.py#L52`, scripted history back, usages (partial; rows line 16, line 626), dashboard, Clear | PASS | as before |
| Usages row `_parser.py line 626` pressed (trusted mouse press) | PASS | URL unchanged, no reload, `LC626` on screen (top 470 px), chip `Back to line 16` shown |
| Product Back chip pressed | PASS | chip pressed and removed, URL unchanged, no reload, `LC16` on screen (top 470 px) |

## History
The run on the build before the fix (`32d9bc3f`) was FAIL on the Back chip: the chip was removed but the page stayed at line ~626. Root cause (found by probing the live page, not the first hypothesis of a virtualised row): inside a function GitHub adds a sticky scope header (`div#repos-sticky-header`) holding a second `.react-code-lines` region; `githubDom.mainRegion` required exactly one region and returned null, so `scrollToLine` failed. Fixed in #1035 (count only regions with numbered rows; two numbered regions stay ambiguous). The judge was not weakened between the two runs.

## Design fact (not a finding)
A cross-file jump (Open -> `_re.py#L52`) never shows the Back chip by design (`backChip.ts` header: undone by the page's own Back). The scripted `history.back()` therefore stays as the cross-file return step. The chip is exercised on the same-file row press.

## Still NOT_VERIFIED
Repeatability (one PASS run, one FAIL run before the fix), other repositories, Python row press to another file, touch/mobile, physical device.
