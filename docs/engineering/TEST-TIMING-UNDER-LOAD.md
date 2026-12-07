# Timing tests under parallel vitest load (CIB-99)

Finding: five tests of four unrelated files failed in `pnpm exec vitest run` (12 cores, one worker per file) and passed when those files
ran alone. Root cause is CPU contention, not a defect: the same work takes 2.5 to 4 times longer with every core busy, and the tests
were bounded tighter than that. Nothing in the code under test changed.

| Test (file) | Serial | Parallel (observed) | Bound that fired | Kind |
|---|---|---|---|---|
| `tar.test.ts` "agrees with contentVerdict for every slice size" | 2.6 s | 5.0 s | vitest 5 s default timeout | correctness sweep, no time assertion |
| `chunk-gate.test.ts` "input location/*" | 2.0 s | 6.2 s | vitest 5 s default timeout | loops 8 regexes, each asserted under 15 s |
| `indexer/ts/libBlob.test.ts` "finds no missing lib ..." | 1.9 s | 7.4 s | vitest 5 s default timeout | five compiler runs, no time assertion |
| `import-scan.test.ts` "500000 import + line comment + newline" | 0.9 s | 2.8 s | `LIMIT_MS = 2000` | linear-time guard |
| `import-scan.test.ts` "800000 import + space" | 0.9 s | 3.1 s | `LIMIT_MS = 2000` | linear-time guard |

Fix, intent kept:

- The first three assert behaviour, not speed. Their failure was the default per-test timeout; each now has an explicit timeout (60 s;
  `chunk-gate` derives it from its own per-regex 15 s bound times the regex count, plus one). A hang still fails.
- The two linear-time guards keep their meaning (a quadratic or exponential scan of these inputs takes minutes, 10^2 to 10^6 times
  slower). `LIMIT_MS` moves from 2 s to 10 s: more than three times the worst contended reading and still a 10x margin against a real
  regression. Their per-test timeout (60 s) now exceeds the bound; with the 5 s default a 10 s bound could never have been reached.
- Verified: full suite in parallel, rev after the change, 156 files passed, 5488 tests passed, 0 failed. A wall-clock guard remains
  sensitive to a much more loaded machine; measuring CPU time instead (`process.cpuUsage`) would remove contention but is a separate
  change (not done, not needed for the five).

## CSP judge of the GitHub phase (chrome-e2e)

The phase used to skip any console signal whose text equalled a signal recorded in another phase. Text alone can hide a genuine violation,
so the rule is narrower: a signal is set aside only when it arrived while a RE-attached service worker was still paused at start (before
it ran a line, so it cannot be the worker's own) AND an identical signal was judged in another phase. Set-aside signals are listed in the
evidence (`informational.replayedCspSignals`). Negative controls in `tools/chrome-e2e/ghLib.test.mjs` assert FAIL for a genuine violation
with identical text outside the window, one inside the window with no earlier match, a page-target one, a lazy.js one beside a real replay,
and the same text on another channel or target.
