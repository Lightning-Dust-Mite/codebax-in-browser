import { describe, expect, it } from "vitest";
import { FROM_SW, fakePort, key } from "../../tests/support/analyzerPort";
import { gatePort } from "./gatedPort";

describe("gatePort", () => {
  it("delivers nothing before ready, then everything in arrival order", async () => {
    const inner = fakePort();
    let open: () => void = () => undefined;
    const ready = new Promise<void>((r) => {
      open = r;
    });
    const seen: unknown[] = [];
    gatePort(inner, ready).subscribe((m) => void seen.push(m));
    inner.deliver("a", FROM_SW);
    inner.deliver("b", FROM_SW);
    await Promise.resolve();
    expect(seen).toEqual([]);
    open();
    await ready;
    await Promise.resolve();
    inner.deliver("c", FROM_SW);
    await Promise.resolve();
    await Promise.resolve();
    expect(seen).toEqual(["a", "b", "c"]);
  });

  it("still delivers when ready rejects: the receiver answers honestly instead of the request being lost", async () => {
    const inner = fakePort();
    const seen: unknown[] = [];
    gatePort(inner, Promise.reject(new Error("no libs"))).subscribe((m) => void seen.push(m));
    inner.deliver("a", FROM_SW);
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).toEqual(["a"]);
  });

  it("passes the sender through, forwards sends, and delivers nothing after unsubscribe", async () => {
    const inner = fakePort();
    const gated = gatePort(inner, Promise.resolve());
    const seen: unknown[] = [];
    const stop = gated.subscribe((m, s) => void seen.push([m, s]));
    inner.deliver("a", FROM_SW);
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).toEqual([["a", FROM_SW]]);
    inner.deliver("b", FROM_SW);
    stop();
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).toHaveLength(1);
    await gated.send({ x: key().sha });
    expect(inner.sent).toEqual([{ x: key().sha }]);
  });
});
