import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  chromeOffscreenApi,
  createOffscreenLifecycle,
  OFFSCREEN_JUSTIFICATION,
  type OffscreenApi,
} from "./offscreenLifecycle";

const URL_ = "chrome-extension://abcdefghijklmnopabcdefghijklmnop/offscreen.html";

type Fake = OffscreenApi & {
  exists: boolean;
  creates: number;
  closes: number;
  log: string[];
  failCreate: Error | null;
  delay: boolean;
};
function fakeApi(): Fake {
  const f: Fake = {
    exists: false,
    creates: 0,
    closes: 0,
    log: [],
    failCreate: null,
    delay: false,
    async hasDocument() {
      return f.exists;
    },
    async createDocument() {
      f.log.push("create:start");
      if (f.delay) await new Promise((r) => setTimeout(r, 5));
      if (f.failCreate !== null) throw f.failCreate;
      if (f.exists) throw new Error("Only a single offscreen document may be created");
      f.exists = true;
      f.creates++;
      f.log.push("create:end");
    },
    async closeDocument() {
      f.log.push("close");
      f.exists = false;
      f.closes++;
    },
  };
  return f;
}

let api: Fake;
beforeEach(() => {
  vi.useFakeTimers();
  api = fakeApi();
});
afterEach(() => {
  vi.useRealTimers();
});
const settle = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(20);
};

describe("offscreen lifecycle", () => {
  it("creates the document with reason WORKERS and a justification, reuses it, and closes it when the last lease ends", async () => {
    const spy = vi.spyOn(api, "createDocument");
    const lc = createOffscreenLifecycle({ api, url: URL_ });
    const a = await lc.acquire();
    const b = await lc.acquire();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith({ url: URL_, reasons: ["WORKERS"], justification: OFFSCREEN_JUSTIFICATION });
    expect(OFFSCREEN_JUSTIFICATION.length).toBeGreaterThan(20);
    expect(lc.active).toBe(2);
    a.release();
    await settle();
    expect(api.exists).toBe(true);
    b.release();
    await settle();
    expect(api.exists).toBe(false);
    expect(lc.active).toBe(0);
  });

  it("creates exactly one document for concurrent acquires", async () => {
    api.delay = true;
    const lc = createOffscreenLifecycle({ api, url: URL_ });
    const all = Promise.all(Array.from({ length: 6 }, () => lc.acquire()));
    await settle();
    const leases = await all;
    expect(api.creates).toBe(1);
    expect(lc.active).toBe(6);
    for (const l of leases) l.release();
    await settle();
    expect(api.closes).toBe(1);
  });

  describe("orphan document after a service-worker restart", () => {
    it("closes a document that exists at the first acquire, then creates a fresh one", async () => {
      api.exists = true; // survived the worker restart, maybe running an old job
      const lc = createOffscreenLifecycle({ api, url: URL_ });
      const a = await lc.acquire();
      expect(api.log).toEqual(["close", "create:start", "create:end"]);
      expect(api.closes).toBe(1);
      expect(api.creates).toBe(1);
      expect(lc.active).toBe(1);
      a.release();
    });

    it("does nothing extra when no document exists at the first acquire", async () => {
      const lc = createOffscreenLifecycle({ api, url: URL_ });
      await lc.acquire();
      expect(api.log).toEqual(["create:start", "create:end"]);
    });

    it("recovers only once per lifetime: a later acquire reuses the document it created", async () => {
      api.exists = true;
      const lc = createOffscreenLifecycle({ api, url: URL_ });
      await lc.acquire();
      await lc.acquire();
      expect(api.closes).toBe(1);
      expect(api.creates).toBe(1);
    });

    it("concurrent first acquires close the orphan once and create one document", async () => {
      api.exists = true;
      api.delay = true;
      const lc = createOffscreenLifecycle({ api, url: URL_ });
      const all = Promise.all(Array.from({ length: 4 }, () => lc.acquire()));
      await settle();
      await all;
      expect(api.closes).toBe(1);
      expect(api.creates).toBe(1);
      expect(lc.active).toBe(4);
    });

    it("a close that fails rejects the acquire (the orphan is not adopted) and the next acquire retries the recovery", async () => {
      api.exists = true;
      const lc = createOffscreenLifecycle({ api, url: URL_ });
      const realClose = api.closeDocument;
      api.closeDocument = async () => {
        throw new Error("cannot close");
      };
      await expect(lc.acquire()).rejects.toThrow("could not be closed");
      expect(lc.active).toBe(0);
      api.closeDocument = realClose;
      await expect(lc.acquire()).resolves.toBeDefined();
      expect(api.closes).toBe(1);
      expect(api.creates).toBe(1);
    });
  });

  it("keeps the document when a new acquire arrives while the last release is closing", async () => {
    const lc = createOffscreenLifecycle({ api, url: URL_ });
    const a = await lc.acquire();
    a.release();
    const b = lc.acquire(); // queued before the close step runs
    await settle();
    await b;
    expect(api.closes).toBe(0);
    expect(api.creates).toBe(1);
    expect(api.exists).toBe(true);
  });

  it("recreates after the document disappears (crash) at the next acquire", async () => {
    const lc = createOffscreenLifecycle({ api, url: URL_ });
    await lc.acquire();
    api.exists = false; // the renderer died
    await lc.acquire();
    expect(api.creates).toBe(2);
  });

  it("treats a create that loses a race with another creator as success, and a real failure as a failure", async () => {
    const lc = createOffscreenLifecycle({ api, url: URL_ });
    const original = api.createDocument;
    api.createDocument = async () => {
      api.exists = true;
      throw new Error("Only a single offscreen document may be created");
    };
    await expect(lc.acquire()).resolves.toBeDefined();
    api.exists = false;
    api.createDocument = async () => {
      throw new Error("no permission");
    };
    await expect(lc.acquire()).rejects.toThrow("no permission");
    expect(lc.active).toBe(1);
    api.createDocument = original;
    await expect(lc.acquire()).resolves.toBeDefined(); // a failed acquire does not wedge the chain
  });

  it("release is idempotent", async () => {
    const lc = createOffscreenLifecycle({ api, url: URL_ });
    const a = await lc.acquire();
    const b = await lc.acquire();
    a.release();
    a.release();
    a.release();
    await settle();
    expect(lc.active).toBe(1);
    expect(api.exists).toBe(true);
    b.release();
  });

  it("recycle closes now, invalidates old leases, and an old release cannot close a newer document", async () => {
    const lc = createOffscreenLifecycle({ api, url: URL_ });
    const old = await lc.acquire();
    await lc.recycle();
    expect(api.exists).toBe(false);
    expect(lc.active).toBe(0);
    const fresh = await lc.acquire();
    expect(api.creates).toBe(2);
    old.release();
    await settle();
    expect(api.exists).toBe(true);
    expect(lc.active).toBe(1);
    fresh.release();
    await settle();
    expect(api.exists).toBe(false);
  });

  it("recycle queued behind an acquire also closes that acquire's document", async () => {
    api.delay = true;
    const lc = createOffscreenLifecycle({ api, url: URL_ });
    const pending = lc.acquire();
    const recycled = lc.recycle();
    await settle();
    await pending;
    await recycled;
    expect(api.exists).toBe(false);
    expect(lc.active).toBe(0);
  });

  it("survives a close that fails", async () => {
    const lc = createOffscreenLifecycle({ api, url: URL_ });
    api.closeDocument = async () => {
      throw new Error("gone");
    };
    (await lc.acquire()).release();
    await settle();
    await expect(lc.acquire()).resolves.toBeDefined();
  });

  it("runs no timer and no polling: nothing is scheduled idle, in flight, or after close", async () => {
    const lc = createOffscreenLifecycle({ api, url: URL_ });
    expect(vi.getTimerCount()).toBe(0);
    const l = await lc.acquire();
    expect(vi.getTimerCount()).toBe(0);
    l.release();
    await settle();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(api.log).toEqual(["create:start", "create:end", "close"]);
  });

  it("maps to chrome.offscreen and chrome.runtime.getContexts", async () => {
    const calls: unknown[] = [];
    const api2 = chromeOffscreenApi({
      offscreen: {
        createDocument: async (o) => void calls.push(["create", o]),
        closeDocument: async () => void calls.push(["close"]),
      },
      runtime: {
        getContexts: async (f) => {
          calls.push(["ctx", f]);
          return [{}];
        },
      },
    });
    expect(await api2.hasDocument()).toBe(true);
    await api2.createDocument({ url: URL_, reasons: ["WORKERS"], justification: "j" });
    await api2.closeDocument();
    expect(calls).toEqual([
      ["ctx", { contextTypes: ["OFFSCREEN_DOCUMENT"] }],
      ["create", { url: URL_, reasons: ["WORKERS"], justification: "j" }],
      ["close"],
    ]);
  });
});
