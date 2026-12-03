// Offscreen document skeleton (ADR-0002 decision 4, CIB-32 phase 1). It hosts nothing yet: no analyzer import, no network API,
// no message handling. Analyzer worker wiring and snapshot acquisition are separate tickets. This file is in the analyzer zone
// (src/gates/boundaries.ts) and the built bundle is linted by lintOffscreen (no network APIs, no remote importScripts).
export {};
