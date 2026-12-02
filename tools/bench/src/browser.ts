import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { descendants, parsePs } from "./proc.js";

export interface BrowserHandle {
  readonly pid: number;
  /** Terminates the browser and every descendant (TERM, then KILL after `graceMs`). Resolves when none remain. */
  terminateTree(graceMs: number): Promise<void>;
  readonly exited: Promise<number | null>;
}

function treePids(rootPid: number): number[] {
  const out = execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" });
  return descendants(rootPid, parsePs(out)).map((r) => r.pid);
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export function launchBrowser(executable: string, args: readonly string[]): BrowserHandle {
  const child: ChildProcess = spawn(executable, [...args], { stdio: "ignore" });
  if (child.pid === undefined) throw new Error(`failed to spawn ${executable}`);
  const pid = child.pid;
  const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
  return {
    pid,
    exited,
    async terminateTree(graceMs: number): Promise<void> {
      const known = new Set<number>([pid]);
      const snapshot = (): void => {
        try {
          for (const p of treePids(pid)) known.add(p);
        } catch {
          /* ps failed: fall back to what is already known */
        }
      };
      const signal = (sig: NodeJS.Signals): void => {
        for (const p of known)
          try {
            process.kill(p, sig);
          } catch {
            /* already gone */
          }
      };
      snapshot(); // children re-parent once the root dies, so remember them first
      signal("SIGTERM");
      const deadline = Date.now() + graceMs;
      while ([...known].some(alive) && Date.now() < deadline) {
        snapshot();
        signal("SIGTERM"); // children spawned after the first snapshot
        await new Promise((r) => setTimeout(r, 100));
      }
      signal("SIGKILL");
      const killDeadline = Date.now() + 2000;
      while ([...known].some(alive) && Date.now() < killDeadline) await new Promise((r) => setTimeout(r, 50));
      const left = [...known].filter(alive);
      if (left.length > 0) throw new Error(`browser processes survived SIGKILL: ${left.join(",")}`);
    },
  };
}
