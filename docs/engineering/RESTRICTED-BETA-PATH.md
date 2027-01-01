# Restricted beta path (prepared, not started)

Status: **paper and scripts only**. Nothing here is deployed, published or shared. Starting it needs the founder's separate decision (FOUNDER-20270101-TRIAL-01: no public rollout, store publication, release GO, spend, access grants or credentials). Jira CIB-45.

## What a restricted beta is

A small, named group installs a private evaluation build of the extension by hand, with Cloud **off**, and reports what they see. No store listing, no public URL, no telemetry, no account.

## Ingredients that already exist

| Need | Existing piece | State |
|---|---|---|
| Private installable build with revision, hash, location, install and remove steps | `node tools/tooling-checks/eval-build.mjs all` (`build` then `package`; `verify` is separate, or `all --verify`) | merged (#1020, #1022); output in `~/.cache/codebax-eval/<shortsha>/` with `INSTALL.md` and `eval-manifest.json` |
| Proof that the build is local-only by default | `eval-build.mjs verify` (real Chrome for Testing, throwaway profile, net log judged by initiator) | TypeScript PASS on live GitHub (tool run at revision 51cd8f9e, recorded in the #1020 description); Python NOT_RUN (no engine artifact, no live Python scenario) |
| Phone trial without a laptop | `tools/mobile-reader` published to an owner-only preview (`preview publish-dev`, Cloudflare Access + MFA) | was published once to an owner-only slot for a device check (lease 7 days; whether it is still live is NOT_VERIFIED here); physical iPhone NOT_RUN |
| Cloud sign-in, if ever enabled | CIB-228 (#1016, #1017, #1019, #1021), Option A opt-in, exact origin, revoke | works against SaaS's local fixture server; **no deployed origin exists**, so Cloud stays OFF and the origin literal stays UNSET |

## Steps the founder (or an authorised maintainer) would run

1. Decide the tester list and the time window. Record it on CIB-45. (Human decision: who, when.)
2. Build and package at a chosen commit on a clean tree: `node tools/tooling-checks/eval-build.mjs all --out <dir>`. The tool refuses a dirty tree unless `--allow-dirty`, and `package` refuses a stale build stamp.
3. Run `verify` once on that exact zip and keep `verify/SUMMARY.md`. If it reports NOT_RUN or NOT_VERIFIED for any part, say so to testers; do not round it up.
4. Send each tester, over a channel the founder already uses privately: the zip, its SHA-256 (from `eval-manifest.json`), `INSTALL.md`. The tester checks the hash before loading.
5. Testers load it unpacked in Chrome with a **fresh profile** (not their daily one), exercise index, definition, usages, back, dashboard, clear on public code, and report the revision shown in `eval-manifest.json`.
6. Collect feedback by reply; no data leaves the tester's browser by default.

## Teardown and revocation

- Tester: remove the extension (`chrome://extensions` → Remove) and delete the folder. `INSTALL.md` says this.
- Maintainer: delete the output directory; the zip has no auto-update and no server side, so there is nothing to revoke remotely.
- Phone reader: `preview revoke <slot>` removes the preview immediately.

## Gates that stay closed (each needs its own human decision)

- public rollout, store submission (including unlisted), tags and package publication;
- any Cloud origin, account, billing or credential;
- DNS or any public hosting;
- Release GO.

## Known limits of this path today

- Python is NOT_RUN end to end.
- The revision shown *inside* the extension UI is NOT_VERIFIED (it is in the manifest and INSTALL.md only).
- No physical iPhone or independent-machine install has been done; the evidence is from Chrome for Testing in throwaway profiles.
- The native browser permission prompt for Cloud has never been exercised (and Cloud is off in this build anyway).
