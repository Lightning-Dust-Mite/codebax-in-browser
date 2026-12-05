# Dependency licence notes

- `lightningcss` (MPL-2.0) is a transitive build-time dev dependency of the WXT toolchain. It is not bundled into
  the shipped extension; the built content script is checked by `apps/extension/scripts/check-manifest.mjs` and
  `check-size.mjs`. MPL-2.0 is file-level copyleft and does not affect the Apache-2.0 licence of this repository.
- A full licence scan of shipped (runtime) dependencies is tracked under CIB-32.
- Python engine bundle (`codebaxEngine.js`, `typeshed-stdlib.js`): the pinned-tree inventory is in
  `docs/engineering/PY-ENGINE-LICENCE-INVENTORY.md` (CIB-77). Declared licences of the 51-package runtime closure are all
  permissive (0BSD, BSD-2-Clause, BSD-3-Clause, ISC, MIT); typeshed stdlib is Apache-2.0 with MIT portions. Which packages are
  actually bundled is NOT_VERIFIED until a hosted-CI built bundle is inspected, and no licence notices ship with the engine yet
  (open actions A2, A3, A5, A6). This is not legal clearance.
