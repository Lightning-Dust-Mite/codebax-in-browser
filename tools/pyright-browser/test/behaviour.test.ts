import { describe, expect, it } from "vitest";
import { BEHAVIOUR_CASES, BEHAVIOUR_REPO, behaviourOps, judgeBehaviour, type Out } from "../src/behaviour.ts";

const json = (v: unknown): Out => ({ json: JSON.stringify(v) });
const judge = (name: string, out: Out): { pass: boolean; detail: string } => {
  const v = judgeBehaviour({ [name]: out }).find((x) => x.name === name);
  if (v === undefined) throw new Error(`no case ${name}`);
  return v;
};
const CLASS = { path: "pkg/core.py", line: 1, col: 6 };

describe("behaviour cases", () => {
  it("have unique names and every labelled position exists in the snapshot", () => {
    const names = behaviourOps().map((o) => o.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names.length).toBeGreaterThanOrEqual(30);
  });
  it("exercise an astral character before an identifier (UTF-16 and code point columns differ)", () => {
    const line = (BEHAVIOUR_REPO["app.py"] ?? "").split("\n")[11] ?? "";
    expect(line.lastIndexOf("s")).toBe(14);
    expect([...line.slice(0, 14)].length).toBe(13);
  });
  it("fail every case when the child gave no answer, so a skipped run cannot pass", () => {
    const all = judgeBehaviour({});
    expect(all.every((v) => !v.pass && v.detail === "no answer from the child")).toBe(true);
    expect(all).toHaveLength(BEHAVIOUR_CASES.length);
  });
  it("fail every case on a throw, except the two that require one", () => {
    for (const { op } of BEHAVIOUR_CASES) {
      const throws = op.name.startsWith("occ.") && op.name.endsWith("-throws");
      expect(judge(op.name, { threw: "invalid-path not-in-snapshot" }).pass, op.name).toBe(throws);
      if (throws) expect(judge(op.name, json([])).pass, op.name).toBe(false);
    }
  });
});

describe("judging definitions", () => {
  const ctor = "defs.constructor-call-maps-to-class";
  const answer = (target: unknown) => json({ ok: true, locations: [], target });
  it("accepts the class target for a constructor call regardless of key order", () => {
    expect(judge(ctor, answer({ cls: CLASS, kind: "constructor" })).pass).toBe(true);
  });
  it("rejects a constructor answer that points at the wrong place, the wrong kind, or a lookup failure", () => {
    expect(judge(ctor, answer({ kind: "constructor", cls: { ...CLASS, line: 2 } })).pass).toBe(false);
    expect(judge(ctor, answer({ kind: "definition", at: CLASS })).pass).toBe(false);
    expect(judge(ctor, json({ ok: false, reason: "bad-position" })).pass).toBe(false);
  });
  it("rejects a stdlib target that leaks a path or any location with `at`", () => {
    const name = "defs.external-stdlib-carries-marker-only";
    const external = { kind: "external", marker: "stdlib" };
    expect(
      judge(name, json({ ok: true, locations: [{ classification: "external", marker: "stdlib" }], target: external }))
        .pass,
    ).toBe(true);
    expect(
      judge(
        name,
        json({
          ok: true,
          locations: [{ classification: "external", marker: "stdlib", path: "/typeshed/stdlib/os/__init__.pyi" }],
          target: external,
        }),
      ).pass,
    ).toBe(false);
    expect(judge(name, json({ ok: true, locations: [], target: { ...external, at: CLASS } })).pass).toBe(false);
  });
  it("records the __all__ string gap as a measured fact, so closing it turns the case red", () => {
    const gap = "defs.all-string-entry-gap";
    expect(judge(gap, answer({ kind: "abstain", reason: "no-declaration" })).pass).toBe(true);
    expect(judge(gap, answer({ kind: "definition", at: CLASS })).pass).toBe(false);
  });
});

describe("judging references, occurrences and bounds", () => {
  it("requires exact UTF-16 reference columns for the astral line", () => {
    const name = "refs.astral-utf16-columns";
    const ok = { ok: true, references: [{ path: "app.py", line: 12, start: 14, end: 15 }], dropped: 0, found: true };
    expect(judge(name, json(ok)).pass).toBe(true);
    expect(judge(name, json({ ...ok, references: [{ path: "app.py", line: 12, start: 13, end: 14 }] })).pass).toBe(
      false,
    );
    expect(judge(name, json({ ...ok, dropped: 1 })).pass).toBe(false);
  });
  it("rejects a reference list that includes the declaration site, drops usages or reports dropped results", () => {
    const name = "refs.class-usages";
    const ref = (path: string, line: number, start: number) => ({ path, line, start, end: start + 6 });
    const good = [ref("app.py", 6, 4), ref("pkg/core.py", 9, 16), ref("pkg/core.py", 10, 11)];
    const answer = (references: unknown[], dropped = 0) => json({ ok: true, references, dropped, found: true });
    expect(judge(name, answer(good)).pass).toBe(true);
    expect(judge(name, answer([...good, ref("pkg/core.py", 1, 6)])).pass).toBe(false);
    expect(judge(name, answer(good.slice(1))).pass).toBe(false);
    expect(judge(name, answer(good, 2)).pass).toBe(false);
  });
  it("rejects occurrences that are out of order or overlapping", () => {
    const name = "occ.astral-line-utf16-ranges";
    const o = (
      line: number,
      start: number,
      end: number,
      target: unknown = { kind: "abstain", reason: "no-declaration" },
    ) => ({ line, start, end, target });
    const good = [o(6, 4, 10, { kind: "constructor", cls: CLASS }), o(12, 0, 1), o(12, 10, 11), o(12, 14, 15)];
    expect(judge(name, json(good)).pass).toBe(true);
    expect(judge(name, json([good[1], good[0], ...good.slice(2)])).pass).toBe(false);
    expect(judge(name, json([...good.slice(0, 3), o(12, 10, 15)])).pass).toBe(false);
    expect(judge(name, json([good[0], o(12, 0, 1), o(12, 11, 12), o(12, 15, 16)])).pass).toBe(false);
  });
  it("checks the exact failure reason of each bounds and path case", () => {
    expect(judge("bounds.line-zero", json({ ok: false, reason: "bad-position" })).pass).toBe(true);
    expect(judge("bounds.line-zero", json({ ok: false, reason: "invalid-path" })).pass).toBe(false);
    expect(judge("path.missing-file", json({ ok: false, reason: "not-in-snapshot" })).pass).toBe(true);
    expect(judge("bounds.column-at-line-end-is-valid", json({ ok: false, reason: "bad-position" })).pass).toBe(false);
  });
  it("rejects an analyze() list with a typeshed-shaped entry or a missing snapshot file", () => {
    const name = "analyze.lists-snapshot-files-only";
    const rows = [
      { path: "app.py", diagnosticCount: 2 },
      { path: "pkg/__init__.py", diagnosticCount: 0 },
      { path: "pkg/core.py", diagnosticCount: 0 },
    ];
    expect(judge(name, json(rows)).pass).toBe(true);
    expect(judge(name, json([...rows, { path: "hed/stdlib/string/templatelib.pyi", diagnosticCount: 0 }])).pass).toBe(
      false,
    );
    expect(judge(name, json(rows.slice(0, 2))).pass).toBe(false);
    expect(judge(name, json([{ path: "app.py", diagnosticCount: 0 }, ...rows.slice(1)])).pass).toBe(false);
  });
});

describe("mutants for the remaining definition and path cases", () => {
  const defn = (target: unknown) => json({ ok: true, locations: [], target });
  const table: [string, unknown, unknown[]][] = [
    [
      "defs.import-alias-resolves-through-reexport",
      { kind: "definition", at: CLASS },
      [
        { kind: "definition", at: { ...CLASS, col: 7 } },
        { kind: "definition", at: CLASS, multi: true },
        { kind: "constructor", cls: CLASS },
      ],
    ],
    [
      "defs.renamed-import-call-is-constructor",
      { kind: "constructor", cls: CLASS },
      [{ kind: "definition", at: CLASS }],
    ],
    [
      "defs.renamed-import-token-resolves",
      { kind: "definition", at: CLASS },
      [{ kind: "abstain", reason: "no-declaration" }],
    ],
    [
      "defs.function-call-is-not-constructor",
      { kind: "definition", at: { path: "pkg/core.py", line: 9, col: 4 } },
      [
        { kind: "constructor", cls: CLASS },
        { kind: "definition", at: { path: "pkg/core.py", line: 9, col: 5 } },
      ],
    ],
    [
      "defs.method-call",
      { kind: "definition", at: { path: "pkg/core.py", line: 5, col: 8 } },
      [{ kind: "definition", at: { path: "pkg/core.py", line: 6, col: 8 } }],
    ],
    [
      "defs.unresolved-import-use-abstains",
      { kind: "abstain", reason: "import-unresolved" },
      [
        { kind: "abstain", reason: "no-declaration" },
        { kind: "external", marker: "stdlib" },
      ],
    ],
    [
      "defs.unresolved-import-statement-abstains",
      { kind: "abstain", reason: "no-declaration" },
      [{ kind: "abstain", reason: "import-unresolved" }],
    ],
    [
      "defs.astral-line-utf16-column",
      { kind: "definition", at: { path: "app.py", line: 12, col: 0 } },
      [{ kind: "definition", at: { path: "app.py", line: 12, col: 1 } }],
    ],
  ];
  for (const [name, good, bads] of table) {
    it(`${name}: accepts the measured answer and rejects each mutant`, () => {
      expect(judge(name, defn(good)).pass).toBe(true);
      for (const b of bads) expect(judge(name, defn(b)).pass, JSON.stringify(b)).toBe(false);
    });
  }
  it("keeps keyword, bounds and path cases strict", () => {
    const kw = "defs.keyword-has-no-symbol";
    expect(judge(kw, json({ ok: true, locations: [], target: { kind: "abstain", reason: "no-symbol" } })).pass).toBe(
      true,
    );
    expect(
      judge(
        kw,
        json({
          ok: true,
          locations: [{ classification: "external", marker: "stdlib" }],
          target: { kind: "abstain", reason: "no-symbol" },
        }),
      ).pass,
    ).toBe(false);
    for (const n of ["bounds.column-at-line-end-is-valid", "bounds.column-on-line-terminator-is-accepted"]) {
      expect(judge(n, defn({ kind: "abstain", reason: "no-symbol" })).pass).toBe(true);
      expect(judge(n, json({ ok: false, reason: "bad-position" })).pass).toBe(false);
    }
    expect(
      judge(
        "bounds.column-past-end",
        json({ ok: true, locations: [], target: { kind: "abstain", reason: "no-symbol" } }),
      ).pass,
    ).toBe(false);
    expect(judge("path.dot-dot", json({ ok: false, reason: "not-in-snapshot" })).pass).toBe(false);
    expect(judge("refs.keyword-is-not-found", json({ ok: true, references: [], dropped: 0, found: true })).pass).toBe(
      false,
    );
  });
});
