# Ticket id verification (CIB-147)

## Why this exists
On 2026-12-07 fifteen PRs (#276 to #290) were opened under ticket ids CIB-85 to CIB-100.
Those keys had been created in Jira on 2026-12-05 as Website and Blog tickets, so every PR
pointed at an unrelated ticket. The ids reached workers as plain labels and nobody fetched
the Jira issue. The PRs were re-pointed afterwards (CIB-27, CIB-28, CIB-29, CIB-77,
CIB-143 to CIB-146); branch names and commits keep the old ids.

## Rule
Jira is the only source of ticket ids. A key is valid for a branch, PR or worker only after
the issue has been fetched by that exact key and its summary matches the intended work.

## Mandatory step before assigning an id
1. Fetch the issue by key (for example `getJiraIssue` with `fields: ["summary", "issuetype", "status", "parent", "fixVersions"]`).
2. Compare the summary, type and parent epic with what the work will actually do.
3. Match: use the key. Same area but wider scope: use the key and record the scope in the PR body.
   No match: create the ticket in Jira first (under a suitable epic, with the Fix Version and
   the summary prefix convention such as `[MVP1]`), read it back, then use the key it returns.
4. Never pick the "next" number, reuse a number from an earlier session, or write a key from
   memory or from local state files such as `CAMPAIGN_STATE.json`. Jira allocates keys; other
   sessions create tickets concurrently, so a locally guessed number can already exist.
5. Fix Version and base branch must agree. Work for a later version is not implemented on `mvp-1.0`.

## Subagent and worker prompts
A prompt that names a ticket carries both the key and the Jira summary, copied from the fetch
in step 1, for example `CIB-143 "[MVP1] Partial-index serving: ..."`. A prompt must not say
"ticket X as a label". If the worker's real task no longer fits the summary, it stops and asks
the coordinator rather than keeping the key.

## PR and branch checks
- Branch: `<version>/<KEY>/<type>/<summary>`; PR title `[KEY] <emoji> (<scope>): <summary>`.
- Before opening a PR, re-read the issue and confirm the title still matches the PR scope.
- A PR whose key later turns out to be wrong gets its title and `Jira:` line corrected, and one
  factual comment on both the correct ticket and the unrelated one. Branch names and merged
  commits are not rewritten.
