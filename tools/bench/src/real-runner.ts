import { execFileSync } from "node:child_process";
import type { Runner } from "./sampler.js";

/** The macOS `ps` and `footprint` runner shared by every harness entry point, so they all measure the same way. */
export const realRunner: Runner = {
  ps: () => execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" }),
  footprint: (pid) =>
    execFileSync("footprint", ["-p", String(pid)], {
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "ignore"],
    }),
  alive: (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "EPERM"; // exists but not ours
    }
  },
  now: () => performance.now(),
};
