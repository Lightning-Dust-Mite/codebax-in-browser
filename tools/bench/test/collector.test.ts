import { afterEach, describe, expect, it } from "vitest";
import { type Collector, startCollector } from "../src/collector.js";

let c: Collector | undefined;
afterEach(async () => {
  await c?.close();
  c = undefined;
});

const post = (port: number, q: string): Promise<Response> =>
  fetch(`http://127.0.0.1:${port}/ev?${q}`, { method: "POST" });

describe("collector", () => {
  it("binds an ephemeral loopback port and serves config", async () => {
    c = await startCollector({ handlers: {}, config: { a: 1 }, now: () => 0 });
    expect(c.port).toBeGreaterThan(0);
    expect(await (await fetch(`http://127.0.0.1:${c.port}/config`)).json()).toEqual({ a: 1 });
  });

  it("replies only after the handler has finished (sample-before-ack ordering)", async () => {
    const order: string[] = [];
    c = await startCollector({
      handlers: {
        cycle_start: async () => {
          await new Promise((r) => setTimeout(r, 60));
          order.push("sampled");
        },
      },
      config: {},
      now: () => 0,
    });
    const res = await post(c.port, "name=cycle_start&i=1");
    order.push("acked");
    expect(res.status).toBe(200);
    expect(order).toEqual(["sampled", "acked"]);
  });

  it("returns the handler's string as the reply body", async () => {
    c = await startCollector({ handlers: { ready: () => "yes" }, config: {}, now: () => 0 });
    expect(await (await post(c.port, "name=ready")).text()).toBe("yes");
  });

  it("answers HTTP 500 and records the error when a handler throws, so a lost sample is visible", async () => {
    c = await startCollector({
      handlers: {
        boom: () => {
          throw new Error("sample failed");
        },
      },
      config: {},
      now: () => 0,
    });
    const res = await post(c.port, "name=boom&i=3");
    expect(res.status).toBe(500);
    expect(c.handlerErrors).toHaveLength(1);
  });

  it("records events with cycle and params, and 404s other paths", async () => {
    c = await startCollector({ handlers: {}, config: {}, now: () => 5 });
    await post(c.port, "name=closed&i=2&how=done&close_ms=1");
    expect(c.events[0]).toMatchObject({ name: "closed", cycle: 2, params: { how: "done", close_ms: "1" } });
    expect((await fetch(`http://127.0.0.1:${c.port}/other`)).status).toBe(404);
  });

  it("can leave chatty events unrecorded", async () => {
    c = await startCollector({ handlers: {}, config: {}, now: () => 0, unrecorded: ["ready"] });
    await post(c.port, "name=ready");
    expect(c.events).toHaveLength(0);
  });
});
