import assert from "node:assert/strict";
import net from "node:net";
import { test } from "node:test";
import { assertPortsFree, pidAlive, probePort, terminateOwn } from "./chromeGuard.mjs";

const listenOn = (host) =>
  new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen({ port: 0, host }, () => resolve(srv));
  });
const close = (srv) => new Promise((r) => srv.close(r));

test("probePort: a bound port is in-use, a released one is free (real sockets on loopback)", async () => {
  const srv = await listenOn("127.0.0.1");
  const { port } = srv.address();
  assert.equal(await probePort(port, "127.0.0.1"), "in-use");
  await close(srv);
  assert.equal(await probePort(port, "127.0.0.1"), "free");
});

test("assertPortsFree: an occupied port fails fast naming the port; free ports pass", async () => {
  const srv = await listenOn("127.0.0.1");
  const { port } = srv.address();
  await assert.rejects(
    assertPortsFree({ PORT: port }, { hosts: ["127.0.0.1"] }),
    (e) => /already bound/.test(e.message) && e.message.includes(`PORT ${port} (127.0.0.1)`),
  );
  await close(srv);
  await assertPortsFree({ PORT: port }, { hosts: ["127.0.0.1"] });
});

test("assertPortsFree: names every busy port, skips an address family that does not exist, refuses a non-port", async () => {
  const probe = async (port, host) =>
    host === "::1" ? "unavailable" : port === 9001 || port === 9002 ? "in-use" : "free";
  await assert.rejects(
    assertPortsFree({ PORT: 9001, TLS_PORT: 9002, OTHER: 9003 }, { probe, hosts: ["127.0.0.1", "::1"] }),
    (e) => e.message.includes("PORT 9001") && e.message.includes("TLS_PORT 9002") && !e.message.includes("OTHER"),
  );
  await assertPortsFree({ A: 9003 }, { probe, hosts: ["127.0.0.1", "::1"] });
  await assert.rejects(assertPortsFree({ PORT: Number.NaN }, { probe }), /not a valid port/);
  await assert.rejects(assertPortsFree({ PORT: 70000 }, { probe }), /not a valid port/);
});

// A fake process table: pids that are alive, the signals sent, and how each pid reacts to a signal.
const table = (alive, reacts) => {
  const sent = [];
  return {
    sent,
    alive: (pid) => alive.has(pid),
    signal: (pid, sig) => {
      sent.push([pid, sig]);
      if (reacts[sig]) alive.delete(pid);
    },
    sleep: async () => {},
  };
};

test("terminateOwn: signals only the exact pid, once with SIGTERM when it exits, and it is gone afterwards", async () => {
  const alive = new Set([4242, 4243, 1]);
  const t = table(alive, { SIGTERM: true });
  assert.equal(await terminateOwn(4242, t), true);
  assert.deepEqual(t.sent, [[4242, "SIGTERM"]]);
  assert.deepEqual([...alive].sort(), [1, 4243], "another process (4243) and init are untouched");
  assert.equal(t.alive(4242), false);
});

test("terminateOwn: escalates to SIGKILL on the same pid when SIGTERM is ignored, and throws if it is still alive", async () => {
  const stubborn = table(new Set([4242, 4243]), { SIGKILL: true });
  assert.equal(await terminateOwn(4242, { ...stubborn, graceMs: 300, stepMs: 100 }), true);
  assert.deepEqual(stubborn.sent, [
    [4242, "SIGTERM"],
    [4242, "SIGKILL"],
  ]);
  assert.equal(stubborn.alive(4243), true);
  const immortal = table(new Set([4242]), {});
  await assert.rejects(terminateOwn(4242, { ...immortal, graceMs: 200, stepMs: 100 }), /still alive after SIGKILL/);
});

test("terminateOwn: an already-gone pid is not signalled; pid 0, 1, negatives and non-integers are refused", async () => {
  const t = table(new Set(), { SIGTERM: true });
  assert.equal(await terminateOwn(4242, t), false);
  assert.deepEqual(t.sent, []);
  for (const bad of [0, 1, -4242, 1.5, Number.NaN, undefined, null, "4242"])
    await assert.rejects(terminateOwn(bad, t), /refusing to signal/, String(bad));
  assert.deepEqual(t.sent, []);
});

test("pidAlive: this process is alive; a pid whose signal 0 throws ESRCH is not; EPERM counts as alive", () => {
  assert.equal(pidAlive(process.pid), true);
  const kill = (code) => () => {
    throw Object.assign(new Error(code), { code });
  };
  assert.equal(pidAlive(999999, kill("ESRCH")), false);
  assert.equal(pidAlive(999999, kill("EPERM")), true);
});

test("probePort: EADDRINUSE and EACCES are in-use; any other bind error (no such address family) is unavailable", async () => {
  const failing = (code) => () => {
    const handlers = {};
    return {
      once: (ev, fn) => {
        handlers[ev] = fn;
      },
      listen: () => queueMicrotask(() => handlers.error(Object.assign(new Error(code), { code }))),
      close: () => {},
    };
  };
  assert.equal(await probePort(9, "127.0.0.1", { listen: failing("EADDRINUSE") }), "in-use");
  assert.equal(await probePort(9, "127.0.0.1", { listen: failing("EACCES") }), "in-use");
  assert.equal(await probePort(9, "::1", { listen: failing("EADDRNOTAVAIL") }), "unavailable");
});
