// Process hygiene of the Chrome that tierATiming.mjs spawns (CIB-26): refuse to start on ports that are already bound, and end ONLY the
// Chrome this process spawned, by its exact PID, then prove it is gone. Pure helpers with injected effects; no browser here.
import net from "node:net";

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

/** Is `pid` a live process? Signal 0 only probes. */
export function pidAlive(pid, kill = process.kill.bind(process)) {
  try {
    kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === "EPERM";
  }
}

/**
 * End the process `pid` this process spawned, by that exact PID: `signal(pid, "SIGTERM")`, wait up to `graceMs` for it to go, then
 * `SIGKILL` the same PID, wait again. Never a process group, never a name match, never another PID. Throws when it is still alive at the
 * end, so a leaked Chrome is a failure, not a silent leftover. Resolves true when it had to be signalled, false when already gone.
 */
export async function terminateOwn(pid, { signal, alive, sleep, graceMs = 3000, stepMs = 100 }) {
  if (!Number.isInteger(pid) || pid <= 1) throw new Error(`refusing to signal pid ${pid}`);
  if (!alive(pid)) return false;
  const waitGone = async () => {
    for (let waited = 0; waited < graceMs && alive(pid); waited += stepMs) await sleep(stepMs);
    return !alive(pid);
  };
  signal(pid, "SIGTERM");
  if (await waitGone()) return true;
  signal(pid, "SIGKILL");
  if (await waitGone()) return true;
  throw new Error(`chrome pid ${pid} is still alive after SIGKILL`);
}
