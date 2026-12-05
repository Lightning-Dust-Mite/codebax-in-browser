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
    ["non-array rows", { key: "k", state: "usages", page: 0, rows: "x" }],
    ["a null row", { key: "k", state: "usages", page: 0, rows: [null] }],
    ["a missing state", { key: "k", page: 0, rows: [] }],
    ["a bad state", { key: "k", state: "none", page: 0, rows: [] }],
    ["a numeric key", { key: 1, state: "usages", page: 0, rows: [] }],
    ["a negative page", { key: "k", state: "usages", page: -1, rows: [] }],
    ["over 10000 rows", { key: "k", state: "usages", page: 0, rows: new Array(10_001) }],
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
    const carry = {
      key: "k",
      state: "usages" as const,
      page: 499,
      rows: Array.from({ length: 10_000 }, (_, i) => row("a.py", i + 1)),
    };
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

  it("escapes exactly the hidden, invisible and space-like code points, NBSP and other spaces included", () => {
    const cp = String.fromCodePoint;
    const hex = (c: number) => (c > 0xffff ? `\\u{${c.toString(16)}}` : `\\u${c.toString(16).padStart(4, "0")}`);
    const hidden = [0, 0x1f, 0x7f, 0x80, 0x9f, 0xa0, 0xad, 0x61c, 0x1680, 0x2000, 0x200a, 0x200b, 0x200d, 0x200f];
    hidden.push(0x2028, 0x2029, 0x202a, 0x202e, 0x202f, 0x205f, 0x2060, 0x2064, 0x2065, 0x206f, 0x3000, 0x3164);
    hidden.push(0xfe00, 0xfe0f, 0xfeff, 0xe0000, 0xe0041, 0xe007f);
    hidden.push(0x34f, 0x115f, 0x1160, 0x180b, 0x180c, 0x180d, 0x180e, 0xffa0, 0xfffd, 0xe0100, 0xe0150, 0xe01ef);
    const shown = [0x20, 0x7e, 0xa1, 0xae, 0x167f, 0x1681, 0x205e, 0x2010, 0x2070, 0x2fff, 0x3001, 0x3163, 0x3165];
    shown.push(0xfdff, 0xfe10, 0xfefe, 0xdffff, 0xe0080);
    shown.push(0x34e, 0x350, 0x115e, 0x1161, 0x180a, 0x180f, 0xff9f, 0xffa1, 0xfffc, 0xfffe, 0xe00ff, 0xe01f0);
    for (const c of hidden) expect(displayPath(cp(c))).toBe(hex(c));
    for (const c of shown) expect(displayPath(cp(c))).toBe(cp(c));
  });

  it("a literal backslash is escaped, so text that looks like an escape differs from the real character", () => {
    const real = displayPath("a\u202eb");
    const fake = displayPath("a\\u202eb");
    expect([real, fake, displayPath("\\")]).toEqual(["a\\u202eb", "a\\\\u202eb", "\\\\"]);
  });

  it("cuts on display units: 199, 200 and 201 astral characters, and an escape is never split", () => {
    const wellFormed = (t: string) => {
      for (let i = 0; i < t.length; i++) {
        const c = t.charCodeAt(i);
        if (c >= 0xd800 && c <= 0xdbff) {
          const d = t.charCodeAt(i + 1);
          if (!(d >= 0xdc00 && d <= 0xdfff)) return false;
          i++;
        } else if (c >= 0xdc00 && c <= 0xdfff) return false;
      }
      return true;
    };
    const e = "\u{1F600}";
    expect(displayPath(e.repeat(199))).toBe(e.repeat(199));
    expect(displayPath(e.repeat(200))).toBe(e.repeat(200));
    const cut = displayPath(e.repeat(201));
    expect([cut, wellFormed(cut)]).toEqual([`${e.repeat(99)}\u2026${e.repeat(100)}`, true]);
    expect(displayPath(`${"\u0001".repeat(150)}${"x".repeat(100)}`)).toBe(
      `${"\\u0001".repeat(99)}\u2026${"x".repeat(100)}`,
    );
    const tag = "\u{e0041}";
    expect(displayPath(tag.repeat(201))).toBe(`${"\\u{e0041}".repeat(99)}\u2026${"\\u{e0041}".repeat(100)}`);
  });

  it("escapes lone surrogates, keeps valid pairs, and keeps a literal replacement character distinct", () => {
    const pair = "\u{1F600}";
    expect([displayPath("\ud800"), displayPath("\udfff"), displayPath("a\udc00b")]).toEqual([
      "\\ud800",
      "\\udfff",
      "a\\udc00b",
    ]);
    expect(displayPath(`\ud83d${pair}`)).toBe(`\\ud83d${pair}`);
    expect(displayPath(`${pair}\ud83d`)).toBe(`${pair}\\ud83d`);
    expect(displayPath(`\ude00${pair}`)).toBe(`\\ude00${pair}`);
    expect(displayPath(`${pair}\ude00`)).toBe(`${pair}\\ude00`);
    expect(displayPath("\ud83d\ud83d\ude00")).toBe(`\\ud83d${pair}`);
    expect(displayPath("\ud83dx")).toBe("\\ud83dx");
    const all = ["\ud800", "\\ud800", "\ufffd", "\\ufffd"].map(displayPath);
    expect([all, new Set(all).size]).toEqual([["\\ud800", "\\\\ud800", "\\ufffd", "\\\\ufffd"], 4]);
  });

  it("escapes a lone surrogate at the truncation boundary without splitting it", () => {
    const x = (n: number) => "x".repeat(n);
    expect(displayPath(`${x(98)}\ud800${x(200)}`)).toBe(`${x(98)}\\ud800\u2026${x(100)}`);
    expect(displayPath(`${x(99)}\ud800${x(200)}`)).toBe(`${x(99)}\u2026${x(100)}`);
    expect(displayPath(`${x(200)}\udc00${x(99)}`)).toBe(`${x(99)}\u2026\\udc00${x(99)}`);
    expect(displayPath(`${x(200)}\udc00${x(100)}`)).toBe(`${x(99)}\u2026${x(100)}`);
    expect(displayPath(`${x(98)}\u{1F600}\ud800${x(200)}`)).toBe(`${x(98)}\u{1F600}\u2026${x(100)}`);
  });

  it("paths with an equal display stay separate groups and get a stable ordinal only when shared", () => {
    const mk = (mid: string) => `${"x".repeat(99)}${mid}${"y".repeat(100)}`;
    const [a, b, c] = [mk("AB"), mk("CB"), mk("DB")];
    const shown = `${"x".repeat(99)}\u2026${"y".repeat(100)}`;
    expect([displayPath(a), displayPath(b)]).toEqual([shown, shown]);
    const v = viewOf(U("usages", 6, 0, [row(a, 1), row("u.py", 2), row(b, 3), row(a, 4), row(c, 5), row(b, 6)]));
    expect(
      v.groups.map((g) => [g.path === a ? "a" : g.path === b ? "b" : g.path === c ? "c" : g.path, g.rows.length]),
    ).toEqual([
      ["a", 2],
      ["u.py", 1],
      ["b", 2],
      ["c", 1],
    ]);
    expect(v.groups.map((g) => g.label)).toEqual([shown, "u.py", `${shown} (2)`, `${shown} (3)`]);
    expect(v.groups.map((g) => g.heading)).toEqual([
      `${shown} (2 shown)`,
      "u.py (1 shown)",
      `${shown} (2) (2 shown)`,
      `${shown} (3) (1 shown)`,
    ]);
    expect(v.groups[2]?.rows.map((r) => r.text)).toEqual([`${shown} (2) line 3`, `${shown} (2) line 6`]);
    expect(v.groups[2]?.rows[0]?.row.path).toBe(b);
  });

  it("leaves labels unchanged when every display is unique", () => {
    const v = viewOf(U("usages", 2, 0, [row("a.py", 1), row("b.py", 2)]));
    expect(v.groups.map((g) => g.label)).toEqual(["a.py", "b.py"]);
    const mk = (mid: string) => `${"x".repeat(99)}${mid}${"y".repeat(100)}`;
    const w = viewOf(U("usages", 3, 0, [row(mk("AB"), 1), row("a.py", 2), row("b.py", 3)]));
    expect(w.groups.map((g) => g.label.length)).toEqual([200, 4, 4]);
  });

  it("pages link only within one completeness class", () => {
    const p0 = viewOf(U("partial", 45, 0, rows(20)));
    const asUsages = viewOf(U("usages", 45, 1, rows(20, 21)), { carry: p0.carry });
    expect([p0.carry?.state, asUsages.state, asUsages.shown, asUsages.carry]).toEqual([
      "partial",
      "earlier-not-loaded",
      20,
      null,
    ]);
    expect(`${asUsages.banner} ${asUsages.announce}`).not.toMatch(/usages in this snapshot/i);
    const u0 = viewOf(U("usages", 45, 0, rows(20)));
    expect(viewOf(U("partial", 45, 1, rows(20, 21)), { carry: u0.carry }).state).toBe("earlier-not-loaded");
    const pp = viewOf(U("partial", 45, 1, rows(20, 21)), { carry: p0.carry });
    expect([pp.state, pp.shown]).toEqual(["partial", 40]);
  });

  it("a carry of exactly 10000 valid rows is accepted and 10001 valid rows are refused", () => {
    const mk = (n: number) => ({
      key: "k",
      state: "usages" as const,
      page: 0,
      rows: Array.from({ length: n }, (_, i) => row("a.py", i + 1)),
    });
    expect(viewOf(U("usages", 45, 0, rows(20), "z"), { carry: mk(10_000) }).state).toBe("usages");
    expect(viewOf(U("usages", 45, 0, rows(20), "z"), { carry: mk(10_001) }).state).toBe("unknown");
  });

  it("the earlier-not-loaded id carries key and page, and a listing id follows the page", () => {
    const at = (key: string, page: number) => viewOf(U("usages", 100, page, rows(20, page * 20 + 1), key)).id;
    expect([at("A", 2), at("B", 2), at("A", 3)]).toEqual([
      "earlier-not-loaded|A|2",
      "earlier-not-loaded|B|2",
      "earlier-not-loaded|A|3",
    ]);
    const p0 = viewOf(U("usages", 45, 0, rows(20)));
    expect([p0.id, viewOf(U("usages", 45, 1, rows(20, 21)), { carry: p0.carry }).id]).toEqual(["k|0", "k|1"]);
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
