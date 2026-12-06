# Preview screenshot slots (CIB-84 user documentation)

Status: SLOTS ONLY. No image in this list exists yet. The user documentation names each screenshot as text ("Screenshot
pending") and does not embed an image, because a missing image file fails the Docusaurus build. When a real capture from the
hosted real-Chrome run exists, add the file under `apps/website/static/img/preview/` and replace the matching "Screenshot
pending" line in the page with a Markdown image that uses the alt text below, and a caption. Do not substitute a drawing: a
conceptual or simulated picture must carry a visible label ("Illustration", "Fixture demonstration", "Simulated", "Not
verified").

Every capture is of the fixture page in hosted Chrome for Testing 158 on Linux, so the caption must say "Fixture
demonstration" and must not claim live github.com.

| File under `static/img/preview/` | Page that uses it | Alt text | Caption |
|---|---|---|---|
| `extensions-page-loaded.png` | Quick Start step 3 | The Chrome extensions page with Codebax in Browser loaded and no error. | Fixture demonstration. The unpacked extension loaded in a throwaway profile. |
| `not-indexed-note.png` | Quick Start step 5; Go to Definition | A note at the bottom left of a GitHub file page reading "This version is not indexed yet." with the buttons Index this version and Dismiss. | Fixture demonstration. The note shown when a version has no index. |
| `indexing-progress.png` | Quick Start step 5; Index this version | The indexing view with a progress line and Start indexing and Cancel buttons. | Fixture demonstration. Not verified on a real download. |
| `definition-same-file.png` | Go to Definition | A code page scrolled to a definition, with a Back to line note at the bottom left. | Fixture demonstration. A same-file jump. |
| `usages-panel.png` | Quick Start step 7; Find Usages | A panel listing usages grouped by file, with line numbers and a Show more button. | Fixture demonstration. Not verified on the current build. |
| `stale-chip.png` | Back and out-of-date notes | A yellow chip at the bottom right reading "This page may be out of date" with a Refresh button. | Fixture demonstration. |
| `navigate-toggle.png` | Touch Navigate toggle | A round Navigate button at the bottom right of a code page. | Not verified on any device. |
| `options-page.png` | Index storage | The Codebax index storage page listing stored snapshots with Refresh and Clear all buttons. | Not verified in a real browser. |

## Capture source (added after the slots above)

Real captures from the hosted real-Chrome run exist as the `preview-screenshots` artifact of PR #256. They are not embedded
yet: embed a file only after it exists under `apps/website/static/img/preview/` on the branch. The Find Usages capture shows
the panel opening with "Usages could not be determined for this symbol." in the current build, so its caption must say so.
