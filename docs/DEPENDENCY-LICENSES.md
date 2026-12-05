# Dependency licence notes

- `lightningcss` (MPL-2.0) is a transitive build-time dev dependency of the WXT toolchain. It is not bundled into
  the shipped extension; the built content script is checked by `apps/extension/scripts/check-manifest.mjs` and
  `check-size.mjs`. MPL-2.0 is file-level copyleft and does not affect the Apache-2.0 licence of this repository.
- A full licence scan of shipped (runtime) dependencies is tracked under CIB-32.
- Python engine bundle (`codebaxEngine.js`, `typeshed-stdlib.js`): the pinned-tree inventory is in
  `docs/engineering/PY-ENGINE-LICENCE-INVENTORY.md` (CIB-77). The 51-package closure of the pinned Pyright tree is an upper bound
  (all permissive: 0BSD, BSD-2-Clause, BSD-3-Clause, ISC, MIT). The packages the overlay entry can actually reach are 11 (MIT and
  BSD-3-Clause, inventory section 3.3) plus the rspack runtime (MIT), derived statically; a hosted bundle module report is NOT_VERIFIED. typeshed stdlib is
  Apache-2.0 with MIT portions, Pyright is MIT. This is not legal clearance.
- Attribution: every build carries `THIRD-PARTY-NOTICES.txt` at the root of the extension package (`.output/chrome-mv3/`) with the
  licence text of Pyright, typeshed (stdlib stubs), the TypeScript compiler, the rspack runtime and each bundled npm package. It is rendered by
  `apps/extension/scripts/thirdPartyNotices.ts` from the texts in `apps/extension/third-party/`, pinned by hash in
  `apps/extension/py-engine.lock.json` (`notices`) and required by `apps/extension/scripts/check-built.ts`. When Pyright, typeshed,
  TypeScript or a bundled package changes, refresh the texts, the component table and the lock in the same change. A link from the
  options page or the store listing is not done yet.
- Not covered by that file: the other shipped runtime dependencies of the extension, which are tracked under CIB-32.
