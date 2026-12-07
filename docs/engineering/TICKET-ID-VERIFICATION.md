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

## Tooling
`tools/ticket-id/verify-ticket-id.mjs` is a dependency-free helper for step 1 and 2 above.

```
node tools/ticket-id/verify-ticket-id.mjs CIB-143 "partial index serving"
node tools/ticket-id/verify-ticket-id.mjs --check-pr 290
```

- Credentials come only from the environment: `JIRA_BASE_URL` (for example `https://<site>.atlassian.net`), `JIRA_EMAIL`, `JIRA_API_TOKEN`. They are never printed. If one is missing the script exits 2 (BLOCKED).
- Exit codes: 0 match, 1 mismatch or unknown key, 2 BLOCKED (credentials missing or refused, Jira unreachable), 64 usage.
- Key mode fetches the issue and requires at least half of the intent words (case-folded, plural endings dropped, `[tag]` prefixes and stopwords ignored) to appear in the Jira summary.
- `--check-pr <number>` reads the PR with `gh pr view`, then flags: no leading `[KEY]` in the title, no `Jira:` line, title key different from the `Jira:` line or the branch key, and a PR title that shares no word with the Jira summary of its key.
- The word match is a heuristic that catches unrelated tickets. It does not replace reading the summary: a MATCH still needs a human or coordinator check of type, epic and Fix Version.
- Unit tests use a stub fetch and need no network: `node --test tools/ticket-id/*.test.mjs`.

### Current status
No credentials are provisioned for this repository yet, so the script cannot run against live Jira here. Until they are, the check stays manual: fetch the issue with the Atlassian MCP `getJiraIssue` and compare, as in the steps above.

### Proposed CI wiring (not applied)
Workflows are protected, so this is a proposal for the owner. It would run the unit test in the existing `checks` job and, once secrets exist, the PR check:

```yaml
- run: node --test tools/ticket-id/*.test.mjs
# after JIRA_BASE_URL, JIRA_EMAIL and JIRA_API_TOKEN exist as repository secrets:
- run: node tools/ticket-id/verify-ticket-id.mjs --check-pr ${{ github.event.pull_request.number }}
  if: github.event_name == 'pull_request'
  env:
    JIRA_BASE_URL: ${{ secrets.JIRA_BASE_URL }}
    JIRA_EMAIL: ${{ secrets.JIRA_EMAIL }}
    JIRA_API_TOKEN: ${{ secrets.JIRA_API_TOKEN }}
    GH_TOKEN: ${{ github.token }}
```
