# Heavy-lane scheduling for the campaign (CIB-153)

Founder directive (binding): one long Gate B simulation must not hold the heavy execution lane for the whole campaign. The
resumable heavy workloads share it in bounded, fair time slices, and resource admission still decides whether ANY heavy slice may start.
This document covers the policy, how it fits with `memory-admission.py`, what the scheduler does NOT do, the job templates, and an
evaluation of free hosted CI capacity for the simulation.

Implementation: [`tools/campaign/lane.py`](../../tools/campaign/lane.py) (stdlib only). Tests:
[`tools/campaign/test_lane.py`](../../tools/campaign/test_lane.py) (mock clock, fake jobs, fake process table; no real heavy work).

## Founder-facing rules

1. **Slices, not runs.** Every job registered with the scheduler is resumable through its own window flag (sim `--max-minutes N`,
   cold-click `--resume --stop-after K`, ...). The scheduler starts one bounded window at a time. When the window ends, the job's own
   state file keeps the progress, and the next window may go to a different job.
2. **Fairness.** `interactive` jobs (short, a person waits on them: golden journeys, a cross-browser check) run before `batch` jobs.
   Inside a class, the job with the least charged run time goes next. Every slice charges its measured minutes (deficit/virtual-time
   style), so two equal jobs alternate windows.
3. **Starvation bound.** A ready job that has been passed over `--starvation-windows` times (default 3) runs next, whatever its
   class. With one starving job at a time a job is passed over at most K windows (every (K+1)-th slice). When several jobs starve at
   once they are served one per slice, so the worst case is K + (number of starving jobs - 1) windows.
   - The bound counts WINDOWS, not minutes, so it favours long windows. When a long job competes with K-bound short jobs, its share of
     lane time is about W_long / (W_long + K x W_short).
     - With the defaults (K = 3) and a 60-minute sim window against 15-minute cold-click windows, the tested 10-slice run gives the
       sim 3 of 10 slices: 180 of 285 minutes, about 63% (the start-up is not steady state). The steady-state share is
       60 / (60 + 3 x 15), about 57%.
     - At a 240-minute sim window (the in-flight run's) it would be about 84%: close to the monopoly the directive forbids.
   - Keep the sim window close to the other jobs' windows: the template uses 60 minutes, never 240. Without the bound (pure deficit,
     tested with K = 10), 60/15 gives 2 sim and 8 cold-click slices, an equal split of minutes.
   - A job that stayed blocked for a long time without `pause` accumulates no charge. It then catches up at up to K:1 until its
     virtual time is level. For a long block, use `pause` and later `resume`: `resume` levels the job's virtual time with the others.
4. **Admission before every slice.** `memory-admission.py check --weight <heavy|light>` runs before each slice, at least 60 s apart.
   - REFUSE starts nothing. So does an unparseable answer: the check fails closed.
   - After a refusal, that weight backs off: 60 s, doubling, capped at 15 min.
   - The scheduler never overrides pressure and never retries faster. While heavy is backed off, a ready `light` job (checked with
     `--weight light`) may still run.
   - A job's own admission refusal is not a crash. Example: `sim_run.py run --admission` exits 3 when admission refuses. Register that
     exit code with `--refused-rc 3`.
5. **Crash.** A non-zero exit leaves the job's own state untouched. The scheduler never edits or deletes it.
   - The job is marked `retry` and waits 5 min times the failure count.
   - After `--max-failures` consecutive failures (default 3) it is `failed` and not retried until a person runs `lane.py resume NAME`.
   - An overrun counts as a failure: the SIGTERMed child exits with -15, so three consecutive overruns mark the job `failed`.
   - A finished resumable job keeps getting (empty) slices unless it has a `--done-check` (exit 0 after a slice marks it done).
     `add` warns when a job has none. Every template below has one.
6. **Signals: own children only.** The scheduler signals only a child it started itself.
   - It checks the pid AND the kernel start time (`ps -o lstart=`) immediately before `os.kill`.
   - It sends SIGTERM to the child process alone: never SIGKILL, never a process group, never `pgrep -f`, never a foreign pid.
   - This happens only when a slice overruns its window plus grace, or when the runner gets a second stop signal.
   - A child that ignores SIGTERM makes the runner wait for it indefinitely: there is no escalation to SIGKILL. A person decides.
   - A start time that `ps` could not read (recorded as `?`) never permits a signal, and an existing pid with an unknown identity
     counts as ALIVE: a survivor is waited for, a lock is respected (fail closed).
   - A first SIGTERM/SIGINT to the runner means: start no new slice, let the current window end.
7. **Foreign work is waited for, not touched.** A job can carry `--blocked-by PID`. The scheduler records that pid with its start
   time at `add` and starts no slice of that job while the same process is alive.
   - This is how the in-flight simulation is protected: pid 42778 runs `sim_run.py run --admission --max-minutes 240` in worktree
     `cbx-gateb-v3-simrun`, started outside the scheduler. It shares the default state file, and `sim_run.py` has no state lock.
   - The scheduler never signals 42778 and never touches its state or worktree.
8. **One runner.** A lock file (`lane.lock`) records the runner's pid and start time. If that process is gone, or the pid now
   belongs to a process with a different start time, the lock is stale and the next `run` replaces it.
   - Registry edits (`add`, `pause`, `resume`) from another shell are read-modify-write under a flock.
   - A running scheduler therefore never overwrites them with a stale copy. This is tested.
9. **No fake automatic resumption.** `lane.py run` is a foreground command. You can run it in a background shell, but it lives only
   as long as that shell (or session) does.
   - No daemon, launchd agent or cron entry is installed. Installing one is an owner action and is not proposed here.
   - A slice's child runs in its own session, so it finishes its window even if the shell dies. The next `run` finds it through the
     recorded pid and start time and waits for it; it never relaunches or signals it.
   - Nothing restarts the scheduler by itself. A stopped scheduler is resumed only by a person or a live agent session running
     `lane.py run` again.

## How it fits with resource admission

- **`memory-admission.py check` is advisory and reserves nothing.**
  - Source: `~/coding-agent-environment/scripts/memory-admission.py`, module docstring: "It does not change the disk gate, reserves
    nothing, kills nothing and deletes nothing".
  - There is a gap between the check and the start. A job may start in that gap while another session's heavy work starts too.
  - The stronger form wraps the job in a reservation: `disk-admission.py run --label <job> --bytes <n> -- <command>` (documented in
    `docs/RESOURCE-ADMISSION.md` of that repository). The wrapper execs the job, so the pid and start time the scheduler records
    stay valid. Such a wrapper can be the first words of a job's argv.
  - The templates below do NOT wrap by default, because each slice would need a byte estimate. Recording those estimates is a
    follow-up, not done here.
- **Lane cap.** `disk-admission.py` line 313 sets `HEAVY_LANES = {'emergency': 0, 'low': 0, 'stable': 2, 'wide': 2}` (ADR 0017
  revision 2). The scheduler still runs at most ONE slice at a time, on purpose:
  - The campaign's latency measurements (cold-click, 4x CPU throttle, 100 ms threshold) are contaminated by a concurrent CPU-bound
    sim. See `TEST-TIMING-UNDER-LOAD.md` for the measured 2.5 to 4 times slowdown under contention.
  - Some jobs share state files.
- **memory-admission cannot see a Python or Node job as a lane.** Its `HEAVY_COMMS` lists compilers and build tools (cargo, rustc,
  clang, gradle, ...), not `python3` or `node`. While pid 42778 runs, a heavy check may therefore ADMIT. The `--blocked-by` guard,
  not admission, is what keeps a second sim off that state, and a cold-click measurement off a CPU-saturated host.
- The coding-agent-environment repository is read only for this campaign. Nothing there was changed.

## Commands

```sh
cd <worktree>    # any checkout of this repository; state lives in ~/.cache/codebax-lane (or --home / CODEBAX_LANE_HOME)
python3 tools/campaign/lane.py add NAME --cwd DIR [--weight heavy|light] [--priority interactive|batch] [--window-min M] \
    [--grace-min G] [--units K] [--est-remaining-min R] [--refused-rc RC]... [--blocked-by PID]... [--done-check 'CMD'] \
    [--max-failures N] [--paused] -- COMMAND ARG...   # {minutes} -> M, {units} -> K in the command
python3 tools/campaign/lane.py list
python3 tools/campaign/lane.py status [--json]   # lock holder (alive?), running slice, backoff, every job
python3 tools/campaign/lane.py pause NAME
python3 tools/campaign/lane.py resume NAME       # also clears `failed` and the failure count
python3 tools/campaign/lane.py run [--starvation-windows 3] [--max-slices N]
```

Child output goes to `~/.cache/codebax-lane/logs/<job>.log`. Scheduler decisions go to `~/.cache/codebax-lane/lane.log`.

- Job names must match `[A-Za-z0-9][A-Za-z0-9._-]{0,63}` (they become log file names). `add` refuses anything else, and a hand-edited
  registry entry with an unsafe name, or a key that differs from its name, is never run and never used to build a path; `list` and
  `status` show it as refused.
- The child inherits the runner's environment. Put configuration and above all SECRETS in that environment (export them in the shell
  before `lane.py run`), never in the argv: the argv is stored in `jobs.json` (file mode 0600) and printed by `add`, `list` and
  `status`. As a second line of defence those commands print any `KEY=value` argument as `KEY=***`.
- Never use ports 9333, 9339, 9340, 3333 or 9350.
- PATH: `ps` is called by absolute path; the admission command (`python3 .../memory-admission.py`, reused from `campaign_resume.py`)
  and the job commands resolve from the runner's PATH, so start the runner from a shell whose PATH you trust.

## Job templates (documentation only: nothing is registered or started by this change)

The paths assume the usual worktrees under `~/lightning-dust-mite/`. Adjust them before use.

**Gate B simulation window**
- Batch, heavy, 60-minute window.
- One chunk is 3 to 4 CPU minutes, and `sim_run` checks the deadline only between chunks, then writes `results.json`. Grace is
  therefore 15 min.
- Registered PAUSED and blocked by the in-flight pid 42778.
- The cwd must be the worktree on the revision the state file is pinned to.
- `add --blocked-by 42778` refuses when that process has already ended. In that case drop the flag; there is nothing left to wait for.
- Done check: `sim_run.py status` prints `replicates done D/T`; the job is done when D equals T.

```sh
python3 tools/campaign/lane.py add gateb-sim --cwd ~/lightning-dust-mite/cbx-gateb-v3-simrun/tools/scorer \
  --priority batch --weight heavy --window-min 60 --grace-min 15 --refused-rc 3 --est-remaining-min 9000 \
  --blocked-by 42778 --paused \
  --done-check "sh -c 'python3 sim_run.py status | grep -q \"replicates done \\([0-9]*\\)/\\1;\"'" \
  -- python3 sim_run.py run --admission --max-minutes {minutes}
# (python3 puts the script's directory on sys.path, so sim_run finds its sibling modules without PYTHONPATH)
# after 42778 has ended and its result is recorded:  python3 tools/campaign/lane.py resume gateb-sim
```

**Cold-click batch**
- Batch, heavy (a browser), runs per window sized under the anonymous quota.
- At 3 to 4 api.github.com calls per run against 60 per hour, 12 runs use about 48 calls.
- `--stop-after` bounds runs, not time. If the quota reading says a run does not fit, the runner sleeps until `x-ratelimit-reset`
  while holding the slice. Keep K small so a window rarely sleeps.
- Overrun: the scheduler sends SIGTERM to the `node` leader only. `coldClickRunner.mjs` installs a SIGINT handler but not a SIGTERM
  handler at this revision, so an overrun SIGTERM may leave its Chrome running. The scheduler never kills it; clean it up by hand.
  Give the job a generous grace so this stays exceptional.
- Done check: the runner's state file holds the valid runs; the job is done when 200 are valid (adapt the command to the state schema).
- The FIRST invocation must omit `--resume` (the runner refuses `--resume` without a state file, and refuses a fresh start over an
  existing one). Run it once by hand, then register.

```sh
python3 tools/campaign/lane.py add cold-click --cwd ~/lightning-dust-mite/<worktree> --priority batch --weight heavy \
  --window-min 30 --grace-min 30 --units 12 --done-check '<command that exits 0 once 200 valid runs are recorded>' -- \
  node tools/chrome-e2e/coldClickRunner.mjs --state ~/.cache/codebax-coldclick/state.json --resume --runs 200 --stop-after {units}
```

**Python golden journeys**
- Interactive, heavy, one bounded run. The command is not resumable; the window is its whole duration.

```sh
python3 tools/campaign/lane.py add golden-python --cwd ~/lightning-dust-mite/<worktree> --priority interactive --weight heavy \
  --window-min 20 --grace-min 10 --done-check 'true' -- node tools/chrome-e2e/golden/cli.mjs --layer g1 --lang python
```

**Firefox end-to-end**
- `tools/firefox-e2e/run.mjs` is not on `mvp-1.0` at this revision, so this template applies once it lands.
- Interactive, heavy, one run per window.

```sh
python3 tools/campaign/lane.py add firefox-e2e --cwd ~/lightning-dust-mite/<worktree> --priority interactive --weight heavy \
  --window-min 20 --grace-min 10 --done-check 'true' -- node tools/firefox-e2e/run.mjs
```

Mobile feasibility and other heavy jobs follow the same pattern. If a job is not resumable, give it a window that covers one whole run
and `--done-check 'true'`.

## Hosted CI capacity (evaluation, read only; access date 2026-12-08)

### Facts about this repository

Read with `gh api`; no secret was printed.

- `repos/Lightning-Dust-Mite/codebax-in-browser`: `visibility: public`, owner type `Organization`. The org plan is `free`.
- `actions/permissions`: Actions enabled, `allowed_actions: all`, `sha_pinning_required: false`. The default `GITHUB_TOKEN`
  permission is `read`. There are no self-hosted runners (`actions/runners` total_count 0).
- `GET /orgs/Lightning-Dust-Mite/settings/billing/actions` answers **HTTP 410 Gone** ("This endpoint has been moved").
- The consolidated `GET /organizations/Lightning-Dust-Mite/settings/billing/usage?year=2026&month=12` answers 200:
  - Actions Linux: 6,317 min, gross $37.90, **net $0**.
  - Actions storage: about 94 GB-hours, net $0.

### GitHub's documented limits

All quoted verbatim, accessed 2026-12-08.

- **Billing** (<https://docs.github.com/en/billing/concepts/product-billing/github-actions>)
  - "The following usage remains free independently and does not reduce the included compute usage: * Standard GitHub-hosted
    runners in public repositories. * Self-hosted runners." Also: "Larger runners are billed for public repositories."
  - Private repositories now get a dollar allowance, not minutes: "GitHub Free for organizations | 500 MB | $12 USD | 10 GB". The
    columns are artifact storage, included compute per month, and cache per repository.
  - "The included compute usage is expressed as a monetary amount, not a fixed number of minutes ...". At "Linux 2-core (x64) |
    `actions_linux` | $0.006", $12 is about 2,000 minutes (derived). The older "2,000 minutes" wording is no longer current.
  - "If your account does not have a valid payment method on file, usage is blocked once you consume the included compute usage."
- **Runner hardware** (<https://docs.github.com/en/actions/reference/runners/github-hosted-runners>)
  - "Use of the standard GitHub-hosted runners is free and unlimited on public repositories."
  - For public repositories, `ubuntu-latest` is 4 CPU, 16 GB RAM and 14 GB SSD. For private repositories it is 2 CPU and 8 GB.
- **Limits** (<https://docs.github.com/en/actions/reference/limits>)
  - "Each job in a workflow can run for up to 6 hours of execution time. If a job reaches this limit, the job is terminated and
    fails."
  - "35 days / workflow run".
  - Concurrency: "Standard GitHub-hosted runner | Free | 20 | 5": 20 concurrent jobs, 5 of them macOS.
  - "A job matrix can generate a maximum of 256 jobs per workflow run."
  - "The rate limit for `GITHUB_TOKEN` is 1,000 requests per hour per repository."
- **Artifact retention**
  (<https://docs.github.com/en/organizations/managing-organization-settings/configuring-the-retention-period-for-github-actions-artifacts-and-logs-in-your-organization>)
  - "By default, ... artifacts and log files generated by workflows are retained for 90 days ...".
  - For public repositories, retention can be set between 1 and 90 days.
- **Billing API** (<https://github.blog/changelog/2025-09-26-product-specific-billing-apis-are-closing-down/>)
  - The product-specific `/settings/billing/actions` endpoints are "no longer supported". The replacement is the consolidated
    usage endpoint, which matches the 410 above.

### Terms of service

From <https://docs.github.com/en/site-policy/github-terms/github-terms-for-additional-products-and-features#actions>, verbatim:

- "... Actions should not be used for: ... Any activity that places a burden on our servers, where that burden is disproportionate to the
  benefits provided to users (for example, don't use Actions as a content delivery network or as part of a serverless application);
  or ... If using GitHub-hosted runners, any other activity unrelated to the production, testing, deployment, or publication of the
  software project associated with the repository where GitHub Actions are used."
- "You may use GitHub-hosted runners in public repositories, but excessive usage may result in the restriction of access to
  GitHub-hosted runners from your account."
- "Misuse of GitHub Actions may result in termination of jobs, restrictions in your ability to use GitHub Actions, disabling of
  repositories created to run Actions in a way that violates these Terms, or in some cases, suspension or termination of your GitHub
  account."

### Assessment

- **Purpose.** The simulation validates the statistical acceptance protocol of this repository's own scorer (Gate B). That is
  testing of the software project, not unrelated compute.
- **Volume.** About 150 CPU hours, roughly 9,000 runner-minutes, is about 1.4 times the Actions usage of the first 8 days of
  December (6,317 min). At that rate a full month is about 24,000 min, so it is roughly 0.4 times a month.
  - At list price that is about $54 gross, and $0 net for a public repository.
  - It is not obviously "disproportionate", but it is large. "excessive usage may result in the restriction of access ..." is a real
    risk: a restriction would also stop the project's ordinary CI.
- **What evading service limits would look like, and is excluded:** many accounts or forks, self-chaining dispatches,
  cron-driven loops, or splitting work only to dodge the 6 h limit. The proposal uses one repository and manual dispatch only; a
  person starts every round. Each shard stays under the job limit through the simulation's own resumable window.

### The proposal

The workflow is at [`proposals/gateb-sim-shards.workflow.yml`](proposals/gateb-sim-shards.workflow.yml). It is NOT installed, because
installing it edits `.github/workflows/**`, a protected path (owner action).

- Manual `workflow_dispatch` only, with a read-only token (`contents: read`, plus `actions: read` to restore the earlier round's
  artifacts). Action SHAs are pinned to the ones `ci.yml` and `pyright-overlay-build.yml` already use.
- One matrix shard per check (`V1`, `V2`, `V3b`, `V8`), each with its own state directory.
  - `--max-minutes` is at most 330, so a shard stays under the 360-minute limit including the final `results.json` write.
  - Each shard uploads its state and per-shard result JSON.
  - An aggregation job merges the per-shard results. The cells are disjoint because they come from different checks.
  - A later dispatch with `prior_run_id` continues the states. Seeds derive from (base seed, cell, replicate), so the counts are
    identical to a local run.
- **Wall time.**
  - Today `sim_run.py` has only a `--check` filter, which allows 4 shards. The critical path is V1 at about 71 CPU hours, about 13
    manual rounds of 5.5 h.
  - A small follow-up adding a cell filter (for example `--cell`, about 30 cells) would let one round finish V1, V3b and V8
    (V1 cells are about 4.4 CPU hours each). V2 (8 cells of about 7.5 CPU hours) would need two rounds: roughly 11 h of wall time
    instead of several days on one local lane.
  - Each standard public runner has 4 vCPUs and the simulation is single-threaded. Running 4 cells per runner is a further option.
- **Not verified.**
  - The hosted per-replicate speed has not been measured.
  - Bit-identical results between the hosted Python 3.12 and the local interpreter have not been checked. Before trusting
    hosted shards, run one small round and compare its per-cell counts with the local state for the same chunks.
  - The results are synthetic only (the driver never opens a label, draw, agreement file, analyzer output or heldout tree), so a
    public artifact discloses nothing protected.

## Owner actions

1. Add `test_lane` to the explicit unittest list of the "Campaign continuation tests (Python)" step in `.github/workflows/ci.yml`
   (a protected path). Example: `python3 -m unittest -v test_campaign_resume test_lane`. Until then it runs only locally, through
   the discovery command.
2. Decide whether to adopt the hosted sharding proposal, given the ToS assessment above. If yes, copy it to `.github/workflows/` in a
   reviewed PR, and decide whether to fund the `--cell` follow-up.
3. Any daemon, launchd agent or cron entry for the scheduler is a separate owner decision. None is proposed.
