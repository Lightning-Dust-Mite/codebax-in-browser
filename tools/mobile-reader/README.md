# Mobile reader (CIB-259)

A static, self-contained phone reader on ONE pinned public repo: `developit/mitt@6b41670516ed8e8b738612f60491995470aa63b3`, TypeScript.
Definitions and usages come from the real RefWing indexer (`apps/extension/src/indexer/ts`) run at build time; the page only decodes the
shards (`defShard`, `refShard`). No Cloud login, no runtime network call except its own `data.json`, no analytics, no secrets.

## Build and serve (loopback only)

```
node tools/mobile-reader/build.mjs            # -> tools/mobile-reader/dist/{index.html,reader.js,data.json}
node tools/mobile-reader/serve.mjs            # http://127.0.0.1:8765/   (127.0.0.1 only)
```
The build downloads the pinned tarball once (unauthenticated, codeload.github.com) into `~/.cache/codebax-mobile/`.

## Tests

```
node --test tools/mobile-reader/logic.test.mjs                       # unit
node tools/mobile-reader/e2e.mjs [--engine chrome|webkit|all]        # needs dist/; Chrome for Testing + cached Playwright WebKit
```
E2E labels: CHROME-EMULATED (viewport + touch emulation in desktop Chrome), WEBKIT-SIMULATED (Playwright WebKit on macOS). Neither is a
physical iPhone: physical Safari is NOT_RUN.

## Phone-only trial (after the owner publishes the private preview)

1. Open the private preview URL (`https://p-dev-N.horo.run/`, Cloudflare Access login) in iPhone Safari.
2. Header shows `developit/mitt @ 6b41670516ed`. Scroll and select text: both must work natively.
3. In `src/index.ts`, tap `Handler` on line 12 (dotted underline). Sheet: `Definition: src/index.ts:5`.
4. Tap `Go to definition`, then `← Back`: you are on line 12 at the same scroll position, the token highlighted.
5. Tap the token again, `Usages (4)`: lines 12, 26, 31, 50. Tap one, then `← Back`.
6. Pick `test/index_test.ts` in the file menu: most tokens there say "No verified answer" (the `'..'` import is not in the snapshot).
7. Stale check: cannot be provoked from the phone; covered by the unit/E2E tests (mismatched revision is refused with a red banner).

## Private preview compatibility (do not publish from here)

`dist/` has a top-level `index.html` and only `.html/.js/.json` files (3 files, ~55 KB; limits 5000 files / 300 MB). No `.cbxindex`, no `.ts`
sources (the sources ship inside `data.json`). Owner command, later: `preview publish-dev --src tools/mobile-reader/dist --label refwing-mobile-reader --review`.
