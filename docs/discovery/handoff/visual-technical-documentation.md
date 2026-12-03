# Handoff: `visual-technical-documentation` skill requirements (for New Config Common)

Audience: the maintainers of the canonical shared skills repository (New Config Common). This repository does not create the skill and changes no global configuration. Source: founder addendum of 2026-12-03 to packet B; policy text in `../DOC-CONVENTIONS.md`.

## Requirements the skill must carry

1. Three levels: plain Markdown; Markdown plus Mermaid, SVG or charts; Markdown plus an isolated local HTML/CSS/strict-TypeScript prototype with a documented local preview and a static fallback, never presented as a verified implementation.
2. Markdown canonical, visuals supplementary, relative asset paths, a text description for every visual. GitHub does not execute HTML or JavaScript.
3. Stable ADR ids, no broken links, no mass migration of existing documents.
4. Evidence-integrity labels: Proposed, Accepted, Implemented, Verified, Experimental, Simulated, Deferred, Unsupported, NOT_VERIFIED.
5. Charts carry units, provenance and conditions; no invented measurements.
6. No remote scripts, telemetry, secrets, unapproved publishing or needless dependencies.
7. Visual QA where resource-safe: render, links, screenshots at desktop, tablet and mobile widths in light and dark themes, keyboard accessibility, clipping, text and visual agreement; record limits otherwise.
8. Priority subjects: runtime topology, browser adapters, local and cloud index providers, analyzer lifecycle, lazy delivery, semantic index, mobile UX, navigation, resource management, benchmarking, security and privacy boundaries.

## Examples in this repository

- `docs/discovery/adr/0008-browser-adapters-and-index-providers.md` (adapter and provider tables).
- `docs/discovery/mobile/ux-spec.md` (gesture, sheet and state specifications; a candidate for Level 2 diagrams).
- `docs/discovery/mobile/measurement-plan.md` and `docs/discovery/mobile/data/budgets.json` (budgets with environment labels).

## CIB lessons

- Documents that mix proposals and verified facts caused repeated re-review; per-claim labels (see 4) are the fix.
- Measurements without environment label (real device, simulator, desktop proxy) were easy to over-read; require the label on every chart.
- Large single documents (ux-spec, ADR-0008) are hard to navigate; prefer a diagram plus text description per mechanism.
- NOT_VERIFIED must stay visible; never collapse it into PASS in a visual.

No visual-technical-documentation example has been rendered or screenshot-checked yet: NOT_RUN.
