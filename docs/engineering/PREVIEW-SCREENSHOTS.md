# Preview screenshots used by the user documentation (CIB-84)

Source: hosted real-Chrome run 47649735383 (artifact `chrome-e2e-3205d907bfd8c29c03e9de92f8510d64cc1b9e45`), PR #256. Every image is of the fixture page, a fake GitHub page, not live github.com. The manifest with sizes and sha256 is `apps/website/static/img/preview/manifest.json`. The pixels were not edited.

Embedded (copied to `apps/website/static/img/preview/`): `blob-idle-desktop`, `definition-after-desktop`, `not-indexed-offer-desktop`, `usages-panel-desktop`, `back-chip-desktop`, `stale-chip-desktop`, `navigate-toggle-mobile`, `usages-sheet-mobile`.

Not used on purpose:

- `definition-hover-*`: the desktop, tablet and mobile files are byte-identical to the `stale-chip-*` files (same sha256), so they do not show a definition hover.
- Tablet and the other mobile variants: not needed.

No image exists for: the extensions page with the extension loaded, the indexing progress view, the options (index storage) page.

Every caption must say "Fixture demonstration: automated test of a fake GitHub page, not the live site (run 47649735383)".

The live-site Quick Start screenshots (`apps/website/static/img/quick-start/`) are a separate set. Their record, with sha256, label, tested commit, edits and NOT_VERIFIED items, is `docs/engineering/evidence/CIB-146/quick-start-screenshots/README.md` (with `manifest.json`).
