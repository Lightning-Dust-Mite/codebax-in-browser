# CIB documentation conventions (visual technical documentation policy)

Recorded from the founder addendum of 2026-12-03 to packet B (`FOUNDER-DECISIONS-2026-12-03b.md`). No documentation convention existed in `docs/discovery` before this file; existing documents are not migrated (see "Links and ids").

## Levels

| Level | Form | Use |
|---|---|---|
| 1 | Plain Markdown | Default. |
| 2 | Markdown plus Mermaid, SVG or charts | Where a picture explains a mechanism better than prose. |
| 3 | Markdown plus a local HTML/CSS/strict-TypeScript prototype | Interaction or layout that a static picture cannot show. The prototype is isolated from production bundles, has a documented local preview, has a static screenshot or SVG fallback, and is never presented as a verified implementation. |

## Rules

- Markdown is canonical; visuals supplement it. Every visual has a text description, and assets use relative paths.
- GitHub does not execute HTML or JavaScript. A Level 3 prototype is therefore viewed locally; the document must still read correctly without it.
- No remote scripts, no telemetry, no secrets, no unapproved publishing, no needless dependencies (a new dependency follows the delegation and licence rules of B10).
- Charts state units, provenance (tool, command, revision, date) and conditions (device, environment label). No invented measurements; an unmeasured value is NOT_VERIFIED or NOT_RUN.

## Links and ids

ADR ids are stable. Do not break existing links and do not mass-migrate existing documents; apply these conventions to new and substantially revised documents.

## Evidence-integrity labels

A document or section carries one of: Proposed, Accepted, Implemented, Verified, Experimental, Simulated, Deferred, Unsupported, NOT_VERIFIED. These sit alongside, and never replace, the result vocabulary (PASS, FAIL, BLOCKED, NOT_RUN, DEFERRED, WAIVED, NOT_VERIFIED). "Simulated" and "Experimental" never support a Verified claim.

## Visual QA

Where resource-safe: render the document, check links, capture screenshots at desktop, tablet and mobile widths in light and dark themes, check keyboard accessibility, check for clipping, and check that text and visual agree. Where a check cannot be run, record the limit in the document instead of omitting it.

## Priority documents

Runtime topology, browser adapters, local and cloud index providers, analyzer lifecycle, lazy delivery, semantic index, mobile UX, navigation, resource management, benchmarking, security and privacy boundaries.

## Reusable skill

The reusable skill name is `visual-technical-documentation`. It is integrated into the canonical shared skills repository maintained by New Config Common; this repository only records the requirements, examples and lessons in `handoff/visual-technical-documentation.md`. No global skill or global configuration is created or changed from here.
