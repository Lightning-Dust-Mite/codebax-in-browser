import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface BuildArgs {
  run: boolean;
  audit: boolean;
  overlay: boolean;
  out: string;
  scratch: string | undefined;
}

// Resolves symlinks of the deepest existing ancestor so a link cannot point the recursive delete elsewhere.
export function realish(p: string): string {
  const abs = path.resolve(p);
  const rest: string[] = [];
  let cur = abs;
  while (!fs.existsSync(cur)) {
    rest.unshift(path.basename(cur));
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return path.join(fs.realpathSync(cur), ...rest);
}

export const within = (child: string, root: string): boolean => child === root || child.startsWith(root + path.sep);

/** Parses build.ts options; throws on unknown flags, missing or `--`-prefixed values, and unsafe --out/--scratch. */
export function parseBuildArgs(argv: readonly string[], outRoot: string): BuildArgs {
  const result: BuildArgs = { run: false, audit: false, overlay: false, out: realish(outRoot), scratch: undefined };
  const root = realish(outRoot);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === "--run") result.run = true;
    else if (a === "--audit") result.audit = true;
    else if (a === "--overlay") result.overlay = true;
    else if (a === "--out" || a === "--scratch") {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${a} needs a value`);
      const resolved = realish(v);
      if (a === "--out") {
        if (!within(resolved, root)) throw new Error(`--out must resolve under ${root}, got ${resolved}`);
        result.out = resolved;
      } else {
        const tmp = realish(os.tmpdir());
        const ok = (within(resolved, tmp) && resolved !== tmp) || (within(resolved, root) && resolved !== root);
        if (!ok) throw new Error(`--scratch must be a new directory under ${tmp} or ${root}, got ${resolved}`);
        if (fs.existsSync(resolved) && fs.readdirSync(resolved).length > 0)
          throw new Error("--scratch must be empty or absent");
        result.scratch = resolved;
      }
    } else throw new Error(`unknown option ${a}`);
  }
  return result;
}
