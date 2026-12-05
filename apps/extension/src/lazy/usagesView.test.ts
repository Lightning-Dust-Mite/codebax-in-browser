import { describe, expect, it } from "vitest";
import { type UsageRow, type UsagesResult, viewOf } from "./usagesView";

const row = (path: string, line: number): UsageRow => ({ path, line, start: 0, end: 3 });
const rows = (n: number, from = 1, path = "a.py") => Array.from({ length: n }, (_, i) => row(path, from + i));
const U = (
  state: "usages" | "partial" | "none" | "unknown",
  total: number,
  page: number,
  rs: UsageRow[],
  key = "k",
): UsagesResult => ({ status: "usages", key, state, total, page, rows: rs });
const bad = (patch: Record<string, unknown>) =>
  ({ ...U("usages", 2, 0, rows(2)), ...patch }) as unknown as UsagesResult;
const NONE = "No usages found in this snapshot";
const UNKNOWN = "Usages could not be determined for this symbol.";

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
    ["none with rows", U("none", 2, 0, rows(2))],
    ["none with a total", U("none", 3, 0, [])],
    ["none on page 1", U("none", 0, 1, [])],
    ["page above 0 without a carry", U("usages", 45, 1, rows(20, 21))],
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

  it("none that carries rows or a total fails closed to a displayed unknown state", () => {
    for (const r of [U("none", 2, 0, rows(2)), U("none", 0, 0, rows(1)), U("none", 3, 0, [])]) {
      const v = viewOf(r);
      expect([v.state, v.banner, v.groups]).toEqual(["unknown", UNKNOWN, []]);
    }
  });

  it("an empty listing and an unrecognised state are unknown, never none or usages", () => {
    expect(viewOf(U("usages", 5, 0, [])).state).toBe("unknown");
    expect(viewOf(U("weird" as "none", 0, 0, rows(1))).state).toBe("unknown");
  });

  it.each(["toString", "__proto__", "constructor", "hasOwnProperty", "none", "partial", "usages ", ""])(
    "status %j does not throw and is unknown",
    (status) => {
      const v = viewOf({ status } as unknown as UsagesResult);
      expect([v.state, v.banner]).toEqual(["unknown", UNKNOWN]);
    },
  );

  it("a non-object result is unknown", () => {
    for (const x of [null, undefined, 3, "usages"]) expect(viewOf(x as unknown as UsagesResult).state).toBe("unknown");
  });

  it.each([
    ["NaN total", { total: Number.NaN }],
    ["Infinity total", { total: Number.POSITIVE_INFINITY }],
    ["negative total", { total: -1 }],
    ["fractional total", { total: 1.5 }],
    ["string total", { total: "2" }],
    ["negative page", { page: -1 }],
    ["fractional page", { page: 0.5 }],
    ["missing key", { key: undefined }],
    ["rows not an array", { rows: "ab" }],
  ])("%s is unknown", (_n, patch) => {
    expect(viewOf(bad(patch)).state).toBe("unknown");
  });

  it("partial says results may be incomplete, with no exact count of what is missing", () => {
    const v = viewOf(U("partial", 30, 0, rows(20)));
    expect(v.banner).toBe("Partial results. Usages may be incomplete. More results may be available.");
    expect(v.announce).toBe("Partial results, 20 shown, more results may be available");
    expect(v.more).toEqual({ page: 1, label: "Show more" });
    expect(`${v.banner}${v.announce}`).not.toMatch(/\b10\b|\bof\b/);
    const done = viewOf(U("partial", 20, 0, rows(20)));
    expect([done.more, done.announce]).toEqual([null, "Partial results, 20 shown"]);
  });

  it("shows no rows for none, unknown or any non-listing state", () => {
    for (const r of [U("none", 0, 0, []), U("unknown", 2, 0, rows(2)), { status: "stale" } as const])
      expect(viewOf(r).groups).toEqual([]);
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
  });

  it("continues a listing only for the same key and the next page, counting remaining from the merged rows", () => {
    const v0 = viewOf(U("usages", 65, 0, rows(20)));
    const v1 = viewOf(U("usages", 65, 1, rows(20, 21)), { carry: v0.carry });
    expect([v1.shown, v1.more, v1.announce]).toEqual([
      40,
      { page: 2, label: "Show 20 more" },
      "40 of 65 usages shown, 25 more available",
    ]);
    const v2 = viewOf(U("usages", 65, 2, rows(20, 41)), { carry: v1.carry });
    expect([v2.shown, v2.more?.label, v2.announce]).toEqual([
      60,
      "Show 5 more",
      "60 of 65 usages shown, 5 more available",
    ]);
    const last = viewOf(U("usages", 65, 3, rows(5, 61)), { carry: v2.carry });
    expect([last.shown, last.more, last.announce, last.state]).toEqual([65, null, "65 usages shown", "usages"]);
    expect(last.groups[0]?.rows.map((x) => x.row.line)).toEqual(Array.from({ length: 65 }, (_, i) => i + 1));
  });

  it.each([
    ["no carry", U("usages", 45, 1, rows(20, 21)), undefined],
    [
      "a different key",
      U("usages", 45, 1, rows(20, 21), "other"),
      { key: "k", state: "usages" as const, page: 0, rows: rows(20) },
    ],
    [
      "a skipped page",
      U("usages", 65, 2, rows(20, 41)),
      { key: "k", state: "usages" as const, page: 0, rows: rows(20) },
    ],
    [
      "an older page than the carry",
      U("usages", 65, 1, rows(20, 21)),
      { key: "k", state: "usages" as const, page: 2, rows: rows(60) },
    ],
  ])("a page above 0 with %s is earlier-not-loaded, not complete", (_n, result, carry) => {
    const v = viewOf(result, { carry });
    expect([v.state, v.shown, v.more, v.carry]).toEqual(["earlier-not-loaded", 20, null, null]);
    expect(v.banner).toMatch(/earlier results are not loaded/i);
    expect(`${v.banner} ${v.announce}`).not.toMatch(/usages in this snapshot|no usages/i);
  });

  it("a replayed page is de-duplicated instead of duplicating rows", () => {
    const v0 = viewOf(U("usages", 65, 0, rows(20)));
    const again0 = viewOf(U("usages", 65, 0, rows(20)), { carry: v0.carry });
    expect(again0.shown).toBe(20);
    const v1 = viewOf(U("usages", 65, 1, rows(20, 21)), { carry: v0.carry });
    const again1 = viewOf(U("usages", 65, 1, rows(20, 21)), { carry: v1.carry });
    expect([again1.shown, again1.announce]).toEqual([40, "40 of 65 usages shown, 25 more available"]);
  });

  it("a new page 0 with another key starts a new list", () => {
    const v0 = viewOf(U("usages", 45, 0, rows(20)));
    const next = viewOf(U("usages", 3, 0, rows(3, 1, "z.py"), "other"), { carry: v0.carry });
    expect([next.shown, next.groups.map((g) => g.path)]).toEqual([3, ["z.py"]]);
  });

  it("shows the declaration separately, never inside the groups, and only for answered states", () => {
    const declaration = { path: "d.py", line: 7 };
    const v = viewOf(U("usages", 1, 0, rows(1)), { declaration });
    expect([v.declaration, v.groups.flatMap((g) => g.rows.map((x) => x.text))]).toEqual([
      "Declaration: d.py:7",
      ["a.py line 1"],
    ]);
    expect(viewOf(U("partial", 1, 0, rows(1)), { declaration }).declaration).toBe("Declaration: d.py:7");
    expect(viewOf(U("none", 0, 0, []), { declaration }).declaration).toBe("Declaration: d.py:7");
    for (const r of [
      U("unknown", 0, 0, []),
      U("none", 2, 0, rows(2)),
      { status: "unindexed" } as const,
      { status: "stale" } as const,
    ])
      expect(viewOf(r, { declaration }).declaration).toBeNull();
  });
});
