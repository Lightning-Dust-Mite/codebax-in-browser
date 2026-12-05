import { describe, expect, it, vi } from "vitest";
import { HANDLE_VERSION, parseCoreHandle } from "./handle";

const good = () => ({
  v: HANDLE_VERSION,
  send: vi.fn(async (_m?: unknown): Promise<unknown> => ({ ok: true })),
  readHint: vi.fn(() => null),
  readRoute: vi.fn(() => null),
  session: { subscribe: vi.fn(() => () => {}) },
  navigate: vi.fn(() => true),
  showStale: vi.fn(),
});

describe("core handle validator", () => {
  it("accepts the exact contract and forwards calls to the published members", async () => {
    const raw = good();
    const h = parseCoreHandle(raw);
    expect(h).not.toBeNull();
    await h?.send({ kind: "indexStatus", jobId: "x" });
    h?.showStale();
    expect(raw.send).toHaveBeenCalledTimes(1);
    expect(raw.showStale).toHaveBeenCalledTimes(1);
  });

  it("negative control: a version mismatch is null (no-op), older and newer alike", () => {
    expect(parseCoreHandle({ ...good(), v: HANDLE_VERSION + 1 })).toBeNull();
    expect(parseCoreHandle({ ...good(), v: HANDLE_VERSION - 1 })).toBeNull();
    expect(parseCoreHandle({ ...good(), v: String(HANDLE_VERSION) })).toBeNull();
  });

  it.each(["send", "readHint", "readRoute", "navigate", "showStale", "session"])(
    "negative control: missing or mistyped %s is null",
    (k) => {
      const missing: Record<string, unknown> = good();
      delete missing[k];
      expect(parseCoreHandle(missing)).toBeNull();
      expect(parseCoreHandle({ ...good(), [k]: 1 })).toBeNull();
    },
  );

  it("negative control: a session without a subscribe function is null", () => {
    expect(parseCoreHandle({ ...good(), session: {} })).toBeNull();
    expect(parseCoreHandle({ ...good(), session: null })).toBeNull();
  });

  it.each([null, undefined, 1, "h", () => {}])("negative control: non-object %s is null", (x) => {
    expect(parseCoreHandle(x)).toBeNull();
  });

  it("negative control: a throwing getter is null, never an exception", () => {
    const evil = {
      get v() {
        throw new Error("x");
      },
    };
    expect(parseCoreHandle(evil)).toBeNull();
  });

  it("reads each member once: a later swap of the published object changes nothing", async () => {
    const raw = good();
    const h = parseCoreHandle(raw);
    const original = raw.send;
    raw.send = vi.fn(async (_m?: unknown): Promise<unknown> => "swapped");
    await h?.send({ kind: "indexStatus", jobId: "x" });
    expect(original).toHaveBeenCalledTimes(1);
    expect(raw.send).not.toHaveBeenCalled();
    expect(Object.isFrozen(h)).toBe(true);
  });

  it("negative control: a getter or Proxy that answers differently on a second read changes nothing", async () => {
    const real = good();
    let sendReads = 0;
    const counts = new Map<string, number>();
    const proxy = new Proxy(real as Record<string, unknown>, {
      get(target, key) {
        counts.set(String(key), (counts.get(String(key)) ?? 0) + 1);
        if (key === "send") {
          sendReads += 1;
          return sendReads === 1 ? target.send : "not a function";
        }
        return target[String(key)];
      },
    });
    const h = parseCoreHandle(proxy);
    expect(h).not.toBeNull();
    await h?.send({ kind: "indexStatus", jobId: "x" });
    expect(real.send).toHaveBeenCalledTimes(1);
    for (const n of counts.values()) expect(n).toBe(1); // every member, the session included, is read exactly once
  });
});
