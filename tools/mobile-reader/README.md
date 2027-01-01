# Mobile reader (CIB-259)

A static, self-contained phone reader on two pinned public repos, chosen with the selector in the header:

| Set              | URL           | Repo @ revision                                                                                | Language   | Status       |
| ---------------- | ------------- | ---------------------------------------------------------------------------------------------- | ---------- | ------------ |
| `mitt` (default) | `/`           | `developit/mitt@6b41670516ed8e8b738612f60491995470aa63b3`                                      | TypeScript | as before    |
| `tomli`          | `/?set=tomli` | `hukkin/tomli@36ef51d6a5a55e0eca077b58695390d041061bd4` (tag 2.0.1, `src/tomli/*.py`, 4 files) | Python     | EXPERIMENTAL |

Definitions and usages come from the real RefWing indexers run at build time (TypeScript: `apps/extension/src/indexer/ts`; Python:
`apps/extension/src/indexer/py` over the pinned Pyright engine, see below); the page only decodes the shards (`defShard`, `refShard`).
No Cloud login, no runtime network call except its own `data.json` / `data-tomli.json`, no analytics, no secrets.
Each data set carries its own revision, shown in the header (`hukkin/tomli @ 36ef51d6a5a5`); an answer for any other revision is refused
with a red banner. The Python set says it is experimental (banner + sheet footnote) and its usage count reads `Usages (N, may be incomplete)`
(`N+` when the indexer itself dropped rows), never a bare total.

### Python engine input

The Python build needs the pinned Pyright engine files `codebaxEngine.js` and `typeshed-stdlib.js` (built by `tools/pyright-browser`, see
`apps/extension/py-engine.lock.json`). By default they are read from `~/.cache/codebax-eval/pyengine-1.1.415` (override:
`CODEBAX_PYENGINE_DIR`). The build checks their sha256 and size against the lock file and stops with `BLOCKED: ...` on a mismatch or when the
real indexer does not return a complete verdict; it never writes definitions or usages by any other route. The engine runs in a Node `vm`
context, driven by the extension's own `runPyWorkerRequest` and `refsOf`.

## Build and serve (loopback only)

```
node tools/mobile-reader/build.mjs            # -> tools/mobile-reader/dist/{index.html,reader.js,data.json,data-tomli.json}
node tools/mobile-reader/serve.mjs            # http://127.0.0.1:8765/   (127.0.0.1 only)
```
The build downloads each pinned tarball once (unauthenticated, codeload.github.com) into `~/.cache/codebax-mobile/`.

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
7. Selector: choose `hukkin/tomli (Python, experimental)`. Header shows `hukkin/tomli @ 36ef51d6a5a5`, a yellow "Experimental (Python)" banner appears.
   In `src/tomli/_parser.py` line 111 tap `create_list_rule`: `Definition: src/tomli/_parser.py:302`, `Go to definition`, `← Back`; tap `out`,
   `Usages (5, may be incomplete)`. Builtins such as `ValueError` say "Defined in a library outside this repository."
8. Stale check: cannot be provoked from the phone; covered by the unit/E2E tests (mismatched revision is refused with a red banner).

## Private preview compatibility (do not publish from here)

`dist/` has a top-level `index.html` and only `.html/.js/.json` files (4 files, ~165 KB; limits 5000 files / 300 MB). No `.cbxindex`, no `.ts`
sources (the sources ship inside `data.json`). Owner command, later: `preview publish-dev --src tools/mobile-reader/dist --label refwing-mobile-reader --review`.
