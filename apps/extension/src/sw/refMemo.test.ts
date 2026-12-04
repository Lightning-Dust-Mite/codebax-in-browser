import { describe, expect, it } from "vitest";
import type { RefFacts } from "../refResolver";
import type { BlobRoute } from "../route";
import { createRefMemo, REF_MEMO_WINDOW_MS } from "./refMemo";

const route = (refAndPath: string, owner = "o", repo = "r"): BlobRoute => ({ owner, repo, refAndPath });
const FACTS: RefFacts = { repoId: 7, tagNames: ["v1"] };
const OTHER: RefFacts = { repoId: 8, tagNames: [] };

function clock(start = 1_000_000): { now: () => number; advance: (ms: number) => void } {
  let t = start;
  return {
    now: () => t,
    advance: (ms) => {
      t += ms;
    },
  };
}

describe("createRefMemo", () => {
  it("has nothing to offer before a save, and the window is 60 s", () => {
    const m = createRefMemo({ now: clock().now });
    expect(m.begin(route("main/a.ts")).known).toBeUndefined();
    expect(REF_MEMO_WINDOW_MS).toBe(60_000);
  });

  it("offers saved facts for the window and not one millisecond longer", () => {
    const c = clock();
    const m = createRefMemo({ now: c.now });
    m.begin(route("main/a.ts")).save(FACTS);
    c.advance(59_999);
    expect(m.begin(route("main/a.ts")).known).toEqual(FACTS);
    c.advance(1);
    expect(m.begin(route("main/a.ts")).known).toBeUndefined();
  });

  it("serves every file of a branch from one entry, keyed by owner/repo lowercased and the exact first segment", () => {
    const m = createRefMemo({ now: clock().now });
    m.begin(route("main/a.ts", "Octo", "Repo")).save(FACTS);
    expect(m.begin(route("main/deep/b.ts", "octo", "repo")).known).toEqual(FACTS);
    expect(m.begin(route("Main/a.ts", "octo", "repo")).known).toBeUndefined(); // a branch name is case-sensitive
    expect(m.begin(route("dev/a.ts", "octo", "repo")).known).toBeUndefined();
    expect(m.begin(route("main/a.ts", "octo", "other")).known).toBeUndefined();
    expect(m.begin(route("main/a.ts", "other", "repo")).known).toBeUndefined();
  });

  it("stamps the entry with the time the read STARTED: a slow read does not make its facts younger", () => {
    const c = clock();
    const m = createRefMemo({ now: c.now });
    const read = m.begin(route("main/a.ts")); // starts at t0
    c.advance(50_000); // the network is slow
    read.save(FACTS); // finishes at t0 + 50 s
    c.advance(9_999); // t0 + 59.999 s
    expect(m.begin(route("main/a.ts")).known).toEqual(FACTS);
    c.advance(1); // t0 + 60 s: expired, although only 10 s after the save
    expect(m.begin(route("main/a.ts")).known).toBeUndefined();
  });

  it("does not let an older read that finishes late replace the facts of a newer one", () => {
    const c = clock();
    const m = createRefMemo({ now: c.now });
    const older = m.begin(route("main/a.ts"));
    c.advance(10_000);
    const newer = m.begin(route("main/a.ts"));
    newer.save(OTHER);
    older.save(FACTS);
    expect(m.begin(route("main/a.ts")).known).toEqual(OTHER);
  });

  it("treats a clock stepped backwards as expiry", () => {
    const c = clock();
    const m = createRefMemo({ now: c.now });
    m.begin(route("main/a.ts")).save(FACTS);
    c.advance(-1);
    expect(m.begin(route("main/a.ts")).known).toBeUndefined();
  });

  it("keeps at most maxEntries entries and evicts the oldest first", () => {
    const m = createRefMemo({ now: clock().now, maxEntries: 2 });
    for (const ref of ["a", "b", "c"]) m.begin(route(`${ref}/x.ts`)).save(FACTS);
    expect(m.begin(route("a/x.ts")).known).toBeUndefined();
    expect(m.begin(route("b/x.ts")).known).toEqual(FACTS);
    expect(m.begin(route("c/x.ts")).known).toEqual(FACTS);
  });

  it("drops entries older than the window when a later save happens", () => {
    const c = clock();
    const m = createRefMemo({ now: c.now, maxEntries: 8 });
    m.begin(route("a/x.ts")).save(FACTS);
    c.advance(60_000);
    m.begin(route("b/x.ts")).save(OTHER);
    c.advance(-60_000); // looking at the past again: the old entry must be gone, not merely expired by age
    expect(m.begin(route("a/x.ts")).known).toBeUndefined();
  });
});
