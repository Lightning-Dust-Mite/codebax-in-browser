// Prebuilt, deterministic fixtures for the FIXTURE PREVIEW page (CIB-21 P6). Pure data: no DOM, no imports, no clock, no randomness.
// Types are LOCAL structural copies on purpose (tools may not import extension code by relative path); apps/extension/tests/
// fixturePreview.test.ts type-checks them against the real view types and asserts the state each fixture produces.

export const BANNER = "FIXTURE PREVIEW — mock data, not a working extension, not real-browser verification";

export type FixtureRow = { path: string; line: number; start: number; end: number };
export type FixtureUsages =
  | {
      status: "usages";
      key: string;
      state: "usages" | "partial" | "none" | "unknown";
      total: number;
      page: number;
      rows: FixtureRow[];
    }
  | { status: "loading" | "unavailable" | "stale" | "needs-reload" | "unindexed" | "unsupported-language" };

export const PAGE_SIZE = 20;
export const DECLARATION = { path: "src/shop/cart.py", line: 12 };

// 45 usages in three files, listed in page order (service file first, then helpers, then tests).
const LISTING: FixtureRow[] = [
  ...Array.from({ length: 20 }, (_, i) => ({ path: "src/shop/checkout.py", line: 10 + i * 3, start: 8, end: 17 })),
  ...Array.from({ length: 15 }, (_, i) => ({ path: "src/shop/pricing.py", line: 4 + i * 5, start: 4, end: 13 })),
  ...Array.from({ length: 10 }, (_, i) => ({ path: "tests/test_cart.py", line: 7 + i * 2, start: 12, end: 21 })),
];
export const LISTING_KEY = "fixture-sha:src/shop/cart.py:12:4:usages";

/** One page of the 45-row listing (PAGE_SIZE rows per page). */
export function usagesPage(page: number): FixtureUsages {
  return {
    status: "usages",
    key: LISTING_KEY,
    state: "usages",
    total: LISTING.length,
    page,
    rows: LISTING.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE),
  };
}

export type UsagesFixture = {
  id: string;
  label: string;
  /** The panel's `data-state` this fixture must produce (asserted by the test). */
  expect: string;
  result: FixtureUsages;
  note: string;
};

export const USAGES_FIXTURES: UsagesFixture[] = [
  {
    id: "listing",
    label: "Usages (45, paged)",
    expect: "usages",
    result: usagesPage(0),
    note: "Complete listing; Show more loads the next fixture page.",
  },
  {
    id: "partial",
    label: "Partial",
    expect: "partial",
    result: {
      status: "usages",
      key: "fixture-sha:src/shop/cart.py:12:4:partial",
      state: "partial",
      total: 5,
      page: 0,
      rows: LISTING.slice(0, 5),
    },
    note: "Results may be incomplete; never reads as complete.",
  },
  {
    id: "none",
    label: "None found",
    expect: "none",
    result: {
      status: "usages",
      key: "fixture-sha:src/shop/cart.py:12:4:none",
      state: "none",
      total: 0,
      page: 0,
      rows: [],
    },
    note: "The only state allowed to say nothing was found.",
  },
  {
    id: "unknown",
    label: "Unknown",
    expect: "unknown",
    result: {
      status: "usages",
      key: "fixture-sha:src/shop/cart.py:12:4:unknown",
      state: "unknown",
      total: 0,
      page: 0,
      rows: [],
    },
    note: "Never claims emptiness.",
  },
  { id: "loading", label: "Loading", expect: "loading", result: { status: "loading" }, note: "Busy state." },
  {
    id: "unavailable",
    label: "Unavailable",
    expect: "unavailable",
    result: { status: "unavailable" },
    note: "Navigation unavailable.",
  },
  {
    id: "stale",
    label: "Stale",
    expect: "stale",
    result: { status: "stale" },
    note: "Results are for another version.",
  },
  {
    id: "needs-reload",
    label: "Needs reload",
    expect: "needs-reload",
    result: { status: "needs-reload" },
    note: "Page is out of date.",
  },
  {
    id: "unindexed",
    label: "Not indexed",
    expect: "unindexed",
    result: { status: "unindexed" },
    note: "This version is not indexed yet.",
  },
  {
    id: "unsupported-language",
    label: "Unsupported language",
    expect: "unsupported-language",
    result: { status: "unsupported-language" },
    note: "Language not supported.",
  },
  {
    id: "earlier-not-loaded",
    label: "Earlier not loaded",
    expect: "earlier-not-loaded",
    result: usagesPage(1),
    note: "Page 1 arrives with no page 0 before it: shown honestly as such.",
  },
];

export type IndexFixtureState = {
  status: string;
  phase?: string;
  done?: number;
  total?: number;
  percent?: number;
  partial?: boolean;
  cancelUnconfirmed?: boolean;
  fixture: boolean;
};

export type IndexFixture = {
  id: string;
  label: string;
  /** Text the progress view must show for this state (asserted by the test). */
  text: string;
  state: IndexFixtureState;
};

const pct = (done: number, total: number) => Math.floor((done * 100) / total);

export const INDEX_FIXTURES: IndexFixture[] = [
  {
    id: "idle",
    label: "Not indexed",
    text: "This version is not indexed yet.",
    state: { status: "idle", fixture: true },
  },
  { id: "starting", label: "Starting", text: "Starting indexing", state: { status: "starting", fixture: true } },
  {
    id: "downloading",
    label: "Downloading",
    text: "Downloading 3.4 MB of 12.8 MB (26%)",
    state: {
      status: "running",
      phase: "downloading",
      done: 3_400_000,
      total: 12_800_000,
      percent: pct(3_400_000, 12_800_000),
      fixture: true,
    },
  },
  {
    id: "extracting",
    label: "Extracting",
    text: "Extracting 340 entries (26%)",
    state: { status: "running", phase: "extracting", done: 340, total: 1280, percent: pct(340, 1280), fixture: true },
  },
  {
    id: "indexing",
    label: "Indexing (counts)",
    text: "Indexing 412 of 1280 files (32%)",
    state: { status: "running", phase: "indexing", done: 412, total: 1280, percent: pct(412, 1280), fixture: true },
  },
  {
    id: "python",
    label: "Indexing Python",
    text: "Indexing Python files",
    state: { status: "running", phase: "python", fixture: true },
  },
  {
    id: "completed",
    label: "Complete",
    text: "Indexing complete",
    state: { status: "completed", done: 1280, total: 1280, percent: 100, fixture: true },
  },
  {
    id: "partial",
    label: "Partial",
    text: "Partial index: definitions are shown only where verified.",
    state: { status: "completed", partial: true, done: 1264, total: 1280, percent: pct(1264, 1280), fixture: true },
  },
  { id: "failed", label: "Failed", text: "Indexing failed.", state: { status: "failed", fixture: true } },
  {
    id: "cancelled",
    label: "Cancelled",
    text: "Indexing was cancelled.",
    state: { status: "cancelled", fixture: true },
  },
  {
    id: "cancelling",
    label: "Cancelling",
    text: "Cancelling indexing",
    state: { status: "cancelling", fixture: true },
  },
  {
    id: "cancel-unconfirmed",
    label: "Cancel slow to confirm",
    text: "Still cancelling. This is taking longer than expected.",
    state: { status: "cancelling", cancelUnconfirmed: true, fixture: true },
  },
  {
    id: "unavailable",
    label: "Unavailable",
    text: "Indexing isn't available right now.",
    state: { status: "unavailable", fixture: true },
  },
  {
    id: "interrupted",
    label: "Interrupted",
    text: "Indexing was interrupted. It can be started again.",
    state: { status: "interrupted", fixture: true },
  },
  {
    id: "busy",
    label: "Busy",
    text: "Another indexing job is already running.",
    state: { status: "busy", fixture: true },
  },
];

/** Scripted run for the clickable Start / Advance / Cancel demo (no timers: each step is one click on Advance). */
export const RUN_SCRIPT: IndexFixtureState[] = [
  { status: "starting", fixture: true },
  ...[0, 3_400_000, 9_100_000, 12_800_000].map((done) => ({
    status: "running",
    phase: "downloading",
    done,
    total: 12_800_000,
    percent: pct(done, 12_800_000),
    fixture: true,
  })),
  ...[0, 640, 1280].map((done) => ({
    status: "running",
    phase: "extracting",
    done,
    total: 1280,
    percent: pct(done, 1280),
    fixture: true,
  })),
  ...[0, 412, 900, 1280].map((done) => ({
    status: "running",
    phase: "indexing",
    done,
    total: 1280,
    percent: pct(done, 1280),
    fixture: true,
  })),
  { status: "completed", done: 1280, total: 1280, percent: 100, fixture: true },
];
