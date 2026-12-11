// Process hygiene of the Chrome that tierATiming.mjs spawns (CIB-26): refuse to start on ports that are already bound, and end ONLY the
// Chrome this process spawned, by its exact PID, then prove it is gone. Pure helpers with injected effects; no browser here.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

/** The loopback addresses Chrome and the fixture server bind: an orphan on either one makes the next bind fail. */
export const LOOPBACK_HOSTS = ["127.0.0.1", "::1"];

/** Try to listen on `port` at `host`; resolves "free", "in-use", or "unavailable" (that address family does not exist here). */
export function probePort(port, host, { listen = net.createServer } = {}) {
  return new Promise((resolve) => {
    const srv = listen();
    srv.once("error", (e) => resolve(e?.code === "EADDRINUSE" || e?.code === "EACCES" ? "in-use" : "unavailable"));
    srv.listen({ port, host, exclusive: true }, () => srv.close(() => resolve("free")));
  });
}

/**
 * Refuse to go on when any of `ports` is already bound on any loopback address (lsof-free: it tries to bind). Throws one Error naming
 * every busy port. A host that does not exist on this machine (no IPv6) is skipped.
 */
export async function assertPortsFree(ports, { probe = probePort, hosts = LOOPBACK_HOSTS } = {}) {
  const busy = [];
  for (const [name, port] of Object.entries(ports)) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`${name} is not a valid port: ${port}`);
    for (const host of hosts) if ((await probe(port, host)) === "in-use") busy.push(`${name} ${port} (${host})`);
  }
  if (busy.length > 0)
    throw new Error(
      `port already bound, refusing to start (an orphaned Chrome or another job's server?): ${busy.join(", ")}`,
    );
}

/** Is the spawned child still running? Node's own handle state: false once it exited or was signalled to death. */
export const childRunning = (child) => child.exitCode === null && child.signalCode === null;

/**
 * `ps -o lstart=,command= -p <pid>` stdout, always in the C locale: `parsePs` reads the C format ("Thu Dec 11 02:54:40 2026"), while a
 * localized `ps` (LANG=en_AU.UTF-8 on macOS prints "Fri 11 Dec 03:57:03 2026") would never parse and `isOwn` would be false for our own
 * Chrome. `exec` is injectable for tests.
 */
export function readPs(pid, exec = execFileSync) {
  return exec("ps", ["-o", "lstart=,command=", "-p", String(pid)], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C" },
  });
}

/**
 * Parse `ps -o lstart=,command= -p <pid>` output ("Thu Dec 11 02:54:40 2026 /path/chrome --flag ...") into its start time and command line,
 * or null when it does not have that shape (no such process).
 */
export function parsePs(text) {
  const m = /^\s*(\w{3} \w{3}\s+\d{1,2} \d{2}:\d{2}:\d{2} \d{4})\s+(.+?)\s*$/s.exec(String(text));
  if (m === null) return null;
  const startedMs = Date.parse(m[1]);
  return Number.isFinite(startedMs) ? { startedMs, command: m[2] } : null;
}

/**
 * Is `pid` still the Chrome this process spawned? Read-only: `ps` (injected, returns its stdout) must show a command line that carries the
 * spawn's own `--user-data-dir=<profile>` and a start time not before the spawn (ps resolves whole seconds, hence the 2 s slack). A reused
 * PID (some other command, or one started before the spawn) is false, as is any ps failure.
 */
export function pidIsSpawnedChrome(pid, { profile, spawnedAtMs }, ps) {
  let info = null;
  try {
    info = parsePs(ps(pid));
  } catch {
    return false;
  }
  if (info === null) return false;
  return info.command.includes(`--user-data-dir=${profile}`) && info.startedMs >= spawnedAtMs - 2000;
}

/**
 * End the Chrome this process spawned, through its ChildProcess handle (never `process.kill(pid)`): nothing is signalled once the child has
 * exited (a reused PID is none of our business). SIGTERM first; if it is still running after `graceMs`, SIGKILL only when `isOwn()` (the
 * identity check above) still holds, else refuse. Throws when the child is still running at the end, so a leaked Chrome is a failure.
 * Resolves true when it signalled, false when the child had already exited.
 */
export async function terminateOwn(child, { isOwn, sleep, graceMs = 3000, stepMs = 100 }) {
  if (!Number.isInteger(child?.pid) || child.pid <= 1) throw new Error(`refusing to signal pid ${child?.pid}`);
  if (!childRunning(child)) return false;
  const waitGone = async () => {
    for (let waited = 0; waited < graceMs && childRunning(child); waited += stepMs) await sleep(stepMs);
    return !childRunning(child);
  };
  child.kill("SIGTERM");
  if (await waitGone()) return true;
  if (!isOwn())
    throw new Error(`pid ${child.pid} no longer looks like the Chrome this process spawned; not escalating to SIGKILL`);
  child.kill("SIGKILL");
  if (await waitGone()) return true;
  throw new Error(`chrome pid ${child.pid} is still running after SIGKILL`);
}

/** The synchronous last resort at process exit: SIGKILL through the handle, only while the child runs and is verifiably ours. */
export function killOnExit(child, isOwn) {
  if (Number.isInteger(child?.pid) && child.pid > 1 && childRunning(child) && isOwn()) child.kill("SIGKILL");
}

export const PROFILE_PREFIX = "cbx-chrome-profile-";

/**
 * Remove the temp Chrome profile this process created. Refuses anything that is not a direct child of the OS temp dir named
 * `cbx-chrome-profile-*` (never a founder-test or other profile). Best effort: returns true when the directory is gone afterwards.
 * `rm` and `tmp` are injectable for tests.
 */
export function removeOwnProfile(profile, { rm = fs.rmSync, tmp = os.tmpdir() } = {}) {
  if (typeof profile !== "string" || profile === "") return false;
  const resolved = path.resolve(profile);
  const parent = path.resolve(tmp);
  const realParent = (() => {
    try {
      return fs.realpathSync(parent);
    } catch {
      return parent;
    }
  })();
  const dirOk = (d) => d === parent || d === realParent;
  if (!dirOk(path.dirname(resolved)) || !path.basename(resolved).startsWith(PROFILE_PREFIX)) return false;
  try {
    rm(resolved, { recursive: true, force: true, maxRetries: 3 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Wire the last-resort cleanup of a spawned Chrome onto `proc` (the process): on "exit" SIGKILL the child (only while it is verifiably ours)
 * and remove its profile; on SIGINT/SIGTERM call `onSignal(name)` so the caller can run its orderly shutdown (a registered handler stops
 * Node's default exit, so the caller MUST end the process). Returns a function that removes the listeners.
 */
export function installReaper(proc, { child, isOwn, profile, onSignal, rm }) {
  const onExit = () => {
    killOnExit(child, isOwn);
    removeOwnProfile(profile, rm === undefined ? undefined : { rm });
  };
  const signals = ["SIGINT", "SIGTERM"];
  const handlers = signals.map((name) => [name, () => onSignal(name)]);
  proc.on("exit", onExit);
  for (const [name, h] of handlers) proc.on(name, h);
  return () => {
    proc.removeListener("exit", onExit);
    for (const [name, h] of handlers) proc.removeListener(name, h);
  };
}
