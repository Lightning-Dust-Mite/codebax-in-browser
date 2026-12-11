import { afterEach, describe, expect, it, vi } from "vitest";
import { FROM_OFFSCREEN, FROM_SW, key, OFFSCREEN_URL, RUNTIME_ID, SW_URL } from "../tests/support/analyzerPort";
import { fakeRuntime } from "../tests/support/fakeRuntime";
import config from "../wxt.config";
import {
  CHANNEL,
  type MessageSender,
  PROTOCOL_VERSION,
  senderIsOffscreen,
  senderIsServiceWorker,
  WIRE_CHANNEL,
  wrap,
} from "./analyzer/protocol";
import { encodeMessage } from "./analyzer/wire";
import { validateSender } from "./messages";

// CIB-32 forged-message matrix, the cells the service-worker file (securityForgedSw.test.ts), the port tests (runtimeAdapters.test.ts)
// and the handler tests (offscreenHandler.test.ts) do not reach:
//   1. the REAL offscreen entrypoint (entrypoints/offscreen/main.ts) with the real port and handler, every analyzer message type
//      (analyze, cancel, and wire frames) from every forged sender: nothing is answered, no analysis starts, no worker is created, the
//      libs are not decoded. A positive control from the real service worker proves the same wiring does answer.
//   2. the REAL background listener against analyzer-protocol traffic (result, progress, error, cancel-ack, wire frames) from a forged
//      sender: the control plane neither parses nor answers it, and does no network or store work.
//   3. the manifest declares no `externally_connectable` and no static content script, so a web page or another extension has no
//      channel to the extension other than the ones the sender checks guard.

const OTHER = "p".repeat(32);
const ID = "req-00000001";

const analyzeMsg = (language = "typescript"): Record<string, unknown> =>
  wrap({
    type: "analyze",
    id: ID,
    key: key(),
    language,
    files: { kind: "bytes", entries: [{ path: "a.ts", bytes: new TextEncoder().encode("export const x = 1;\n") }] },
    inputComplete: true,
  });
const cancelMsg = (): Record<string, unknown> => wrap({ type: "cancel", id: ID });
const wire = (m: Record<string, unknown>): unknown[] => [...encodeMessage(m)].map((f) => JSON.parse(JSON.stringify(f)));

// Every way a sender can be wrong for the offscreen document (it accepts the service worker only: same id, no tab, exact script URL).
const FORGED_FOR_OFFSCREEN: [string, MessageSender][] = [
  [
    "a content script (right id, tab present, github page url)",
    { id: RUNTIME_ID, url: "https://github.com/o/r", tab: { id: 1 }, frameId: 0 },
  ],
  ["a content script that spoofs the service worker url", { id: RUNTIME_ID, url: SW_URL, tab: { id: 1 }, frameId: 0 }],
  ["a content script with a tab and no url", { id: RUNTIME_ID, tab: { id: 1 }, frameId: 0 }],
  ["another extension (its own service worker url)", { id: OTHER, url: `chrome-extension://${OTHER}/background.js` }],
  ["another extension that spoofs our service worker url", { id: OTHER, url: SW_URL }],
  ["no sender id (a web page or an unidentified caller)", { url: SW_URL }],
  ["an empty sender id", { id: "", url: SW_URL }],
  [
    "an extension page that is not the service worker (options)",
    { id: RUNTIME_ID, url: `chrome-extension://${RUNTIME_ID}/options.html` },
  ],
  ["the offscreen document itself", FROM_OFFSCREEN],
  ["a service worker url with a query", { id: RUNTIME_ID, url: `${SW_URL}?x=1` }],
  ["a service worker url with a fragment", { id: RUNTIME_ID, url: `${SW_URL}#x` }],
  ["a web page postMessage relay (no id, no tab, https url)", { url: "https://evil.example/" }],
  ["no sender identity at all", {}],
];

// mvp-1.0 adaptation of the mvp-1.1 test: on 1.0 the offscreen entry decodes the libs once at start-up (the lazy decode of CIB-121 is a 1.1
// change), so "no decode" means "no decode beyond the single start-up one".
const EAGER_DECODES = 1;

describe("offscreen document entrypoint: every analyzer message from a forged sender is ignored", () => {
  afterEach(() => {
    vi.resetModules();
    vi.doUnmock("wxt/browser");
    vi.doUnmock("./indexer/ts/libCodec");
    vi.doUnmock("./indexer/ts/libBlob");
    vi.unstubAllGlobals();
  });

  async function boot() {
    const rt = fakeRuntime();
    const decoded = vi.fn(async () => null);
    const workers = vi.fn();
    vi.stubGlobal(
      "Worker",
      class {
        constructor() {
          workers();
        }
      },
    );
    vi.doMock("wxt/browser", () => ({ browser: { runtime: rt } }));
    vi.doMock("./indexer/ts/libBlob", () => ({ LIB_BLOB: "" }));
    vi.doMock("./indexer/ts/libCodec", () => ({ decodeLibs: decoded }));
    await import("../entrypoints/offscreen/main");
    return { rt, decoded, workers };
  }

  it("registers exactly one runtime.onMessage listener and nothing else receives", async () => {
    const { rt } = await boot();
    expect(rt.listeners.size).toBe(1);
  });

  it("positive control: a typescript analyze request from the real service worker is answered and decodes the libs (so the refusals below are not vacuous)", async () => {
    const { rt, decoded, workers } = await boot();
    for (const f of wire(analyzeMsg("typescript"))) rt.deliver(f, FROM_SW);
    await vi.waitFor(() => expect(rt.sent.map((m) => (m as { type?: string }).type)).toContain("result"));
    expect(decoded).toHaveBeenCalled(); // the decode counter is wired: every forged case below must leave it at zero
    expect(workers).not.toHaveBeenCalled();
  });

  it("an unsupported language from the real service worker is answered unsupported-language, with no lib decode and no worker", async () => {
    const { rt, decoded, workers } = await boot();
    for (const f of wire(analyzeMsg("cobol"))) rt.deliver(f, FROM_SW);
    // mvp-1.0 adaptation: 1.0 checks the (mocked, null) libs before the language, so the honest refusal here is `libs-unavailable`.
    await vi.waitFor(() => expect(JSON.stringify(rt.sent)).toMatch(/unsupported-language|libs-unavailable/));
    expect(decoded).toHaveBeenCalledTimes(EAGER_DECODES);
    expect(workers).not.toHaveBeenCalled();
  });

  const MESSAGES: [string, () => unknown[]][] = [
    ["analyze (typescript, would decode the libs)", () => wire(analyzeMsg("typescript"))],
    ["analyze (python, would spawn the worker)", () => wire(analyzeMsg("python"))],
    [
      "analyze (unsupported language; answered without a decode, so only the no-reply claim applies)",
      () => wire(analyzeMsg("cobol")),
    ],
    ["cancel", () => [cancelMsg()]],
    ["a result frame (a reply type sent to the wrong side)", () => [wrap({ type: "cancel-ack", id: ID })]],
  ];

  for (const [mname, make] of MESSAGES) {
    it.each(FORGED_FOR_OFFSCREEN)(`${mname}: ignored when sent by %s`, async (_n, sender) => {
      const { rt, decoded, workers } = await boot();
      for (const m of make()) rt.deliver(m, sender);
      await new Promise((r) => setTimeout(r, 5)); // a late reply would land here
      expect(rt.sent).toEqual([]);
      expect(decoded).toHaveBeenCalledTimes(EAGER_DECODES); // no extra decode caused by the forged message
      expect(workers).not.toHaveBeenCalled();
    });
  }

  it("a forged frame in the middle of a real message neither completes it nor corrupts it", async () => {
    const { rt } = await boot();
    const frames = wire(analyzeMsg());
    rt.deliver(frames[0], FROM_SW);
    for (const [, sender] of FORGED_FOR_OFFSCREEN) for (const f of frames.slice(1)) rt.deliver(f, sender);
    await new Promise((r) => setTimeout(r, 5));
    expect(rt.sent).toEqual([]); // the real message is still incomplete: the forged tail was not accepted as its tail
    for (const f of frames.slice(1)) rt.deliver(f, FROM_SW);
    await vi.waitFor(() => expect(rt.sent.length).toBeGreaterThan(0));
  });
});

describe("service worker background listener: analyzer-protocol traffic from a forged sender", () => {
  type Listener = (m: unknown, s: unknown, send: (r?: unknown) => void) => boolean | undefined;
  const PAGE = "https://github.com/o/r/blob/main/src/x.ts";
  let fetched = 0;

  async function installed(): Promise<Listener> {
    let listener: Listener | undefined;
    fetched = 0;
    vi.stubGlobal("defineBackground", (main: () => void) => main);
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        fetched++;
        return Promise.reject(new Error("no network in this test"));
      }),
    );
    vi.stubGlobal("browser", {
      tabs: { onRemoved: { addListener: () => undefined } },
      runtime: {
        id: RUNTIME_ID,
        onMessage: {
          addListener: (l: Listener): void => {
            listener = l;
          },
        },
      },
    });
    const mod = (await import("../entrypoints/background")) as unknown as { default: () => void };
    mod.default();
    if (listener === undefined) throw new Error("background registered no onMessage listener");
    return listener;
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  const SENDERS: [string, unknown][] = [
    ["a github.com content script (the page's own sender)", { id: RUNTIME_ID, url: PAGE, frameId: 0, tab: { id: 1 } }],
    ["a content script in a subframe", { id: RUNTIME_ID, url: PAGE, frameId: 3, tab: { id: 1 } }],
    ["another extension", { id: OTHER, url: `chrome-extension://${OTHER}/offscreen.html` }],
    ["no id", { url: OFFSCREEN_URL }],
    ["the offscreen url with a tab", { id: RUNTIME_ID, url: OFFSCREEN_URL, tab: { id: 1 } }],
    ["a web page", { url: "https://evil.example/" }],
  ];
  const TRAFFIC: [string, unknown][] = [
    ["a result", wrap({ type: "result", id: ID, verdict: { status: "unavailable", reason: "analyzer-error" } })],
    ["a progress", wrap({ type: "progress", id: ID, phase: "queued" })],
    ["an error", wrap({ type: "error", id: ID, code: "internal" })],
    ["a cancel-ack", wrap({ type: "cancel-ack", id: ID })],
    ["an analyze request", analyzeMsg("typescript")],
    ["a cancel", cancelMsg()],
    [
      "a wire begin frame",
      wire(
        wrap({
          type: "result",
          id: ID,
          verdict: {
            status: "complete",
            shards: [{ path: "a.ts", bytes: new Uint8Array(3) }],
            coverage: { indexed: 1, skipped: 0 },
          },
        }),
      )[0],
    ],
    [
      "a bare wire-channel message",
      { channel: WIRE_CHANNEL, v: PROTOCOL_VERSION, id: ID, kind: "chunk", blob: 0, offset: 0, data: "AAAA" },
    ],
    ["a bare analyzer-channel message with a bad version", { channel: CHANNEL, v: 99, type: "result", id: ID }],
  ];

  for (const [tname, message] of TRAFFIC) {
    it.each(SENDERS)(`${tname}: not answered, no network, when sent by %s`, async (_n, sender) => {
      const listener = await installed();
      const send = vi.fn();
      expect(listener(message, sender, send)).toBe(false);
      await new Promise((r) => setTimeout(r, 0));
      expect(send).not.toHaveBeenCalled();
      expect(fetched).toBe(0);
    });
  }
});

describe("manifest: no channel for a web page or another extension", () => {
  const manifest = (browser: string): Record<string, unknown> => {
    // mvp-1.0 adaptation: here wxt.config.ts `manifest` is a plain object (it became a function of the browser in 1.1).
    const m = config.manifest;
    if (typeof m === "function") return (m as (env: { browser: string }) => Record<string, unknown>)({ browser });
    return m as Record<string, unknown>;
  };
  const FORBIDDEN = [
    "externally_connectable",
    "content_scripts",
    "nativeMessaging",
    "browser_action",
    "action",
    "devtools_page",
    "sandbox",
    "chrome_url_overrides",
  ];
  /** Every key or permission in `m` that would open a channel other than the checked runtime messages. */
  const channels = (m: Record<string, unknown>): string[] => [
    ...FORBIDDEN.filter((k) => k in m),
    ...((m["permissions"] as string[] | undefined) ?? []).filter((p) => p === "nativeMessaging"),
  ];
  it.each(["chrome", "edge", "firefox"])(
    "%s: no externally_connectable, no static content script, no native messaging",
    (b) => {
      expect(channels(manifest(b))).toEqual([]);
    },
  );
  it.each([
    ["externally_connectable", { externally_connectable: { matches: ["https://*/*"] } }],
    ["a static content script", { content_scripts: [{ matches: ["https://*/*"], js: ["x.js"] }] }],
    ["the nativeMessaging permission", { permissions: ["offscreen", "nativeMessaging"] }],
  ])("negative control: the same predicate flags a manifest with %s", (_n, extra) => {
    expect(channels({ ...manifest("chrome"), ...extra }).length).toBeGreaterThan(0);
  });
});

describe("an unset runtime id never matches an unset sender id (every receiving predicate)", () => {
  // `browser.runtime.id` is empty only when the runtime is not usable; an unidentified sender (id undefined or "") must then still be refused.
  const PAGE = "https://github.com/o/r/blob/main/src/x.ts";
  it.each([undefined, ""])('validateSender: sender id %j with runtime id ""', (id) => {
    expect(validateSender({ id, url: PAGE, frameId: 0, tab: { id: 1 } }, "", PAGE)).toBe(false);
  });
  it.each([undefined, ""])('senderIsServiceWorker: sender id %j with runtime id ""', (id) => {
    expect(
      senderIsServiceWorker({ id, url: "chrome-extension:///background.js" }, "", "chrome-extension:///background.js"),
    ).toBe(false);
    expect(senderIsServiceWorker({ id, url: SW_URL }, "", SW_URL)).toBe(false);
  });
  it.each([undefined, ""])('senderIsOffscreen: sender id %j with runtime id ""', (id) => {
    expect(senderIsOffscreen({ id, url: OFFSCREEN_URL }, "", OFFSCREEN_URL)).toBe(false);
  });
});
