# Restricted beta path (prepared, not started)

Status: **paper and scripts only**. Nothing here is deployed, published or shared. Starting it needs the founder's separate decision (FOUNDER-20270101-TRIAL-01: no public rollout, store publication, release GO, spend, access grants or credentials). Jira CIB-45. Last reviewed 2027-01-02 against mvp-1.1 `32d9bc3f8ce0` and the RefWing SaaS restricted-beta readiness notes (2027-01-01).

## What a restricted beta is

A small, named group installs a private evaluation build of the extension by hand, with Cloud **off**, and reports what they see. No store listing, no public URL, no telemetry, no account. Optionally the same people open the phone reader on an owner-only preview.

## Ingredients that exist today

| Need | Existing piece | State (evidence label) |
|---|---|---|
| Private installable build with revision, hash, location, install and remove steps | `node tools/tooling-checks/eval-build.mjs all --py-engine-dir <dir>` (`build` then `package`; `verify` separate, or `all --verify`) | merged; output in `~/.cache/codebax-eval/<shortsha>/` with `INSTALL.md` and `eval-manifest.json`. Latest: `32d9bc3f8ce0`, zip SHA-256 `c88e469d...64da` (CIB-45 comment 35095) |
| The revision is visible in the product | options page last line `Build <12 hex>` (PR #1024) | LOCAL/PASS (`options-build-revision` in `verify`) |
| Proof the build is local-only by default | `eval-build.mjs verify`: real Chrome for Testing, throwaway profile, live github.com, net log judged by request initiator, fail closed | LOCAL/PASS at `32d9bc3f8ce0` for TypeScript and Python (`g2-typescript-live`, `python-live-github`, `egress`, `egress-python`): source is the run's own `verify/SUMMARY.md` on the M3 (`~/.cache/codebax-eval/32d9bc3f/verify/`) and CIB-45 comment 35095; it is NOT committed to the repo. The committed text evidence is older: the live Python journey PASS at `6fb1afd5` (`docs/engineering/evidence/CIB-45/python-live-2027-01-01/`), where the TypeScript live part of that invocation was BLOCKED by the GitHub rate limit; extension code changed after that commit (Cloud paths, inert in this build), which is why `verify` was rerun at the final tip. Extension-started requests only to `api.github.com` and `codeload.github.com`. Not a hosted-CI result |
| Python | engine built from the pinned pyright 1.1.415 overlay (`tools/pyright-browser`), files pinned in `apps/extension/py-engine.lock.json` | EXPERIMENTAL; usages state is `partial`; accuracy measurement is tracked separately (see "Known limits") |
| Phone trial without a laptop | `tools/mobile-reader` (TypeScript `developit/mitt`, Python `hukkin/tomli`) on an owner-only preview (`preview publish-dev`, Cloudflare Access + MFA) | deployed to one owner-only slot; footer shows `Reader build <12 hex>`; CHROME-EMULATED and WEBKIT-SIMULATED e2e pass; physical iPhone: founder feedback recorded on CIB-259 for the first version, re-test of the current version pending |
| Cloud sign-in, if ever enabled | CIB-228 (sign-in, session view, Refresh, Sign out, signed-in definition lookup, 401 handling), Option A per-install proof key, exact single origin | REAL-LOCAL-LOOPBACK against SaaS's isolated fixture server, FIXTURE identity, host permission SIMULATED (CIB-228 comments 35063, 35069, 35086). **No deployed API origin exists**, so Cloud stays OFF and the origin literal stays UNSET in every build a tester receives |

## Steps the founder (or an authorised maintainer) would run

1. Decide the tester list and the time window. Record it on CIB-45. (Human decision: who, when.)
2. Build and package at a chosen commit on a clean tree: `node tools/tooling-checks/eval-build.mjs all --py-engine-dir <engine dir> --out <dir>`. The tool refuses a dirty tree unless `--allow-dirty`, and `package` refuses a stale build stamp.
3. Run `verify` once on that exact zip and keep `verify/SUMMARY.md`. If it reports NOT_RUN or NOT_VERIFIED for any part, say so to testers; do not round it up. `verify` needs the unauthenticated GitHub API quota (its preflight requires 8 calls per live flow: 48 up front for the 6 TypeScript flows, then 8 for the Python journey, of the 60 calls per hour per IP; actual use measured in earlier runs is about 30 calls): run it on a fresh hour.
4. Send each tester, over a channel the founder already uses privately: the zip, its SHA-256 (from `eval-manifest.json`), `INSTALL.md`. The tester checks the hash before loading.
5. Testers load it unpacked in Chrome with a **fresh profile** (not their daily one), confirm the options page shows the same `Build <12 hex>` as `eval-manifest.json`, and exercise index, definition, usages, back, dashboard, clear on public code (a TypeScript file and a Python file).
6. Collect feedback by reply; no data leaves the tester's browser by default.

## What is measured, and what is not

Measured (LOCAL, real Chrome for Testing, see `docs/engineering/GOLDEN-JOURNEYS.md`): the journeys in `verify`, the default-local network egress, the build revision shown in the UI. Not measured: latency or memory on a tester's machine, any hosted CI, Firefox, physical iPhone, a tester's own daily browser profile. A tester's report is the only evidence for those; treat it as a report, not a pass.

## Teardown and revocation

- Tester: remove the extension (`chrome://extensions` -> Remove) and delete the folder. `INSTALL.md` says this.
- Maintainer: delete the output directory; the zip has no auto-update and no server side, so there is nothing to revoke remotely.
- Phone reader: `preview revoke <slot>` removes the preview immediately; owner-review leases renew by themselves until ended (`preview review <slot> --end`).

## Gates that stay closed (each needs its own human decision)

- public rollout, store submission (including unlisted), tags and package publication;
- any Cloud origin, account, billing or credential. Per the SaaS readiness notes, a restricted beta with OTHER testers also needs a reachable API origin (a named owner-only tunnel/Access route) and a real identity provider (an OAuth app); both are founder decisions, neither exists, and until then Cloud sign-in is FIXTURE only and real OAuth is NOT_VERIFIED;
- DNS or any public hosting;
- Release GO.

## Known limits of this path today

- Python is EXPERIMENTAL: usages are reported `partial`, 329 of 1589 occurrences in the `tomli` snapshot have more than one declaration, and the phone sheet still says "Definition: path:line" for those (follow-up: word it "a definition, there may be others"). Accuracy numbers on more files: NOT_VERIFIED until the measurement in `docs/engineering/evidence/CIB-45/` lands.
- On a live page, the Python journey proves the definition, a scripted back and the usages row text; the product back chip and pressing a usages row on a live Python page are NOT_VERIFIED here. A Cmd-click far down a long file answered "Could not read this line" in one run (a product finding, not worked around).
- The lookup that asks Cloud (signed-in, opt-in, offer-only) has been run only against a local fixture with one repository; the server's line and column base is confirmed by one fixture point only.
- No physical iPhone or independent-machine install of the evaluation build has been done; evidence is Chrome for Testing in throwaway profiles. The native browser permission prompt for Cloud has never been exercised (Cloud is off in this build anyway).
- SaaS notes: the audit log archive, rate limiter and replay cache are per instance, acceptable only for a single instance; billing is not part of a restricted beta.
- The Cloud server answers every denial (unknown repository, not indexed, not pinned, stale key) with the same 404, so the extension cannot tell a tester why a Cloud lookup returned nothing; it falls back to the local answer.

## What feedback to ask for

Whether install and remove worked from `INSTALL.md` alone, whether the `Build` line matched, what they expected a lookup to do versus what happened, any request that surprised them in the network panel (expected: only `api.github.com` and `codeload.github.com`), and for Python, any definition or usage that was wrong or missing (with the repo, commit and file).
