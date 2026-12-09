# Proposal: refresh licence-snapshot.json for the CIB-32 override bump

Status: needs a protected-path edit (`tools/quality-gates/licence-snapshot.json`), which this worker may not make.

The CIB-32 dependency overrides change four lockfile packages, so the licence gate (`tools/quality-gates/licences.test.mjs`,
"Lint exclusion manifest covers every unlinted JS/TS file" job step) fails with 4 missing and 5 stale snapshot entries:
serialize-javascript 6.0.2 to 7.1.5 (BSD-3-Clause), tinypool 1.1.1 to 2.2.0 (MIT), uuid 8.3.2 to 11.1.1 (MIT),
websocket-driver 0.7.5 to 0.8.3 (Apache-2.0), and randombytes@2.1.0 (MIT) removed from the lockfile.
All new licences are already permitted by the allowlist (same licence ids as before).

Apply `docs/engineering/proposals/CIB-32-licence-snapshot.patch` (`git apply`) on this branch, in a commit by someone allowed to touch that path.
The patch is the output of `node tools/quality-gates/licence-refresh.mjs` minus one unrelated hunk: a full regeneration also flips
`require-like@0.1.2` from MIT to null (npm registry metadata drift, not caused by this change); that hunk is deliberately excluded
and should be handled separately.

## Update 2026-12-10: applied

The founder authorized agent edits to `tools/quality-gates/`, so the patch is now applied directly to `licence-snapshot.json` on this branch.
The `require-like@0.1.2` MIT-to-null registry drift hunk is deliberately NOT applied; it is unrelated to CIB-32 and needs separate handling.
