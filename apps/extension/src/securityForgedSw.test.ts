import { afterEach, describe, expect, it, vi } from "vitest";
import { FROM_OFFSCREEN, FROM_SW, RUNTIME_ID } from "../tests/support/analyzerPort";
import { validateSender } from "./messages";

// CIB-32: forged-message coverage for the service-worker context, driven through the REAL background listener so a sender check
// that is missing from any one route (shard, usages, index start, status, cancel, defShard) shows up as a failure here. Every forged
// sender must be answered `forbidden` and must reach neither the network nor the store.

type Sender = Record<string, unknown>;
type Listener = (m: unknown, s: unknown, send: (r?: unknown) => void) => boolean | undefined;

const PAGE = "https://github.com/o/r/blob/main/src/x.ts";
const SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const JOB = "00000000-0000-4000-8000-000000000001";
const GOOD: Sender = { id: RUNTIME_ID, url: PAGE, frameId: 0, tab: { id: 1 } };

// Each route's own well-formed request for PAGE, so only the sender is wrong.
const ROUTES: [string, unknown][] = [
  ["defShard", { kind: "defShard", href: PAGE }],
  ["shard", { kind: "shard", href: PAGE, observed: SHA }],
  ["usages", { kind: "usages", href: PAGE, observed: SHA, path: "src/x.ts", line: 1, start: 0, page: 0 }],
  ["index", { kind: "index", href: PAGE }],
  ["indexStatus", { kind: "indexStatus", jobId: JOB }],
  ["indexCancel", { kind: "indexCancel", jobId: JOB }],
];

const FORGED: [string, Sender][] = [
  ["another extension", { ...GOOD, id: "p".repeat(32) }],
  ["no extension id", { url: PAGE, frameId: 0, tab: { id: 1 } }],
  ["a subframe", { ...GOOD, frameId: 2 }],
  ["no frame id", { id: RUNTIME_ID, url: PAGE, tab: { id: 1 } }],
  ["no tab (an extension page)", { id: RUNTIME_ID, url: PAGE, frameId: 0 }],
  ["our own offscreen document", FROM_OFFSCREEN as Sender],
  ["our own service worker", FROM_SW as Sender],
  ["a page on another origin", { ...GOOD, url: "https://evil.example/o/r/blob/main/src/x.ts" }],
  ["a lookalike github host", { ...GOOD, url: "https://github.com.evil.example/o/r/blob/main/src/x.ts" }],
  ["another github page than the request names", { ...GOOD, url: "https://github.com/o/r/blob/main/src/other.ts" }],
];

let fetched = 0;
let touched: string[] = [];

async function installed(): Promise<Listener> {
  let listener: Listener | undefined;
  fetched = 0;
  touched = [];
  vi.stubGlobal("defineBackground", (main: () => void) => main);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      fetched++;
      return Promise.reject(new Error("no network in this test"));
    }),
  );
  // Any property of `browser`, `browser.runtime` or `browser.tabs` the background reads that this test does not model is recorded.
  const watch = <T extends object>(name: string, target: T): T =>
    new Proxy(target, {
      get(t, p, r) {
        if (!(p in t)) touched.push(`${name}.${String(p)}`);
        return Reflect.get(t, p, r);
      },
    });
  const noop = { addListener: () => undefined };
  vi.stubGlobal(
    "browser",
    watch("browser", {
      tabs: watch("tabs", { onRemoved: noop }),
      runtime: watch("runtime", {
        id: RUNTIME_ID,
        // Read only by the Options job branch (CIB-227), and only when such a message arrives.
        getURL: (path: string): string => `chrome-extension://${RUNTIME_ID}${path}`,
        onMessage: {
          addListener: (l: Listener): void => {
            listener = l;
          },
        },
      }),
    }),
  );
  const mod = (await import("../entrypoints/background")) as unknown as { default: () => void };
  mod.default();
  if (listener === undefined) throw new Error("background registered no onMessage listener");
  return listener;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("service worker: every route refuses a forged sender before any network or store work", () => {
  for (const [route, message] of ROUTES) {
    // Status and cancel name a job, not a page: any of our own top-frame github.com pages may ask (the job is bound to its tab).
    const named =
      route === "indexStatus" || route === "indexCancel"
        ? FORGED.filter(([n]) => !n.startsWith("another github page"))
        : FORGED;
    it.each(named)(`${route}: ignores a request from %s`, async (_n, sender) => {
      const listener = await installed();
      const send = vi.fn();
      expect(listener(message, sender, send)).toBe(true);
      await vi.waitFor(() => expect(send).toHaveBeenCalled());
      await new Promise((r) => setTimeout(r, 0)); // a second, late reply would land here
      expect(send).toHaveBeenCalledTimes(1);
      const reply = send.mock.calls[0]?.[0] as { ok?: unknown; reason?: unknown; data?: unknown };
      expect(reply.ok).toBe(false);
      expect(reply.reason).toBe("forbidden");
      expect(reply).not.toHaveProperty("data");
      expect(fetched).toBe(0);
    });
  }

  it("a request the service worker itself would accept is the control: the same message with the right sender is not forbidden", async () => {
    const listener = await installed();
    const send = vi.fn();
    listener({ kind: "indexStatus", jobId: JOB }, GOOD, send);
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    expect(((send.mock.calls[0]?.[0] ?? {}) as { reason?: unknown }).reason).not.toBe("forbidden");
  });

  it("status and cancel from another tab than the job's: unknown / not-running, one reply, no data, no network", async () => {
    // The cross-tab case against a RUNNING job is in sw/indexJobs.test.ts ("index: tab scope"); here the real listener is asked by a
    // tab that owns no job, which is what a forged tab id looks like to the registry.
    const listener = await installed();
    const other: Sender = { ...GOOD, tab: { id: 2 } };
    const status = vi.fn();
    listener({ kind: "indexStatus", jobId: JOB }, other, status);
    const cancel = vi.fn();
    listener({ kind: "indexCancel", jobId: JOB }, other, cancel);
    await vi.waitFor(() => expect(status).toHaveBeenCalled());
    await vi.waitFor(() => expect(cancel).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(status.mock.calls).toEqual([[{ ok: true, status: "unknown", jobId: JOB }]]);
    expect(cancel.mock.calls).toEqual([[{ ok: true, status: "cancel", jobId: JOB, outcome: "not-running" }]]);
    expect(fetched).toBe(0);
  });

  it.each([
    ["an unknown kind", { kind: "exfiltrate", href: PAGE }],
    ["a kind that only the analyzer uses", { kind: "analyze", href: PAGE }],
    ["a bare string", "defShard"],
    ["null", null],
    ["an array", [{ kind: "shard", href: PAGE }]],
  ])(
    "%s from a forged sender is answered bad-request or not at all, never with data, and does no network",
    async (_n, message) => {
      const listener = await installed();
      for (const [, sender] of FORGED) {
        const send = vi.fn();
        listener(message, sender, send);
        await Promise.resolve();
        await vi.waitFor(() => expect(send.mock.calls.length <= 1).toBe(true));
        for (const [reply] of send.mock.calls)
          expect(reply).toEqual({ ok: false, reason: expect.stringMatching(/^(bad-request|forbidden)$/) });
      }
      expect(fetched).toBe(0);
    },
  );

  // CIB-227: the Options page's job channel is routed before the index branch, so every forged sender gets `forbidden` (not the
  // `bad-request` an unrouted unknown kind would get) and the registry is not consulted.
  const OPTIONS_URL = `chrome-extension://${RUNTIME_ID}/options.html`;
  const OPTIONS_MESSAGES: [string, unknown][] = [
    ["optionsJob", { kind: "optionsJob", v: 1 }],
    ["optionsJobCancel", { kind: "optionsJobCancel", v: 1 }],
  ];
  const OPTIONS_FORGED: [string, Sender][] = [
    ...FORGED,
    ["our content script on a github.com page (with a tab)", GOOD],
    ["another extension's options page", { id: "p".repeat(32), url: OPTIONS_URL, frameId: 0 }],
    ["the options url with a query", { id: RUNTIME_ID, url: `${OPTIONS_URL}?x=1`, frameId: 0 }],
    ["the options page in a subframe", { id: RUNTIME_ID, url: OPTIONS_URL, frameId: 1 }],
    ["a web page at the same path", { id: RUNTIME_ID, url: "https://example.com/options.html", frameId: 0 }],
  ];
  for (const [route, message] of OPTIONS_MESSAGES)
    it.each(OPTIONS_FORGED)(`${route}: answers %s forbidden, once, with nothing else`, async (_n, sender) => {
      const listener = await installed();
      const send = vi.fn();
      expect(listener(message, sender, send)).toBe(true);
      await vi.waitFor(() => expect(send).toHaveBeenCalled());
      await new Promise((r) => setTimeout(r, 0));
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0]?.[0]).toEqual({ ok: false, reason: "forbidden" });
      expect(fetched).toBe(0);
    });

  it("the options page itself is the control: read and cancel are answered, with or without a tab, one reply each", async () => {
    for (const sender of [
      { id: RUNTIME_ID, url: OPTIONS_URL, frameId: 0 },
      { id: RUNTIME_ID, url: `${OPTIONS_URL}#top`, frameId: 0, tab: { id: 9 } },
    ]) {
      const listener = await installed();
      const read = vi.fn();
      expect(listener({ kind: "optionsJob", v: 1 }, sender, read)).toBe(true);
      await vi.waitFor(() => expect(read).toHaveBeenCalled());
      expect(read.mock.calls[0]?.[0]).toEqual({ ok: true, v: 1, job: null });
      const cancel = vi.fn();
      expect(listener({ kind: "optionsJobCancel", v: 1 }, sender, cancel)).toBe(true);
      await vi.waitFor(() => expect(cancel).toHaveBeenCalled());
      expect(cancel.mock.calls[0]?.[0]).toEqual({ ok: true, v: 1, outcome: "not-running" });
    }
  });

  it("registers no external, connect or other listener: only the one onMessage and tabs.onRemoved are touched", async () => {
    await installed();
    // `onMessageExternal`, `onConnect`, `onConnectExternal`, `onUserScriptMessage`, `webRequest`, `scripting`... would all show up here.
    // `browser.offscreen` is the analyzer host's feature detection (a read, nothing is created until an analysis is asked for).
    expect(touched.filter((t) => !/^(runtime|tabs|browser)\.(onRemoved|onMessage|id|offscreen)$/.test(t))).toEqual([]);
  });
});

describe("validateSender: origin forgeries that share a URL with the request", () => {
  const sender = (url: string): Sender => ({ id: RUNTIME_ID, url, frameId: 0, tab: { id: 1 } });
  it.each([
    ["a downgraded scheme", "http://github.com/o/r/blob/main/src/x.ts"],
    ["a sibling subdomain", "https://gist.github.com/o/r/blob/main/src/x.ts"],
    ["a lookalike suffix host", "https://github.com.evil.example/o/r/blob/main/src/x.ts"],
    ["userinfo in front of the host", "https://github.com:x@evil.example/o/r/blob/main/src/x.ts"],
    ["a file URL", "file:///o/r/blob/main/src/x.ts"],
    ["an extension page URL", `chrome-extension://${RUNTIME_ID}/o/r/blob/main/src/x.ts`],
    ["a data URL", "data:text/html,<script>1</script>"],
  ])("rejects %s even when the request names the same URL", (_n, url) => {
    expect(validateSender(sender(url) as never, RUNTIME_ID, url)).toBe(false);
  });
});
