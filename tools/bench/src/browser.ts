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
      const pids = treePids(pid); // snapshot first: children are re-parented once the root dies
      for (const p of pids) {
        try {
          process.kill(p, "SIGTERM");
        } catch {
          /* already gone */
        }
      }
      const deadline = Date.now() + graceMs;
      while (pids.some(alive) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
      for (const p of pids.filter(alive)) {
        try {
          process.kill(p, "SIGKILL");
        } catch {
          /* already gone */
        }
      }
    },
  };
}
