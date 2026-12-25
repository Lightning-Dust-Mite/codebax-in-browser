# Version propagation (shadow mode, phase 1)

Keeps the downstream version branches (`mvp-2.0`, `mvp-2.1`, `mvp-3.0`) in step with their source (`mvp-1.1`). This directory is the
deterministic, read-only core of the design in `.claude/dispatch/design-compat-ci-agent-*/DESIGN-NOTE.md`. Nothing here is enabled,
scheduled or deployed; there is no API call, no secret, no workflow edit and no merge.

## What exists

| Piece | File | What it does |
|---|---|---|
| DAG reader | `propagation.py` `parse_dag`, `downstream_targets` | strict reader of the yaml block of `docs/engineering/VERSION-DAG.md`; only existing `release_version` branches are targets; `main`, release branches and tags are never targets |
| Read-only git | `ReadOnlyGit` | exactly `rev-parse`, `merge-base`, `rev-list`; any other command is refused before a process starts |
| Detect and plan | `detect`, `plan_key`, `shadow_plan` | a target is behind when the source tip is not its ancestor (truth is ancestry, not the ledger); one wave per source tip; key `source@sha->target@targettip` (a moved target is a fresh plan; older keys are reported as `voided_keys`, never reused) |
| Staleness | `is_superseded` | a moved source tip or target tip voids the plan and any hand-off made at the old tip |
| Exact-head hand-off decision | `exact_head_gate.decide`, `handoff_key` | pure label-triggered decision for one sync PR: trigger only from an allow-listed actor, holds stop everything, review PASS for exactly the current head and base tip, the module's own minimum checks (`checks` + `real-chrome`, SHA-bound) all SUCCESS, an accepted non-author reviewer, authorized author and repo from a `Policy` that cannot be widened by the PR, gate PASS with no denies, one hand-off per (PR, head, base tip); never merges. Trusted boundary: the caller reads labels, reviews, checks and gate results from authenticated GitHub sources and re-reads right before emitting the hand-off; the function evaluates a private snapshot and cannot verify who authored a review comment or which workflow produced a check |
| Snapshot adapter (offline) | `snapshot.build_state`, `snapshot.evaluate`, `FakeReader`, `RealReader` | fail-closed adapter from read-only GitHub and owner-gate snapshots (PR, branch tip, behind_by, check runs, comments, label events, gate JSON) to the exact-head decision state; the PR, base tip and label events are re-read and must not change, checks need the exact head and workflow provenance, comments and events are ordered by id and must be complete, and the exact reviewed base SHA must be PROVEN (review line `base=<sha>` and gate `base_sha`; today's schemas carry neither, so real data is not ELIGIBLE yet: the missing contract) with no weaker mode; no transport exists (`RealReader` always refuses), nothing is written |
| Conflict report (offline) | `conflict_report.report`, `plan_no_api` | read-only textual merge-conflict classification of a sync via the legacy three-argument `git merge-tree` (only `rev-parse`, `merge-base`, `merge-tree` and `ls-tree` may run; every other git command is refused before a process starts): CLEAN only when positively proven (textually clean; semantic breakage is only visible to CI), CONFLICT with the conflicted files and the forbidden-path subset, or PROVISIONAL for anything unproven (binary or mode changes, directory/file clashes, both-side removals, unrecognised output, stderr); with no model, CONFLICT and PROVISIONAL are the hold `sync:needs-human` with the report; never applies a patch, writes a ref or labels |
| Release-stage adapter (offline) | `release_stage.verify_stage` | pure evaluation of the per-version release-entry propagation conditions (the propagation part of VERSION-DAG section 6 item 2; items 1 and 3 are not evaluated beyond `upstream.released`) for one downstream: current branch tip equals the candidate, the upstream is RELEASED with a recorded final commit (a reviewed checkpoint never counts), the candidate contains it (exact-pair ancestry), the sync is in the ledger for this candidate, every revalidation item is PASS for the exact candidate; official CIB-42 rows 42-5/7/9 need a validated official acceptance, never CI evidence; DONE / WAITING / BLOCKED / HOLD, never READY_FOR_RELEASE, no release, tag, promotion or write. Repo-local only: the shared skill tree is outside this RC's write scope (integration hold) |
| Model boundary (offline) | `claude_adapter.propose`, `FakeTransport`, `RealTransport` | typed, validated proposals (conflict/repair patch, compat triage, draft) from scrubbed, delimited untrusted text; per-wave token budget, per-kind attempt limits, forbidden-path refusal, injection hold; disabled by default; **no network code, no key, no real transport** (the real one always refuses until an owner-authorised change) |
| Conflict plan (offline) | `conflict_plan.plan` | joins the conflict report to the model boundary: CLEAN makes no call; PROVISIONAL, a forbidden path, a mode other than `propose`, or an unreadable input is `sync:needs-human` with no call; a CONFLICT limited to allowed files may be put to the (offline) adapter, and a validated patch is only PROPOSED (data, never applied, hold stays); any refusal is `sync:needs-human` |
| Shadow replay (offline) | `replay.replay`, `replay.py` | replays every RECORDED sync of the source into each downstream branch through the shadow planner in its own throwaway shared clone (every git command runs with a scrubbed `GIT_*` environment; the source repository is only read): for each sync merge (direct, or a pull-request head that merges the source) it reconstructs the source tip as of the merge's committer time and judges the synced commit against it: `at_tip` (the planner plans exactly `source@synced->target@first parent` and the target is clean afterwards), `stale` (the human synced an older commit than the tip at merge time, e.g. a sync PR that stayed open while the source moved: a counted divergence), `indeterminate` (not judged); every merge is counted in exactly one shape (shared_history, already_held, not_source, direct, pr_head, ambiguous, unknown) with exact outer/inner parent examples, ambiguous and unknown shapes are never judged and make the replay incomplete (exit 3), and `by_shape` splits direct from pull-request-head syncs; exit 0 only when at least one sync was judged and none diverged or stayed indeterminate, 1 on a stale sync or planner error, 3 when nothing (or not everything) could be judged, 2 on a failed replay; the planner's own git reads run with the same scrubbed environment; evidence for the PLANNING part of the shadow exit criterion only (not conflicts, review, CI or the merge) |
| Shadow orchestration (offline) | `orchestrate.aggregate` | read-only aggregate over EVERY downstream target of a source branch: the planner (`shadow_plan`) plus the per-version release-entry stage adapter, each target re-read live (its tip, holds, evidence): HOLD if any target is held, BLOCKED for an absent ref, no target, an unplannable source or stale or failed stage evidence, WAITING while any target is behind, NOOP only when every target already contains the source tip and nothing is held or blocked; release-entry readiness is reported separately and a NOOP never claims it; no model, no write, no label, no release |
| Holds | `holds_for` | `sync:hold`, `sync:needs-human` and caller-supplied implicit holds stop every action on the item |
| State machine | `STATES`, `TRANSITIONS`, `check_transition` | DETECTED to RECORDED; `MERGED` is only ever OBSERVED and only after `HANDED_OFF`; the agent never merges |
| Journal | `Journal` | append-only, one new exclusively-created file per transition, never edited or deleted; replay resumes after a crash with no repeated step |
| CLI | `shadow.py` | prints (and with `--out` writes once) what the agent would do for the current wave |

Run: `python3 tools/propagation/shadow.py --repo . --source mvp-1.1` and `python3 -m unittest -v tools/propagation/test_propagation.py`
(42 offline tests on throwaway git repositories; no network).

## Not built yet (each needs the owner's decision, see DESIGN-NOTE section 17)

Generating the sync branch and PR, CI repair, review routing, the hand-off record, the ledger writer, any model call, labels, the
separate author identity. The merge is never an action of this agent: the independent merger (Codex through the GitHub connector)
merges after a fresh gate; the agent only verifies afterwards.

## Reusable skill interface and release-skill stage

`propagate(config, request) -> Result` (DESIGN-NOTE section 5): `request.kind` is one of detect, plan, generate, repair, route_review,
handoff, verify, record, resume; `Result.status` is DONE, WAITING, BLOCKED, NOOP or HOLD with evidence ids and the next wake. This
module implements `detect`, `plan` and `resume` (journal replay) in shadow mode; the CIB adapter is `parse_dag` + `ReadOnlyGit`.

Release-skill integration (one stage, no file in the skills tree is changed here): before the release-entry checklist a per-version
release run calls `propagate(kind=detect)` for every downstream node of the DAG and proceeds only when the result is NOOP (every
downstream branch already contains the source tip), or lists the waiting waves as BLOCKED with their keys. A release itself, a tag or a
publication is never a step of this module.

Journal keys written before the target tip became part of the key (`source@sha->target`) never match a new key: such a plan is made again, fresh. No journal in that format exists yet.
