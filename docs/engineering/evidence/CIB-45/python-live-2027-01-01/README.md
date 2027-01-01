# CIB-45: live Python journey, local evidence (2027-01-01)

Label: LOCAL run, REAL Chrome for Testing 152.0.7977.75 (throwaway profile), REAL public code. Not hosted CI. EXPERIMENTAL Python: one
observed journey on one repository, no accuracy or support claim.

- Subject: `hukkin/tomli` tag 2.0.1 = `36ef51d6a5a55e0eca077b58695390d041061bd4` (GitHub repository id 370616797).
- Engine: built by `tools/pyright-browser/src/build.ts --run --overlay` (Pyright 1.1.415); both files equal `apps/extension/py-engine.lock.json`
  (sha256 `d5e0bda2...c318`, 3278197 B; `f69ae770...b0f8`, 3016626 B); `check-built`: `py engine: INCLUDED`, `py flag: routing ON`, cloud origin unset.
- Run: `node tools/tooling-checks/eval-build.mjs all --verify --py-engine-dir <engine dir> --port 9363` at commit `6fb1afd5`; the part
  `python-live-github` = PASS (exit 0, 33.6 s) and `egress-python` = PASS. The same invocation's TypeScript G2 part was BLOCKED by the
  unauthenticated GitHub rate limit (shared quota), so that invocation's aggregate is BLOCKED; it is not folded into this result.
- Journey (`golden-report.json`): unindexed offer; real index job "Indexing complete"; Open lands on
  `.../_re.py#L52` at the pinned sha; scripted `history.back()` returns to `_parser.py` at the same sha; usages panel state `partial`
  with rows `src/tomli/_parser.py line 16` and `line 626`; options page lists `Repository 370616797`, `Latest indexed: 36ef51d · Python`;
  Clear removes it ("No indexes are stored").
- Egress (`egress-python.json`, 160 requests, judged by request initiator, fail-closed): extension-initiated hosts only
  `api.github.com`, `codeload.github.com`; page-initiated hosts in the GitHub family; browser-process hosts Google infrastructure and
  github.com; unexpected: none. No request to any cloud origin.
- Not verified: product back chip on live github.com; pressing a usages row; accuracy of usages (state was `partial`); other browsers.
- Finding (product, not worked around): a Cmd-click on `_parser.py` line 626 and `_re.py` line 104 answered "Could not read this line";
  lines 16 and 12 were read. Hypothesis only (not verified): `overlayCaret` in `domHit.ts` returns `text-mismatch` for a windowed textarea.
- Screenshots stay under `~/.cache/codebax-eval/py-final/verify/g2-python/screens/` (not committed).
- Wording note: `golden-report.json` was recorded at `6fb1afd5`, before `ad24c171` made the scenario's `expect` text verbatim. Its `expected`
  text says "history back" without "scripted" and does not list the two usages rows. The back step was a scripted `history.back()`; the chip
  is NOT_VERIFIED. The usages row for line 16 is the gesture's own line; only the line 626 row is independent evidence. The home path in the
  report is redacted to `<HOME>`.
