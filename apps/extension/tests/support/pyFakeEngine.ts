// A deliberately tiny FAKE Python engine, used only to prove the CIB-29 port/driver contract (bounds, partial vs complete,
// determinism, cancellation, abstention, constructor -> class, alias through). It is line-oriented and recognises exactly:
//   def NAME / class NAME           declaration (occurrence maps to itself)
//   from MOD import A [as B]        MOD -> MOD.replace(".", "/") + ".py" inside the snapshot; stdlib names are external
//   any other identifier             resolved only through names bound by the lines above
// Special lines for tests: `#boom` throws, `#spin` never stops stepping, `#deep` nests ctx.enter forever.
import type { PyEngine, PyOccurrence, PyPosition, PyTarget } from "../../src/indexer/py/port";

const STDLIB = new Set(["os", "sys", "json"]);
const KEYWORDS = new Set(["def", "class", "from", "import", "as", "return", "pass", "if", "else"]);
type Bound = { at: PyPosition; isClass: boolean };

function declsOf(text: string, path: string): Map<string, Bound> {
  const out = new Map<string, Bound>();
  text.split("\n").forEach((line, i) => {
    const m = /^(def|class)\s+([A-Za-z_]\w*)/.exec(line);
    if (m?.[2] !== undefined) {
      out.set(m[2], { at: { path, line: i + 1, col: line.indexOf(m[2], m[1]?.length) }, isClass: m[1] === "class" });
    }
  });
  return out;
}

export const fakeEngine: PyEngine = {
  id: "fake",
  version: "0",
  analyzeFile(file, ctx) {
    const occ: PyOccurrence[] = [];
    const bound = new Map<string, Bound>(declsOf(file.text, file.path));
    const lines = file.text.split("\n");
    lines.forEach((line, i) => {
      ctx.step();
      if (line.startsWith("#boom")) throw new Error("engine bug");
      if (line.startsWith("#spin")) for (;;) ctx.step(1000);
      if (line.startsWith("#deep")) for (;;) ctx.enter();
      const imp = /^from\s+([\w.]+)\s+import\s+([A-Za-z_]\w*)(?:\s+as\s+([A-Za-z_]\w*))?/.exec(line);
      if (imp?.[1] !== undefined && imp[2] !== undefined) {
        const [, mod, name, alias] = imp;
        const target = (): PyTarget => {
          if (STDLIB.has(mod.split(".")[0] ?? "")) return { kind: "external" };
          const modPath = `${mod.replaceAll(".", "/")}.py`;
          if (!ctx.vfs.has(modPath)) return { kind: "abstain", reason: "import-unresolved" };
          const d = declsOf(ctx.vfs.readText(modPath) ?? "", modPath).get(name);
          return d === undefined ? { kind: "abstain", reason: "no-declaration" } : { kind: "definition", at: d.at };
        };
        const t = target();
        const nameCol = line.indexOf(name, line.indexOf("import") + 6);
        occ.push({ line: i + 1, start: nameCol, end: nameCol + name.length, target: t });
        if (alias !== undefined) {
          const aliasCol = line.indexOf(alias, nameCol + name.length);
          occ.push({ line: i + 1, start: aliasCol, end: aliasCol + alias.length, target: t });
        }
        if (t.kind === "definition") {
          const d = declsOf(ctx.vfs.readText(t.at.path) ?? "", t.at.path).get(name);
          bound.set(alias ?? name, { at: t.at, isClass: d?.isClass ?? false });
        }
        return;
      }
      const decl = /^(?:def|class)\s+([A-Za-z_]\w*)/.exec(line);
      for (const m of line.matchAll(/[A-Za-z_]\w*/g)) {
        const name = m[0];
        if (KEYWORDS.has(name)) continue;
        const b = bound.get(name);
        if (b === undefined) continue;
        const col = m.index ?? 0;
        const isCall = line[col + name.length] === "(" && decl?.[1] !== name;
        const target: PyTarget =
          isCall && b.isClass ? { kind: "constructor", cls: b.at } : { kind: "definition", at: b.at };
        occ.push({ line: i + 1, start: col, end: col + name.length, target });
      }
    });
    return occ;
  },
};
