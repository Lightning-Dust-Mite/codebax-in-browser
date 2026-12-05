import { describe, expect, it } from "vitest";
import { displayPath, type UsageRow, type UsagesResult, viewOf } from "./usagesView";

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
const UNKNOWN = "Usages could not be determined for this symbol.";

describe("viewOf row and carry validation, bounds, display", () => {
  const ok = row("a.py", 1);
  const unknownView = (v: ReturnType<typeof viewOf>) => [v.state, v.banner, v.groups];

  it.each([
    ["null row", [null]],
    ["empty object", [{}]],
    ["number row", [1]],
    ["numeric path", [{ ...ok, path: 5 }]],
    ["negative line", [{ ...ok, line: -1 }]],
    ["fractional start", [{ ...ok, start: 0.5 }]],
    ["NaN end", [{ ...ok, end: Number.NaN }]],
    ["path over 4096", [{ ...ok, path: "x".repeat(4097) }]],
    ["hole in rows", new Array(1)],
  ])("a %s is unknown and never throws", (_n, rs) => {
    expect(unknownView(viewOf(bad({ rows: rs, total: 1 })))).toEqual(["unknown", UNKNOWN, []]);
  });

  it.each([
    ["non-array rows", { key: "k", page: 0, rows: "x" }],
    ["a null row", { key: "k", page: 0, rows: [null] }],
    ["a numeric key", { key: 1, page: 0, rows: [] }],
    ["a negative page", { key: "k", page: -1, rows: [] }],
    ["over 10000 rows", { key: "k", page: 0, rows: new Array(10_001) }],
  ])("a carry with %s is unknown, even for page 0", (_n, carry) => {
    for (const page of [0, 1])
      expect(viewOf(U("usages", 45, page, rows(20)), { carry: carry as never }).state).toBe("unknown");
  });

  it("a page over 20 rows is unknown, decided before any row is read", () => {
    const big = new Array(1_000_000) as UsageRow[];
    Object.defineProperty(big, 0, {
      get() {
        throw new Error("row read");
      },
    });
    expect(viewOf(U("usages", 1_000_000, 0, big)).state).toBe("unknown");
    expect(viewOf(U("usages", 21, 0, rows(21))).state).toBe("unknown");
    expect(viewOf(U("usages", 20, 0, rows(20))).state).toBe("usages");
  });

  it("an accumulated list above 10000 rows is unknown", () => {
    const carry = { key: "k", page: 499, rows: Array.from({ length: 10_000 }, (_, i) => row("a.py", i + 1)) };
    expect(viewOf(U("usages", 20_000, 500, rows(20, 10_001)), { carry }).state).toBe("unknown");
    expect(
      viewOf(U("usages", 20_000, 500, rows(20, 10_001)), { carry: { ...carry, rows: carry.rows.slice(20) } }).state,
    ).toBe("usages");
  });

  it("escapes control and bidi characters in every displayed path, keeping the original in row objects", () => {
    const raw = "a\u202Eb\nc\u0000\u200F\u2066d\u009f.py";
    const esc = "a\\u202eb\\u000ac\\u0000\\u200f\\u2066d\\u009f.py";
    const v = viewOf(U("usages", 1, 0, [{ path: raw, line: 3, start: 0, end: 1 }]), {
      declaration: { path: raw, line: 9 },
    });
    const g = v.groups[0];
    expect([g?.label, g?.heading, g?.rows[0]?.text, v.declaration]).toEqual([
      esc,
      `${esc} (1 shown)`,
      `${esc} line 3`,
      `Declaration: ${esc}:9`,
    ]);
    expect([g?.path, g?.rows[0]?.row.path, v.carry?.rows[0]?.path]).toEqual([raw, raw, raw]);
  });

  it("escapes exactly the control and bidi code points", () => {
    const hex = (c: number) => `\\u${c.toString(16).padStart(4, "0")}`;
    const escaped = [0, 0x1f, 0x7f, 0x80, 0x9f, 0x61c, 0x200e, 0x200f, 0x2028, 0x2029, 0x202a, 0x202e, 0x2066, 0x2069];
    for (const c of escaped) expect(displayPath(String.fromCharCode(c))).toBe(hex(c));
    for (const c of [0x20, 0x7e, 0xa0, 0x200d, 0x202f, 0x2065, 0x206a])
      expect(displayPath(String.fromCharCode(c))).toBe(String.fromCharCode(c));
  });

  it("cuts a long path to 200 characters with a middle ellipsis in the display only", () => {
    const long = `d/${"x".repeat(300)}/end.py`;
    const v = viewOf(U("usages", 1, 0, [{ path: long, line: 1, start: 0, end: 1 }]));
    const cut = `${long.slice(0, 99)}\u2026${long.slice(-100)}`;
    expect([v.groups[0]?.label, cut.length, v.groups[0]?.rows[0]?.row.path]).toEqual([cut, 200, long]);
    expect(displayPath("x".repeat(200))).toBe("x".repeat(200));
    expect(displayPath("x".repeat(201))).toHaveLength(200);
  });

  it("the announcement id follows key and page for listings, the state otherwise", () => {
    expect([viewOf(U("usages", 1, 0, rows(1), "k1")).id, viewOf(U("usages", 45, 0, rows(20), "k2")).id]).toEqual([
      "k1|0",
      "k2|0",
    ]);
    expect([viewOf({ status: "loading" }).id, viewOf(U("none", 0, 0, [])).id]).toEqual(["loading", "none"]);
  });
});
