import { describe, expect, it, vi } from "vitest";
import { FROM_OFFSCREEN, key, OFFSCREEN_URL, RUNTIME_ID } from "../../tests/support/analyzerPort";
import { fakeRuntime } from "../../tests/support/fakeRuntime";
import { createAnalyzerClient } from "./client";
import type { Lease, LeaseSource } from "./offscreenLifecycle";
import { wrap } from "./protocol";
import { createSwPort } from "./swPort";

const entries = [{ path: "src/a.ts", bytes: Uint8Array.from([1, 2, 3]) }];

/** A lease source whose document is "still being created" until the test opens it. */
function slowLease(): LeaseSource & { open(): void; released: number } {
  let open: () => void = () => undefined;
  const gate = new Promise<void>((r) => {
    open = r;
  });
  const src = {
    released: 0,
    open: () => open(),
    async acquire(): Promise<Lease> {
      await gate;
      return {
        release: () => {
          src.released++;
        },
      };
    },
  };
  return src;
}

describe("a cancel that arrives while the offscreen document is still being created (CIB-26)", () => {
  it("is acknowledged at once, forces no release, and the analyze payload is never sent", async () => {
    const rt = fakeRuntime();
    rt.failAfter(0); // no offscreen document yet: a send has no receiver
    const lease = slowLease();
    const forceRelease = vi.fn();
    const client = createAnalyzerClient({
      port: createSwPort({ runtime: rt, offscreen: lease }),
      runtimeId: RUNTIME_ID,
      offscreenUrl: OFFSCREEN_URL,
      forceRelease,
      newId: () => "req-00000001",
    });
    const analyzed = client.analyze({
      key: key(),
      language: "typescript",
      files: { kind: "bytes", entries },
      inputComplete: true,
    });
    await Promise.resolve();
    const outcome = await client.cancel(key());
    expect(await analyzed).toEqual({ status: "unavailable", reason: "cancelled" });
    expect(outcome).toBe("acked"); // nothing ever reached the offscreen side, so there is nothing left to acknowledge
    expect(forceRelease).not.toHaveBeenCalled();

    rt.failAfter(Number.POSITIVE_INFINITY); // the document now exists
    lease.open();
    await new Promise((r) => setTimeout(r, 0));
    expect(rt.sent).toEqual([]); // the cancelled job's files were not sent
    expect(lease.released).toBe(1); // and its lease was returned, so the document can close
  });

  it("still waits for the offscreen acknowledgement once the payload was sent", async () => {
    const rt = fakeRuntime();
    const lease = slowLease();
    lease.open();
    const client = createAnalyzerClient({
      port: createSwPort({ runtime: rt, offscreen: lease }),
      runtimeId: RUNTIME_ID,
      offscreenUrl: OFFSCREEN_URL,
      forceRelease: vi.fn(),
      newId: () => "req-00000001",
    });
    void client.analyze({ key: key(), language: "typescript", files: { kind: "bytes", entries }, inputComplete: true });
    await new Promise((r) => setTimeout(r, 0)); // the frames went out
    expect(rt.sent.length).toBeGreaterThan(0);
    const outcome = client.cancel(key());
    await new Promise((r) => setTimeout(r, 0));
    rt.deliver(wrap({ type: "cancel-ack", id: "req-00000001" }), FROM_OFFSCREEN);
    expect(await outcome).toBe("acked");
  });
});
