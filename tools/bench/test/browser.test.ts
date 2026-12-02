import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { launchBrowser } from "../src/browser.js";

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const childPidsOf = (pid: number): number[] =>
  execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" })
    .split("\n")
    .map((l) => l.trim().split(/\s+/).map(Number))
    .filter(([, ppid]) => ppid === pid)
    .map(([p]) => p as number);

describe("launchBrowser.terminateTree", () => {
  it("terminates the root and its descendants and resolves when none remain", async () => {
    const script =
      "const {spawn}=require('node:child_process');spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});setInterval(()=>{},1000)";
    const h = launchBrowser(process.execPath, ["-e", script]);
    let kids: number[] = [];
    for (let i = 0; i < 50 && kids.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 100));
      kids = childPidsOf(h.pid);
    }
    expect(kids.length).toBeGreaterThan(0);
    await h.terminateTree(3000);
    await h.exited;
    expect(alive(h.pid)).toBe(false);
    for (const k of kids) expect(alive(k)).toBe(false);
  });

  it("escalates to SIGKILL when a process ignores SIGTERM", async () => {
    const h = launchBrowser(process.execPath, ["-e", "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"]);
    await new Promise((r) => setTimeout(r, 500));
    await h.terminateTree(300);
    await h.exited;
    expect(alive(h.pid)).toBe(false);
  });
});
