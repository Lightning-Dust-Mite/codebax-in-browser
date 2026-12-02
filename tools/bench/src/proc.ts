/** Pure helpers for inspecting a browser process tree from `ps` and `footprint` output. */

export interface PsRow {
  readonly pid: number;
  readonly ppid: number;
  readonly command: string;
}

/** Parses `ps -axo pid=,ppid=,command=`. Lines that do not match are ignored (they are not processes). */
export function parsePs(output: string): PsRow[] {
  const rows: PsRow[] = [];
  for (const line of output.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (m?.[1] === undefined || m[2] === undefined || m[3] === undefined) continue;
    rows.push({ pid: Number(m[1]), ppid: Number(m[2]), command: m[3] });
  }
  return rows;
}

/** The root and every transitive child, root first. Cycle-safe. */
export function descendants(rootPid: number, rows: readonly PsRow[]): PsRow[] {
  const byParent = new Map<number, PsRow[]>();
  for (const r of rows) {
    const list = byParent.get(r.ppid);
    if (list) list.push(r);
    else byParent.set(r.ppid, [r]);
  }
  const root = rows.find((r) => r.pid === rootPid);
  const out: PsRow[] = root ? [root] : [];
  const seen = new Set<number>([rootPid]);
  const stack = [rootPid];
  while (stack.length > 0) {
    const pid = stack.pop();
    if (pid === undefined) break;
    for (const child of byParent.get(pid) ?? []) {
      if (seen.has(child.pid)) continue;
      seen.add(child.pid);
      out.push(child);
      stack.push(child.pid);
    }
  }
  return out;
}

/** Chromium process kind from its command line: `browser` for the root, else `--type=` plus `+ext` for extension processes. */
export function classify(command: string, isRoot: boolean): string {
  if (isRoot) return "browser";
  const type = /--type=([\w-]+)/.exec(command)?.[1] ?? "other";
  return command.includes("--extension-process") ? `${type}+ext` : type;
}

const UNIT_MB: Readonly<Record<string, number>> = { KB: 1 / 1024, MB: 1, GB: 1024 };

/** Parses the `Footprint:` line of macOS `footprint -p`. Returns null when the line is absent or malformed. */
export function parseFootprint(output: string): number | null {
  const m = /Footprint:\s+([\d.]+)\s+(KB|MB|GB)/.exec(output);
  if (m?.[1] === undefined || m[2] === undefined) return null;
  const value = Number.parseFloat(m[1]);
  const unit = UNIT_MB[m[2]];
  if (!Number.isFinite(value) || unit === undefined) return null;
  return value * unit;
}
