# Mobile reader (CIB-259, UX CIB-260)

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

### Code viewer (CIB-260)

- **Syntax colours** come from `tokenize.mjs`, a small local lexical tokenizer (TypeScript and Python: keywords, literals, strings incl.
  triple-quoted/prefixed/template, comments, numbers, decorators, capitalised names as types, names before `(` as calls). It runs in the page
  on the file text already in `data*.json`: no library, no request, `data*.json` unchanged (so the revision/stale-result protection is the
  same). Its tokens are contiguous `[start, end)` UTF-16 ranges whose slices reproduce the source exactly; an unterminated string ends at
  the line end, an unterminated comment or triple-quoted string at the end of the text. It is a highlighter, not a parser (no contextual
  keywords beyond `type`/`from`, f-string expressions are not coloured separately).
- **Symbols stay a separate layer**: the tappable `.tok` spans come only from the index occurrences and are marked with a light background
  (selected: stronger background + ring), not an underline, so they never change a token's colour.
- Text is built with `createElement`/`textContent`; repo text is never injected as HTML.
- Lines are 13.5px monospace at 1.4 line height. **Wrap** is on by default (hanging indent); `Wrap: off` gives single-row lines that scroll
  sideways inside the code box, with sticky line numbers. The target line has a tinted background plus a left bar.
- The repository and file selectors are full-width native pickers; the sheet has a 48px close button and closes on an outside tap or Escape.
- Colours follow `prefers-color-scheme`; every text colour is at least 4.5:1 (WCAG AA) on the page, target-line and symbol backgrounds
  (asserted in e2e for both schemes).

### Build footer (verify which build is deployed)

The last line of the page is `Reader build <12 hex> · mitt <12 hex> · tomli <12 hex>`: the commit of this repository the page was built
from (`git rev-parse HEAD`, 12 lower-case hex, stamped into `index.html` by `build.mjs`) and the two pinned data revisions. Text only, no extra
request. Rules (same 12-hex convention as the extension's options-page `Build <12hex>` line):

- **Clean stamp = clean committed checkout.** If tracked files differ from HEAD the footer reads `Reader build <12 hex> +dirty`; build from
  a clean checkout to get a clean stamp (untracked files do not count).
- `CBX_BUILD_REVISION=<12 or 40 lower-case hex>` overrides the stamp (for a build without a git checkout); an invalid value fails the build.
  It cannot know whether the tree was dirty, so it never adds `+dirty`.
- A missing or malformed stamp renders `Reader build unknown`, never a made-up value.

Verify a deployment (`https://p-dev-4.horo.run/`):

1. `preview verify p-dev-4` (owner tool, not available to the build agent; its output was not checked here): confirm the slot serves the files you published.
2. Open the page and read the footer: the first hash must equal `git rev-parse --short=12 HEAD` of the merged tip the build was made from.
3. Files, from the checkout you built: `cd tools/mobile-reader/dist && shasum -a 256 index.html reader.js data.json data-tomli.json`; the
   the same digests for the served files (`curl -s https://p-dev-4.horo.run/<file> | shasum -a 256`, behind the Access login) show the deployed bytes are that build; the stamp is inside `index.html`.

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
node --test tools/mobile-reader/*.test.mjs                           # unit (logic, tokenizer, build stamp)
node tools/mobile-reader/e2e.mjs [--engine chrome|webkit|all]        # needs dist/; Chrome for Testing + cached Playwright WebKit
```
E2E labels: CHROME-EMULATED (viewport + touch emulation in desktop Chrome), WEBKIT-SIMULATED (Playwright WebKit on macOS). Neither is a
physical iPhone: physical Safari is NOT_RUN.

## Phone-only trial (after the owner publishes the private preview)

1. Open the private preview URL (`https://p-dev-N.horo.run/`, Cloudflare Access login) in iPhone Safari.
2. Header shows `developit/mitt @ 6b41670516ed`. Scroll and select text: both must work natively.
3. In `src/index.ts`, tap `Handler` on line 12 (light background behind symbols). Sheet: `Definition: src/index.ts:5`.
4. Tap `Go to definition`, then `← Back`: you are on line 12 at the same scroll position, the token highlighted.
5. Tap the token again, `Usages (4)`: lines 12, 26, 31, 50. Tap one, then `← Back`.
6. Pick `test/index_test.ts` in the file menu: most tokens there say "No verified answer" (the `'..'` import is not in the snapshot).
7. Selector: choose `hukkin/tomli (Python, experimental)`. Header shows `hukkin/tomli @ 36ef51d6a5a5`, a one-line "Experimental (Python): may be incomplete" caveat appears (tap it for the detail).
   In `src/tomli/_parser.py` line 111 tap `create_list_rule`: `Definition: src/tomli/_parser.py:302`, `Go to definition`, `← Back`; tap `out`,
   `Usages (5, may be incomplete)`. Builtins such as `ValueError` say "Defined in a library outside this repository."
8. Stale check: cannot be provoked from the phone; covered by the unit/E2E tests (mismatched revision is refused with a red banner).

## Private preview compatibility (do not publish from here)

`dist/` has a top-level `index.html` and only `.html/.js/.json` files (4 files, ~176 KB; limits 5000 files / 300 MB). No `.cbxindex`, no `.ts`
sources (the sources ship inside `data.json`). Owner command, later: `preview publish-dev --src tools/mobile-reader/dist --label refwing-mobile-reader --review`.
