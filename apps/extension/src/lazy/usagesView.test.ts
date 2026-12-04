import { describe, expect, it } from "vitest";
import { type UsageRow, type UsagesResult, viewOf } from "./usagesView";

const row = (path: string, line: number): UsageRow => ({ path, line, start: 0, end: 3 });
const rows = (n: number, path = "a.py", from = 1) => Array.from({ length: n }, (_, i) => row(path, from + i));
const U = (
  state: "usages" | "partial" | "none" | "unknown",
  total: number,
  page: number,
  rs: UsageRow[],
): UsagesResult => ({
  status: "usages",
  state,
  total,
  page,
  rows: rs,
});
const NONE = "No usages found in this snapshot";

describe("viewOf honesty rule", () => {
  const notNone: [string, UsagesResult][] = [
    ["partial with rows", U("partial", 2, 0, rows(2))],
    ["partial total 0 no rows", U("partial", 0, 0, [])],
    ["unknown", U("unknown", 0, 0, [])],
    ["unknown carrying rows", U("unknown", 3, 0, rows(3))],
    ["usages without rows", U("usages", 0, 0, [])],
    ["unrecognised state", U("weird" as "none", 0, 0, [])],
    ["unindexed", { status: "unindexed" }],
    ["unavailable", { status: "unavailable" }],
    ["stale", { status: "stale" }],
    ["needs-reload", { status: "needs-reload" }],
    ["unsupported-language", { status: "unsupported-language" }],
    ["loading", { status: "loading" }],
    ["usages", U("usages", 2, 0, rows(2))],
  ];
  it.each(notNone)("%s never claims emptiness", (_n, r) => {
    const v = viewOf(r);
    expect(`${v.banner} | ${v.announce}`).not.toMatch(/no usages|nothing found|0 usages|empty/i);
    expect(v.state).not.toBe("none");
  });

  it("state none, and only it, says no usages found", () => {
    const v = viewOf(U("none", 0, 0, []));
    expect([v.state, v.banner, v.announce, v.groups, v.more]).toEqual(["none", NONE, NONE, [], null]);
  });

  it("falls back to unknown (not none, not usages) for an empty listing or an unknown state", () => {
    expect(viewOf(U("usages", 5, 0, [])).state).toBe("unknown");
    expect(viewOf(U("weird" as "none", 0, 0, rows(1))).state).toBe("unknown");
  });

  it("partial says results may be incomplete and never uses an exact 'of N'", () => {
    const v = viewOf(U("partial", 30, 0, rows(20)));
    expect(v.banner).toBe("Partial results. Usages may be incomplete.");
    expect(v.announce).toBe("Partial results, 20 shown, 10 more available");
  });

  it("shows no rows for none, unknown or any non-listing state", () => {
    for (const r of [U("none", 0, 0, rows(2)), U("unknown", 2, 0, rows(2)), { status: "stale" } as const])
      expect(viewOf(r, { carried: rows(1) }).groups).toEqual([]);
  });

  it("busy only while loading", () => {
    expect(viewOf({ status: "loading" }).busy).toBe(true);
    expect(viewOf({ status: "unavailable" }).busy).toBe(false);
    expect(viewOf(U("usages", 1, 0, rows(1))).busy).toBe(false);
  });
});

describe("viewOf grouping, paging, declaration", () => {
  it("lists the current file first, then paths in order of first appearance, rows in given order", () => {
    const rs = [row("b.py", 1), row("a.py", 2), row("b.py", 3), row("c.py", 4)];
    const v = viewOf(U("usages", 4, 0, rs), { currentPath: "c.py" });
    expect(v.groups.map((g) => g.path)).toEqual(["c.py", "b.py", "a.py"]);
    expect(v.groups.map((g) => g.heading)).toEqual(["c.py (1 shown)", "b.py (2 shown)", "a.py (1 shown)"]);
    expect(v.groups[1]?.rows.map((x) => x.text)).toEqual(["b.py line 1", "b.py line 3"]);
    expect(viewOf(U("usages", 4, 0, rs), { currentPath: "zzz" }).groups.map((g) => g.path)).toEqual([
      "b.py",
      "a.py",
      "c.py",
    ]);
  });

  it("offers Show N more only while rows remain", () => {
    expect(viewOf(U("usages", 45, 0, rows(20))).more).toEqual({ page: 1, label: "Show 20 more" });
    expect(viewOf(U("usages", 45, 0, rows(20))).announce).toBe("20 of 45 usages shown, 25 more available");
    expect(viewOf(U("usages", 25, 0, rows(20))).more).toEqual({ page: 1, label: "Show 5 more" });
    expect(viewOf(U("usages", 20, 0, rows(20))).more).toBeNull();
    const last = viewOf(U("usages", 45, 2, rows(5, "a.py", 41)), { carried: rows(40) });
    expect([last.more, last.shown, last.announce]).toEqual([null, 45, "45 usages shown"]);
  });

  it("shows the declaration separately, never inside the groups, and only for answered states", () => {
    const declaration = { path: "d.py", line: 7 };
    const v = viewOf(U("usages", 1, 0, rows(1)), { declaration });
    expect([v.declaration, v.groups.flatMap((g) => g.rows.map((x) => x.text))]).toEqual([
      "Declaration: d.py:7",
      ["a.py line 1"],
    ]);
    expect(viewOf(U("none", 0, 0, []), { declaration }).declaration).toBe("Declaration: d.py:7");
    for (const r of [U("unknown", 0, 0, []), { status: "unindexed" } as const, { status: "stale" } as const])
      expect(viewOf(r, { declaration }).declaration).toBeNull();
  });
});
