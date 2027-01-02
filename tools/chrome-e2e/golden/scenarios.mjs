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

/**
 * The pinned live Python subject (G2, CIB-45): hukkin/tomli at tag 2.0.1 = commit 36ef51d6 (github repo id 370616797), pure Python, four
 * source files, no third-party dependency. The gesture is on the imported name `match_to_datetime` in src/tomli/_parser.py line 16; the
 * function is defined in src/tomli/_re.py line 52 (`def match_to_datetime(match: re.Match) -> datetime | date:`), another file. Its other
 * use in the same commit is the call on _parser.py line 626. Line 16 and not the call site: a first run showed the product answering
 * "Could not read this line" for a Cmd-click at line 626 of _parser.py and line 104 of _re.py (reported, not worked around), while lines
 * 16 and 12 are read. Written from the file text at that commit.
 */
export const PY_LIVE = Object.freeze({
  repo: "hukkin/tomli",
  sha: "36ef51d6a5a55e0eca077b58695390d041061bd4",
  repoId: 370616797,
  startPath: "src/tomli/_parser.py",
  startLine: 16,
  startToken: "match_to_datetime",
  defPath: "src/tomli/_re.py",
  defLine: 52,
});

export const PARTIAL_SENTENCE = "Partial index: definitions are shown only where verified.";
export const CANCELLED_SENTENCE = "Indexing was cancelled.";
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
    // GJ-TS-HOVER-001 (CIB-103): the literal hover answers for fixture tokens, written by hand from docs/engineering/HOVER-SEMANTICS.md decision H2
    // ("the source text of the declaration from its first modifier or keyword (`export` counts) through the end of its signature, excluding any
    // function body or class member list") applied to the fixture text of tools/chrome-e2e/fixture.mjs, and cross-checked against the independent
    // ground-truth label HOV-MOD-add-decl (tests/fixtures/ground-truth/labels.json) which carries the same header for the same declaration. Never
    // taken from the analyzer or the product. H4: whitespace runs are collapsed to one space on both sides before comparing.
    hover: Object.freeze({
      cases: Object.freeze([
        Object.freeze({
          id: "add-declaration",
          file: "src/util.ts",
          line: 1,
          token: "add",
          expected: "export function add(a: number, b: number): number",
          decision: "H1, H2",
        }),
        Object.freeze({
          id: "add-use",
          file: "src/main.ts",
          line: 4,
          token: "add",
          expected: "export function add(a: number, b: number): number",
          decision: "H1, H2",
        }),
        Object.freeze({
          id: "class-declaration",
          file: "src/util.ts",
          line: 4,
          token: "Counter",
          expected: "export class Counter",
          decision: "H2",
        }),
      ]),
    }),
  }),
  g2: Object.freeze({
    label: "Partial index: definition at source/errors/KyError.ts, line 8.",
    openUrl:
      "https://github.com/sindresorhus/ky/blob/3541888878c4d303a8bc2ad61815f4e048f55a5d/source/errors/KyError.ts#L8",
    minProgressStates: 1,
    requireCounts: true, // live: the "Indexing N of M files" text must be seen
  }),
});

/**
 * The Python journey subject (G1, CIB-103). EXPERIMENTAL Python (developer-preview build only; accuracy NOT_VERIFIED; no support claim).
 * The fixture repository (fixture-owner/fixture-repo) at two commits that hold the Python fixture snapshot of tools/chrome-e2e/pyFixture.mjs
 * and have no stored snapshot: py1 at 8888...8888, py2 at 9999...9999. The page is app.py; the gesture is on `helper` in `y = helper()`
 * (line 7), whose declaration `def helper() -> Widget:` is pkg/core.py line 9, another file. Contract: ADR-0004 "cross-file targets
 * navigate to the SAME snapshot SHA URL with #L<line>". Written by hand from the fixture text and ADR-0004, before any Python journey run.
 */
export const PY_EXPECT = Object.freeze({
  g1: Object.freeze({
    openUrl: Object.freeze({
      py1: "https://github.com/fixture-owner/fixture-repo/blob/8888888888888888888888888888888888888888/pkg/core.py#L9",
      py2: "https://github.com/fixture-owner/fixture-repo/blob/9999999999999999999999999999999999999999/pkg/core.py#L9",
    }),
    minProgressStates: 2,
  }),
  // GJ-PY-JOURNEY-001 (CIB-45): the live journey on PY_LIVE. The options-page repository heading is the GitHub repository id.
  g2: Object.freeze({
    startUrl: `https://github.com/${PY_LIVE.repo}/blob/${PY_LIVE.sha}/${PY_LIVE.startPath}`,
    openUrl: `https://github.com/${PY_LIVE.repo}/blob/${PY_LIVE.sha}/${PY_LIVE.defPath}#L${PY_LIVE.defLine}`,
    repoId: PY_LIVE.repoId,
    shaShort: PY_LIVE.sha.slice(0, 7),
    // the two uses of match_to_datetime in the file text at the pinned commit: the import and the call
    usageRows: Object.freeze(["src/tomli/_parser.py line 16", "src/tomli/_parser.py line 626"]),
    // pressing the row of the SECOND use is a same-file jump (the start page is _parser.py): a scroll, no navigation, and the product
    // leaves a Back chip for the position it left (line 16, the gesture's line). A jump to ANOTHER file (the Open above) has no chip by design
    // (backChip.ts): the page's own Back undoes it.
    rowPress: Object.freeze({ row: "src/tomli/_parser.py line 626", line: 626, chipText: "Back to line 16" }),
    backChip: Object.freeze({ line: 16 }),
  }),
});

// layers: for each layer the flow keys the scenario is judged on, or { gap } (a declared, non-mandatory NOT_RUN with the reason).
// G1 flows: f1 = idle Dismiss by button, finished view left as is; f2 = idle Escape, finished Dismiss by button (ghPhase index-flow-1/2).
// G2 flows: direct, dismiss, escape (what the founder ran on live github.com for CIB-99).
// hover (CIB-103, GJ-TS-HOVER-001): `needs: "hover-observation"`: judged only in a run whose harness recorded hover observations
// (report.github.informational.hoverObservations); the shipped product has no in-page hover UI yet, so today the scenario is a non-mandatory NOT_RUN.
// f3 (CIB-103) is the third index flow: Escape on the finished view, progress sampling, key-state screenshots. "open" is the Tier A Open press.
const G1_ALL = ["f1", "f2", "f3"];
const G2_ALL = ["direct", "dismiss", "escape"];
// Python G1 flows (CIB-103, ghPhase + pyJourney.mjs, PY_VERIFY run only): py1 = Dismiss by button on the idle and on the finished view, py2 =
// Escape on both; each then makes the next definition gesture on the same document. `needs: "python-build"`: the flows exist only in a run of
// a Python-routing developer build (cli.mjs --lang python); in any other run the scenario is reported NOT_RUN and is not mandatory.
const PY_G1 = (flows) => ({ flows, needs: "python-build" });
const PY_BOTH = ["py1", "py2"];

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
    layers: { g1: { flows: ["f1"] }, g2: { flows: ["idle-dismiss"] } },
  },
  {
    id: "GJ-TS-IDLE-002",
    language: "typescript",
    title: "Escape on the idle indexing view removes it",
    expect: "no message card is left after Escape on the idle view",
    layers: { g1: { flows: ["f2"] }, g2: { flows: ["idle-escape"] } },
  },
  {
    id: "GJ-TS-CANCEL-001",
    language: "typescript",
    title: "Cancel on a running job says it was cancelled and offers Try again",
    expect: `after Cancel on the running job a card says "${CANCELLED_SENTENCE}" whose visible buttons include Try again and not Cancel`,
    layers: { g2: { flows: ["cancel-retry"] } },
  },
  {
    id: "GJ-TS-RETRY-001",
    language: "typescript",
    title: "Try again after Cancel runs a second job to the plain Partial card",
    expect: `after Try again a second running job (Cancel visible) ends in exactly one card saying "${PARTIAL_SENTENCE}" with visible buttons exactly [Dismiss]`,
    layers: { g2: { flows: ["cancel-retry"] } },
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
    id: "GJ-TS-STALE-001",
    language: "typescript",
    title: "Stale page: a wrong-commit hint is refused",
    expect:
      "when the page's embedded commit disagrees with the URL, a definition gesture shows the stale chip (This page may be out of date), sends zero worker API requests and navigates nowhere",
    layers: {
      g1: { flows: ["stale"] },
      g2: { gap: "the live page cannot be made stale without altering github.com data" },
    },
  },
  {
    id: "GJ-TS-PARTIAL-001",
    language: "typescript",
    title: "Stored partial index: member access says partial, never a label",
    expect:
      "on the stored partial fixture commit a member access shows the partial-index text (no label, no not-indexed offer), the worker reply is partial with no external data, and nothing navigates",
    layers: { g1: { flows: ["partial"] }, g2: { gap: "no pinned live stored-partial subject" } },
  },
  {
    id: "GJ-TS-HOVER-001",
    language: "typescript",
    title: "Definition hover journey",
    expect:
      "for each fixture token of EXPECT.g1.hover.cases the hover text equals the literal header of docs/engineering/HOVER-SEMANTICS.md H2 (whitespace collapsed, H4); a null, missing, wrong-token or differing text is a FAIL",
    layers: { g1: { flows: ["hover"], needs: "hover-observation" } },
  },
  {
    id: "GJ-PY-INDEX-001",
    language: "python",
    title: "Python: clean unindexed state offers indexing",
    expect: `a card saying "${OFFER_SENTENCE}" whose visible buttons are exactly [Dismiss, Index this version] (the offer is the same for every language)`,
    layers: { g1: PY_G1(PY_BOTH) },
  },
  {
    id: "GJ-PY-INDEX-002",
    language: "python",
    title: "Python: a real indexing job runs through the real pipeline to the end",
    expect:
      "the idle indexing view offers Start indexing and Dismiss (no Cancel); after Start the worker downloads this commit's Python tarball and the job ends in a card whose visible buttons are exactly [Dismiss] (judged by buttons: no Python card text is specified)",
    layers: { g1: PY_G1(PY_BOTH) },
  },
  {
    id: "GJ-PY-INDEX-003",
    language: "python",
    title: "Python: progress is shown while indexing",
    expect:
      "a running job card with a visible Cancel was recorded and released the held tarball (not the 30 s failsafe); then the finished card; at least 2 distinct card texts, the first not the finished one and the last the finished one; any N of M text has N <= M, never decreasing",
    layers: { g1: PY_G1(PY_BOTH) },
  },
  {
    id: "GJ-PY-INDEX-004",
    language: "python",
    title: "Python: the finished view offers Dismiss only",
    expect:
      "exactly one card, visible buttons exactly [Dismiss] (no Cancel, no Start indexing, no Try again), no claim of skipped files; its text is not specified for Python (GJ-PY-TEXT-001)",
    layers: { g1: PY_G1(PY_BOTH) },
  },
  {
    id: "GJ-PY-IDLE-001",
    language: "python",
    title: "Python: Dismiss on the idle indexing view removes it",
    expect: "no message card is left after pressing Dismiss on the idle view",
    layers: { g1: PY_G1(["py1"]) },
  },
  {
    id: "GJ-PY-IDLE-002",
    language: "python",
    title: "Python: Escape on the idle indexing view removes it",
    expect: "no message card is left after Escape on the idle view",
    layers: { g1: PY_G1(["py2"]) },
  },
  {
    id: "GJ-PY-NEXT-001",
    language: "python",
    title: "Python: after Dismiss or Escape on the finished view, the next lookup is answered without a reload",
    expect:
      "no card after Dismiss (py1) or Escape (py2) on the finished view; the next gesture is made on the same document (marker intact); after it no Document request for the start page, no not-indexed card and no finished view",
    layers: { g1: PY_G1(PY_BOTH) },
  },
  {
    id: "GJ-PY-RESULT-001",
    language: "python",
    title: "Python: a definition in another file is a direct navigation (no label card)",
    expect:
      "ADR-0004: a cross-file target of a complete index navigates; Python has no Tier A partial label. No message card between the gesture and the navigation, and exactly one Document request after the gesture, for a blob URL of the start page's commit",
    layers: { g1: PY_G1(PY_BOTH) },
  },
  {
    id: "GJ-PY-OPEN-001",
    language: "python",
    title: "Python: the definition lands on the exact same-commit URL",
    expect: `the tab URL equals PY_EXPECT.g1.openUrl[flow] exactly; py1 ${PY_EXPECT.g1.openUrl.py1}; py2 ${PY_EXPECT.g1.openUrl.py2}`,
    layers: { g1: PY_G1(PY_BOTH) },
  },
  {
    id: "GJ-PY-TEXT-001",
    language: "python",
    title: "Python: running and finished card texts",
    expect: "not specified: no product text exists for a Python job's running or finished card",
    layers: {
      g1: {
        gap: "NOT_VERIFIED: no product text is specified for a Python running or finished card; the observed texts are recorded as findings, never blessed as expectations",
      },
    },
  },
  {
    id: "GJ-PY-USAGES-001",
    language: "python",
    title: "Python: Alt-click usages panel",
    expect: "not defined yet",
    layers: {
      g1: {
        gap: "the harness has no Python Alt-click step, and the Python usages row contract is not written (ADR-0004 lets find-usages list an __all__ string entry; the engine has no occurrence for it, python-all-string-entry-gap)",
      },
    },
  },
  {
    id: "GJ-PY-JOURNEY-001",
    language: "python",
    title: "Python journey on live github.com (hukkin/tomli@36ef51d)",
    expect:
      "offer and a finished index job; Open lands on _re.py#L52 of the same commit; a scripted history back (the page's own Back, the only undo of a cross-file jump) returns to the start page; the usages panel lists the two uses (_parser.py lines 16 and 626); pressing the row for line 626 scrolls the same page to line 626 without navigating and leaves the product's \"Back to line 16\" chip; pressing that chip returns line 16 to the screen on the same URL and removes the chip; the options page lists Repository 370616797 at 36ef51d as python; Clear removes it",
    layers: {
      g2: { flows: ["journey"], needs: "python-build" },
    },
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

/**
 * The scenario's plan for a layer: { flows } (judged, mandatory), { gap } (declared NOT_RUN, non-mandatory) or null (not part of the layer).
 * A plan with `needs: "python-build"` is judged only in a run of a Python-routing build (report.mjs evaluate, `pythonBuild`).
 */
export const planFor = (scenario, layer) => scenario.layers[layer] ?? null;
