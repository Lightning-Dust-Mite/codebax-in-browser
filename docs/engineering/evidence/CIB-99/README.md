# CIB-99 evidence (PR #290, stacked on #288)

Jira: CIB-99. Status of the whole set: **evidence of a developer preview, not a released build. Tier A accuracy is NOT_VERIFIED.**

| Directory | What | Class |
|---|---|---|
| `live-github-ux/` | index -> partial -> next lookup without reload -> Dismiss / Escape -> definition, on github.com | real live github.com, real browser |
| `historical-failures/` | earlier runs that showed the defects this PR fixes (kept on purpose) | real live github.com, real browser |
| `fixture/` | the partial-index "not found" message on the harness fixture page | real-browser fixture (no github.com) |

Labels used: `real live github.com` (real site, signed out, real Chrome, real extension build), `real-browser fixture` (real Chrome and extension,
page served by the harness), `mock`, `emulated`, `real device`. Today nothing here is a mock, an emulation or a real device.

Provenance (all items): Chrome for Testing, macOS 15.7.9 (Darwin 24.6.0, x86_64 host), headful, own throwaway profile on 127.0.0.1:9340
(never the founder profile), signed out of GitHub, build with `CODEBAX_SERVE_PARTIAL_TIER_A=1`. Test repository: `sindresorhus/ky` pinned at
commit `3541888878c4d303a8bc2ad61815f4e048f55a5d`, file `source/errors/HTTPError.ts`; target `source/errors/KyError.ts#L8`.
Chrome version of the live runs: the hosted/pinned harness uses Chrome for Testing 158.0.8127.107; the local live runs used the local
Chrome for Testing build whose exact version string was NOT recorded in the logs (NOT_VERIFIED; the PR body says 143).

Tested commit and build identity: the live screenshots were taken on 7 Dec 2026 13:51-13:52 local time from the worktree build of this
branch; the extension source was unchanged by the later commits (`9e40092`..`f6ad3e5` and this PR's later commits touch tests, harness and
docs only), so the product source is that of `ce08b8b`'s tree. The exact SHA and the build checksum of that run were NOT recorded:
**NOT_VERIFIED**. For reference only, the build output present in the worktree at 14:00 (after the runs) has sha256
`lazy.js fd4c5247a1dd1f253d609e6a3f996731d2a690cb084f1b98c75393eba773623a`,
`background.js 6e322b96296f812aee4ba430ef2cc626d9184f2c262024ff3040c98e7a0512e8`; it is not claimed to be the build that was photographed.

Source files and licence: the screenshots show the public repository `sindresorhus/ky` (Copyright Sindre Sorhus, MIT licence,
https://github.com/sindresorhus/ky/blob/main/license) and the GitHub web UI as rendered for a signed-out visitor. Shown here only as
evidence of a tool's behaviour, with attribution. No personal data, credentials, usernames, absolute home paths, tabs or bookmarks are in
any image (each was inspected; the screenshots are page content only, no browser chrome). The originals are untouched in
`founder-test/screens/real-github-ux/` (37 files); these are resized copies (1000 px wide, JPEG quality 72, each under 120 KB; no GIF;
12 images, about 1.2 MB in total; PNG optimisers were not available, and plain PNG at this size exceeded the 150 KB cap).

Audit of the 37 originals: 33 images + 3 logs + this selection. Byte-identical pairs: `02-alt-click-t3000` = `t1200`, and
`index-done-escape-05` = `index-done-dismiss-05`; Dismiss and Escape end in the same pixels (`06`). Not selected as redundant: the
`mobile-*` set (390x844, same states as `desktop-*` in a narrow viewport; an emulated viewport, not a real device), `desktop-01/02/04/06`,
`02-alt-click-t300/t3000`, and the per-mode duplicates of steps 1-3 of `index-done-dismiss-*` and `index-done-escape-*`.

Reproduction (live): build with `CODEBAX_SERVE_PARTIAL_TIER_A=1 pnpm --filter @codebax/extension build`; start Chrome for Testing with
`--load-extension=<build>` and a fresh profile; open
`https://github.com/sindresorhus/ky/blob/3541888878c4d303a8bc2ad61815f4e048f55a5d/source/errors/HTTPError.ts`; Cmd-click `KyError` on line 4.
Reproduction (hosted harness, LOCAL_EQUIVALENT): `node tools/chrome-e2e/run.mjs` with `CHROME_BIN`, `EXT_DIR`, `SW_BUNDLE`, `OUT_DIR`
(see `docs/engineering/HOSTED-CHROME-E2E.md`).
