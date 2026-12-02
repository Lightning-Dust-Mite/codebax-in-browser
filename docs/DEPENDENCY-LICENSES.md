# Dependency licence notes

- `lightningcss` (MPL-2.0) is a transitive build-time dev dependency of the WXT toolchain. It is not bundled into
  the shipped extension; the built content script is checked by `apps/extension/scripts/check-manifest.mjs` and
  `check-size.mjs`. MPL-2.0 is file-level copyleft and does not affect the Apache-2.0 licence of this repository.
- A full licence scan of shipped (runtime) dependencies is tracked under CIB-32.
