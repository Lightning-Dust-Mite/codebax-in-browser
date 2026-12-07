# CIB-143: per-phase cold-click timing and the click-before-boot check (harness-side)

Jira: CIB-143. Base: `origin/mvp-1.0` @8d91229. PR #306 (`cold_lookup_v2`) is NOT in this base, so a SHA route costs 4 sequential API calls here
(repository id, heads, tags, commit). Everything below measures that base.

## Pre-registered decision rules (this section was committed BEFORE the measured runs and is not edited afterwards)

**Task 2 (SHA-route repository-id memo) trigger.** Measured on warm-worker rows (worker running before the sample, a new tab and a new file per
sample, so neither the per-tab route memo nor the call budget interferes), only samples that were served (`partial` shard returned and the click handled):

- TRIGGERED if, at BOTH injected API delays 40 ms and 100 ms, the median share `repoIdWithGapMs / intentToReplyMs` is at least 0.20, and at 40 ms the
  median `repoIdWithGapMs` is at least 30 ms. `repoIdWithGapMs` is the repository-id call's own duration plus the gap before it (message send to
  request arrival for the first call).
- NOT TRIGGERED otherwise. The 0 ms row is loopback and informational only; it never triggers by itself.
- Why 20%: it is the smallest single saving that exceeds the memo's own ceiling for the store share of the warm path ("tens of ms at most").
  With four sequential, equally priced calls the repository id can be at most about a quarter of API time, so "dominates" cannot mean a majority.

**Task 3 (click before the chunk has booted).** A trial is DROPPED if the product neither prevented the click's default nor mounted any UI within 2.5 s of
the press. Verdict: FAIL if any zero-dwell (back-to-back) trial is dropped while the settled positive control is handled; PASS if none is dropped
over all dwell levels and the control is handled; NOT_VERIFIED if the control itself fails or fewer than 3 trials ran at dwell 0.
