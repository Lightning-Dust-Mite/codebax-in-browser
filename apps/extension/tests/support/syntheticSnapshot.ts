// Deterministic synthetic ~25k LOC TypeScript snapshot (100 modules x 50 functions) shared by the size-ratio measurements
// (usagesSize.test.ts, hoverSize.test.ts). The shape (every function calls three functions of earlier modules) is invented, so ratios
// measured on it indicate this fixture only: NOT_VERIFIED on a real corpus.

export const MODULES = 100;
export const FUNCS = 50;

export function synthetic(): Record<string, string> {
  const files: Record<string, string> = {};
  for (let m = 0; m < MODULES; m++) {
    const lines: string[] = [];
    const calls = (f: number): string[] =>
      [1, 2, 3].filter((d) => m - d >= 0).map((d) => `f${m - d}_${(f * d + 7) % FUNCS}`);
    const imports = new Map<number, Set<string>>();
    for (let f = 0; f < FUNCS; f++)
      for (const name of calls(f)) {
        const from = Number(name.slice(1, name.indexOf("_")));
        imports.set(from, (imports.get(from) ?? new Set<string>()).add(name));
      }
    for (const [from, names] of [...imports].sort((a, b) => a[0] - b[0]))
      lines.push(`import { ${[...names].sort().join(", ")} } from "./m${from}";`);
    for (let f = 0; f < FUNCS; f++) {
      lines.push(`export function f${m}_${f}(a: number, b: number): number {`);
      lines.push(`  const t = a + b + ${f};`);
      lines.push(`  const u = t * ${f + 1};`);
      lines.push(
        `  return u${calls(f)
          .map((c) => ` + ${c}(t, u)`)
          .join("")};`,
      );
      lines.push("}");
    }
    files[`src/m${m}.ts`] = `${lines.join("\n")}\n`;
  }
  return files;
}
