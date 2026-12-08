# CIB-27: Golden Journey G2 on live github.com, one run

Label: **live github.com** (not the fixture). Layer G2, language typescript. Tier A partial behaviour is experimental; no accuracy claim is made.

Result: **PASS** (exit 0). 9 PASS, 0 FAIL, 0 BLOCKED, 2 NOT_RUN (declared, non-mandatory gaps). Evidence of this one run only.

## Identity

| Item | Value |
|---|---|
| Base | `origin/mvp-1.0` @ `d1c5bfd1c1df33d7352b6122702d22f5be5577fb` (HEAD of the run worktree, clean) |
| Build | `pnpm --filter @codebax/extension build` (built gate ok). The harness runs a Tier A ON copy of it; `treeSha256` of that copy (10 files) `88fa634bd6f6c7b66ff23b7832efa43380ee6d01e813277697171723ff16d173`, `background.js` `f9eed23fe9ee044cff88311657fe6ebb4e2f1783c87961a0954ef5299f7546bc`, `lazy.js` `fd4c5247a1dd1f253d609e6a3f996731d2a690cb084f1b98c75393eba773623a`. No tarball was produced (unpacked build dir). |
| Browser | Chrome for Testing 143.0.7499.4 (Playwright chromium-1200, mac x64), headed, throwaway profile. The CI pin 158.0.8127.107 is linux64 only and is not installed on this machine, so 143 was used (not NOT_RUN). |
| OS / node | macOS 15.7.9 host (Darwin 24.6.0 x64), node v24.20.0 |
| Test repo | live github.com `sindresorhus/ky` @ `3541888878c4d303a8bc2ad61815f4e048f55a5d` (the contract's pinned target) |
| DevTools port | 9350 (default; 9333/9339/9340 untouched) |

## Command

```
pnpm install --frozen-lockfile --ignore-scripts --offline
pnpm --filter @codebax/extension build
node tools/chrome-e2e/golden/cli.mjs --layer g2 --lang typescript --out <throwaway dir>
```

One run, no retry, no token or secret, anonymous. Duration 51.8 s.

## Per-scenario status (live github.com)

Each mandatory scenario was observed in all three flows (direct, dismiss, escape) except NEXT-001/002/003, one flow each.

| ID | Status | Expected | Observed |
|---|---|---|---|
| GJ-TS-INDEX-001 | PASS | card "This version is not indexed yet." with Dismiss and Index this version | same, 3/3 flows |
| GJ-TS-INDEX-002 | PASS | idle view offers Start indexing + Dismiss (no Cancel); real job; finished card | same; 1 job request per flow; live worker progress text |
| GJ-TS-INDEX-003 | PASS | at least one "Indexing N of M files", N non-decreasing, N <= M | 8 to 10 samples, 8 distinct states per flow |
| GJ-TS-INDEX-004 | PASS | "Partial index: definitions are shown only where verified." with only Dismiss | same, 3/3 |
| GJ-TS-IDLE-001 | NOT_RUN | (not mandatory) | declared gap: live journey does not dismiss the idle view |
| GJ-TS-IDLE-002 | NOT_RUN | (not mandatory) | declared gap, same |
| GJ-TS-NEXT-001 | PASS | next lookup answers, same document, 0 Document requests | label shown, marker intact, documentRequests 0 |
| GJ-TS-NEXT-002 | PASS | as above after Dismiss | same |
| GJ-TS-NEXT-003 | PASS | as above after Escape | same |
| GJ-TS-RESULT-001 | PASS | "Partial index: definition at source/errors/KyError.ts, line 8." with Open + Dismiss | same, 3/3 |
| GJ-TS-OPEN-001 | PASS | tab URL exactly `https://github.com/sindresorhus/ky/blob/3541888878c4d303a8bc2ad61815f4e048f55a5d/source/errors/KyError.ts#L8` | identical URL in 3/3 flows. **No wrong-commit navigation observed.** |

Full detail: `golden-report.json` (raw report, local absolute paths redacted to `<throwaway-out-dir>` and `~`; no other edits).

## API calls consumed

Anonymous GitHub core API quota (60/h) read from `api.github.com/rate_limit` (not counted): 58 remaining before the run per the harness preflight, 46 remaining after. Consumed by this run: **12** (4 per flow x 3 flows, matching the documented measure), plus three tarball downloads (not core API). The extension's own 55/h budget was not exceeded. Only this single run was made.

## Screenshots

Six of the 17 live captures are kept (each under 300 KB, GitHub public pages of `ky`, no private data, signed-out): `g2-direct-01-unindexed-offer`, `g2-direct-03-finished`, `g2-direct-04-next-lookup-label`, `g2-direct-05-opened-definition`, `g2-dismiss-04-dismissed`, `g2-escape-04-escaped`. The others in the report are listed but not committed (the out dir is not committed by design).

## Limitations

- One run, one browser (143, not the CI 158 pin), one OS; says nothing about flakiness.
- G2 expected literals are tied to ky@3541888; a GitHub DOM change would show as FAIL (drift).
- IDLE-001/002 are declared gaps in the live layer, so remain NOT_RUN.
- Tier A partial behaviour is experimental; passing is not an accuracy claim.
- The tested tree is the Tier A ON copy produced by the harness from the build, not the shipped (switch off) tree.
- Report `screenshots` entries reference files not all committed.

## Repro

Use a fresh worktree of `mvp-1.0` at the SHA above, run the three commands above on a machine with network access and at least 8 anonymous API calls per flow of quota left.
