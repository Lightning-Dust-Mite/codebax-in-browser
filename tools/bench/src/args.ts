import { MODES, type Mode } from "./schema.js";

export interface Args {
  readonly chrome: string;
  readonly pyright: string;
  readonly mode: Mode;
  readonly cycles: number;
  readonly out: string;
  readonly headed: boolean;
  readonly timeoutMs: number;
}

/** Strict argument parsing: a flag's value may not be another flag, numbers must be finite integers, errors are explicit. */
export function parseArgs(argv: readonly string[], env: Readonly<Record<string, string | undefined>>): Args {
  const value = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    if (i < 0) return undefined;
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) throw new Error(`${flag} needs a value`);
    return v;
  };
  const need = (flag: string): string => {
    const v = value(flag);
    if (v === undefined) throw new Error(`missing ${flag}`);
    return v;
  };
  const mode = need("--mode");
  if (!(MODES as readonly string[]).includes(mode)) throw new Error(`unknown --mode ${mode}`);
  const cycles = Number(need("--cycles"));
  if (!Number.isInteger(cycles) || cycles < 1) throw new Error("--cycles must be a positive integer");
  const timeoutArg = value("--timeout-ms");
  const timeoutMs = timeoutArg === undefined ? 200_000 + (cycles + 2) * 90_000 : Number(timeoutArg);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000) throw new Error("--timeout-ms must be an integer >= 1000");
  const chrome = value("--chrome") ?? env["CHROME_PATH"];
  if (chrome === undefined || chrome === "") throw new Error("missing --chrome or CHROME_PATH");
  return {
    chrome,
    pyright: need("--pyright"),
    mode: mode as Mode,
    cycles,
    out: need("--out"),
    headed: argv.includes("--headed"),
    timeoutMs,
  };
}
