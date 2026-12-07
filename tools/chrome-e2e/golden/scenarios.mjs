// Golden user journey registry (CIB-102, docs/engineering/GOLDEN-JOURNEYS.md). Stable scenario IDs and LITERAL expected outcomes, written
// out here by hand: nothing is imported from the extension, and no expected value is derived from the code under test. Changing a literal
// below changes a product guarantee: see "Change control" in the document before touching it.
//
// The journey is the real CIB-99 flow: an unindexed commit, a real index job, the plain Partial sentence with Dismiss only, the very next
// lookup on the same document (no reload), Dismiss or Escape on the finished view, the experimental Tier A definition label with Open and
// Dismiss, and Open landing on the exact same-commit URL. Tier A partial behaviour is EXPERIMENTAL: nothing here is an accuracy claim.

/** The pinned live subject (G2): sindresorhus/ky at commit 3541888, started from HTTPError.ts, token KyError on line 4. */
export const KY = Object.freeze({
  repo: "sindresorhus/ky",
  sha: "3541888878c4d303a8bc2ad61815f4e048f55a5d",
  startPath: "source/errors/HTTPError.ts",
  startLine: 4,
  startToken: "KyError",
});

export const PARTIAL_SENTENCE = "Partial index: definitions are shown only where verified.";
export const OFFER_SENTENCE = "This version is not indexed yet.";

/** Literal expectations per layer. G1 is the deterministic fixture repository; G2 is live ky@3541888. */
export const EXPECT = Object.freeze({
  g1: Object.freeze({
    label: "Partial index: definition at src/util.ts, line 1.",
    // the fixture repository (fixture-owner/fixture-repo) at the partial-index commit, the definition of `add` in src/util.ts line 1
    openUrl:
      "https://github.com/fixture-owner/fixture-repo/blob/fedcba0987654321fedcba0987654321fedcba09/src/util.ts#L1",
    minProgressStates: 2,
    requireCancelOnRunning: true, // the running card is the one that offers Cancel (not only a text match)
  }),
  g2: Object.freeze({
    label: "Partial index: definition at source/errors/KyError.ts, line 8.",
    openUrl:
      "https://github.com/sindresorhus/ky/blob/3541888878c4d303a8bc2ad61815f4e048f55a5d/source/errors/KyError.ts#L8",
    minProgressStates: 1,
    requireCounts: true, // live: the "Indexing N of M files" text must be seen
  }),
});

// layers: for each layer the flow keys the scenario is judged on, or { gap } (a declared, non-mandatory NOT_RUN with the reason).
// G1 flows: f1 = idle Dismiss by button, finished view left as is; f2 = idle Escape, finished Dismiss by button (ghPhase index-flow-1/2).
// G2 flows: direct, dismiss, escape (what the founder ran on live github.com for CIB-99).
// f3 (CIB-103) is the third index flow: Escape on the finished view, progress sampling, key-state screenshots. "open" is the Tier A Open press.
const G1_ALL = ["f1", "f2", "f3"];
const G2_ALL = ["direct", "dismiss", "escape"];

export const SCENARIOS = Object.freeze([
  {
    id: "GJ-TS-INDEX-001",
    language: "typescript",
    title: "Clean unindexed state offers indexing",
    expect: `a card saying "${OFFER_SENTENCE}" whose visible buttons are exactly [Dismiss, Index this version]`,
    layers: { g1: { flows: G1_ALL }, g2: { flows: G2_ALL } },
  },
  {
    id: "GJ-TS-INDEX-002",
    language: "typescript",
    title: "Real indexing job runs through the real pipeline to the end",
    expect:
      "the idle indexing view offers Start indexing and Dismiss (no Cancel); after Start a job runs through the worker pipeline and a finished card appears",
    layers: { g1: { flows: G1_ALL }, g2: { flows: G2_ALL } },
  },
  {
    id: "GJ-TS-INDEX-003",
    language: "typescript",
    title: "Progress is shown while indexing",
    expect:
      'g1: a running-job card state followed by a finished state (at least 2 distinct states; the product need not show intermediate counts); g2: at least one "Indexing N of M files" text; any N non-decreasing and N <= M',
    layers: { g1: { flows: ["f3"] }, g2: { flows: G2_ALL } },
  },
  {
    id: "GJ-TS-INDEX-004",
    language: "typescript",
    title: "Completion says Partial plainly and offers Dismiss only",
    expect: `exactly one card whose text includes "${PARTIAL_SENTENCE}", no claim of skipped files, visible buttons exactly [Dismiss]`,
    layers: { g1: { flows: G1_ALL }, g2: { flows: G2_ALL } },
  },
  {
    id: "GJ-TS-IDLE-001",
    language: "typescript",
    title: "Dismiss on the idle indexing view removes it",
    expect: "no message card is left after pressing Dismiss on the idle view",
    layers: { g1: { flows: ["f1"] }, g2: { gap: "the live journey does not dismiss the idle view" } },
  },
  {
    id: "GJ-TS-IDLE-002",
    language: "typescript",
    title: "Escape on the idle indexing view removes it",
    expect: "no message card is left after Escape on the idle view",
    layers: { g1: { flows: ["f2"] }, g2: { gap: "the live journey does not dismiss the idle view" } },
  },
  {
    id: "GJ-TS-NEXT-001",
    language: "typescript",
    title: "Direct: the very next lookup after completion answers without a reload",
    expect:
      "same document (marker intact, no Document request), exactly one card, no finished text, no not-indexed text",
    layers: { g1: { flows: ["f1"] }, g2: { flows: ["direct"] } },
  },
  {
    id: "GJ-TS-NEXT-002",
    language: "typescript",
    title: "Dismiss: the finished view is removed, then the next lookup answers without a reload",
    expect: "no card after Dismiss; then the same as GJ-TS-NEXT-001",
    layers: { g1: { flows: ["f2"] }, g2: { flows: ["dismiss"] } },
  },
  {
    id: "GJ-TS-NEXT-003",
    language: "typescript",
    title: "Escape: the finished view is removed, then the next lookup answers without a reload",
    expect: "no card after Escape on the finished view; then the same as GJ-TS-NEXT-001",
    layers: { g1: { flows: ["f3"] }, g2: { flows: ["escape"] } },
  },
  {
    id: "GJ-TS-RESULT-001",
    language: "typescript",
    title: "Definition result is the experimental partial label with Open and Dismiss",
    expect: `one card with the text of EXPECT[layer].label, visible buttons exactly [Dismiss, Open]; g1 "${EXPECT.g1.label}", g2 "${EXPECT.g2.label}"`,
    layers: { g1: { flows: G1_ALL }, g2: { flows: G2_ALL } },
  },
  {
    id: "GJ-TS-OPEN-001",
    language: "typescript",
    title: "Open lands on the exact same-commit definition URL",
    expect: `the tab URL equals EXPECT[layer].openUrl exactly; g1 ${EXPECT.g1.openUrl}; g2 ${EXPECT.g2.openUrl} (ky 3541888, line 8)`,
    layers: { g1: { flows: ["open"] }, g2: { flows: G2_ALL } },
  },
  {
    id: "GJ-PY-JOURNEY-001",
    language: "python",
    title: "Python index-and-lookup journey",
    expect: "not defined yet",
    layers: { g1: { gap: "the Python engine journey is not ready (placeholder)" }, g2: { gap: "placeholder" } },
  },
  {
    id: "GJ-DEV-JOURNEY-001",
    language: "typescript",
    title: "Journey on a real mobile or tablet device",
    expect: "not defined yet",
    layers: { g3: { gap: "no device lane exists (G3 placeholder)" } },
  },
]);

export const byId = (id) => SCENARIOS.find((s) => s.id === id) ?? null;

/** The scenario's plan for a layer: { flows } (judged, mandatory), { gap } (declared NOT_RUN, non-mandatory) or null (not part of the layer). */
export const planFor = (scenario, layer) => scenario.layers[layer] ?? null;
