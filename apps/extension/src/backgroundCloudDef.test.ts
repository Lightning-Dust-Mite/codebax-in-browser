import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";

// The worker routes a `cloudDef` message only in a build with a Cloud origin (the bundler constant); a default build has no such branch.
type Listener = (m: unknown, s: unknown, send: (r?: unknown) => void) => boolean | undefined;
const ID = "ext-id";
const SHA = "a".repeat(40);
const PAGE = `https://github.com/o/r/blob/${SHA}/src/x.ts`;
const MESSAGE = { kind: "cloudDef", href: PAGE, observed: SHA, line: 3, col: 4 };

async function installed(pattern?: string): Promise<Listener> {
  let listener: Listener | undefined;
  if (pattern !== undefined) vi.stubGlobal("__CODEBAX_CLOUD_HOST_PATTERN__", pattern);
  vi.stubGlobal("defineBackground", (main: () => void) => main);
  vi.stubGlobal("browser", {
    tabs: { onRemoved: { addListener: () => undefined } },
    runtime: {
      id: ID,
      getURL: (p: string) => `chrome-extension://${ID}${p}`,
      onMessage: {
        addListener: (l: Listener): void => {
          listener = l;
        },
      },
    },
    permissions: { contains: async () => false },
  });
  const mod = (await import("../entrypoints/background")) as unknown as { default: () => void };
  mod.default();
  if (listener === undefined) throw new Error("no listener");
  return listener;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("cloudDef routing", () => {
  it("a default build does not know the message: it is a bad request, and no `cloud` reply exists", async () => {
    const send = vi.fn();
    const listener = await installed();
    listener(MESSAGE, { id: ID, url: PAGE, frameId: 0, tab: { id: 1 } }, send);
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ ok: false, reason: "bad-request" }));
  });

  it("a build with a Cloud origin answers it from the Cloud handler: a foreign sender is forbidden", async () => {
    const send = vi.fn();
    const listener = await installed("https://api.example.test/*");
    expect(listener(MESSAGE, { id: "other", url: PAGE, frameId: 0, tab: { id: 1 } }, send)).toBe(true);
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ ok: false, reason: "forbidden" }));
  });

  it("a build with a Cloud origin but Cloud off answers unindexed and asks nothing", async () => {
    const send = vi.fn();
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const listener = await installed("https://api.example.test/*");
    listener(MESSAGE, { id: ID, url: PAGE, frameId: 0, tab: { id: 1 } }, send);
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ ok: true, status: "unindexed" }));
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
