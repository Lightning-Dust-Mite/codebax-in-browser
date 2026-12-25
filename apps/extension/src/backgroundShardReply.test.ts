import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FROM_OFFSCREEN, FROM_SW, RUNTIME_ID } from "../tests/support/analyzerPort";
import { fakeRuntime } from "../tests/support/fakeRuntime";
import { repoTarball } from "../tests/support/tarWriter";
import { loadLibFiles } from "../tests/support/tsLibs";
import { createOffscreenPort, swUrlOf } from "./analyzer/offscreenPort";
import { decodeShard, lookup } from "./defShard";
import { startOffscreenHandler } from "./indexer/ts/offscreenHandler";
import { decodeShardData, type ShardReply } from "./messages";

// CIB-219 CB01-T02, the shard-reply seam (after the completed-job seam of backgroundIndexComplete.test.ts): the REAL background entry, a fake `browser` whose runtime carries the analyzer traffic to a REAL
// offscreen handler (the real TypeScript indexer) through the real runtime adapters, a global fetch that answers only the repository, branch
// and codeload requests, and fake-indexeddb. The job runs to `complete`, then a `shard` query for the page's file is answered from the store the job filled. NOT exercised here: the usages answer, a real browser, a
// real offscreen document and the bundled compiler libs (the lib .d.ts files come from the installed typescript package).

type Listener = (m: unknown, s: unknown, send: (r?: unknown) => void) => boolean | undefined;

const SHA = "a".repeat(40);
const PAGE = "https://github.com/o/r/blob/main/src/main.ts";
const FILES = repoTarball(`o-r-${SHA}`, {
  "src/main.ts": 'import { add } from "./util";\nexport const two = add(1, 1);\n',
  "src/util.ts": "export function add(a: number, b: number): number {\n  return a + b;\n}\n",
  "tsconfig.json": "{}",
});

const urls: string[] = [];
function fakeFetch(input: Parameters<typeof fetch>[0]): Promise<Response> {
  const url = String(input);
  urls.push(url);
  const reply = (body: BodyInit): Response => {
    const res = new Response(body, { status: 200 });
    Object.defineProperty(res, "url", { value: url });
    return res;
  };
  if (url.startsWith("https://api.github.com/repositories/42/git/matching-refs/heads/main"))
    return Promise.resolve(reply(JSON.stringify([{ ref: "refs/heads/main", object: { sha: SHA } }])));
  if (url.startsWith("https://api.github.com/repositories/42/git/matching-refs/tags/"))
    return Promise.resolve(reply("[]"));
  if (url === "https://api.github.com/repos/o/r") return Promise.resolve(reply(JSON.stringify({ id: 42 })));
  if (url === `https://codeload.github.com/o/r/tar.gz/${SHA}`) return Promise.resolve(reply(FILES as BlobPart));
  return Promise.reject(new Error(`unexpected request: ${url}`));
}

/** The service worker's runtime and the offscreen document's runtime, wired so each one's sends reach the other's listeners (as in Chrome). */
function runtimes() {
  let offscreenUp = false;
  let off: ReturnType<typeof fakeRuntime>;
  const sw = fakeRuntime((m) => {
    if (offscreenUp) off.deliver(m, FROM_SW);
  });
  off = fakeRuntime((m) => sw.deliver(m, FROM_OFFSCREEN));
  const bringUpOffscreen = (): void => {
    offscreenUp = true;
    startOffscreenHandler({
      port: createOffscreenPort({ runtime: off }),
      runtimeId: RUNTIME_ID,
      swUrl: swUrlOf(off),
      getLibFiles: () => loadLibFiles(),
      resolveRef: () => null,
    });
  };
  return {
    sw,
    bringUpOffscreen,
    isUp: () => offscreenUp,
    down: () => {
      offscreenUp = false;
    },
  };
}

async function installed(): Promise<{ listener: Listener; documents: string[] }> {
  const rt = runtimes();
  const documents: string[] = [];
  let listener: Listener | undefined;
  const swRuntime = {
    ...rt.sw,
    id: RUNTIME_ID,
    getPlatformInfo: async () => ({}),
    getContexts: async () => (rt.isUp() ? [{ contextType: "OFFSCREEN_DOCUMENT" }] : []),
    onMessage: {
      addListener: (l: Listener): void => {
        if (listener === undefined) listener = l; // the control plane registers first; the analyzer client registers its own after
        rt.sw.onMessage.addListener(l as never);
      },
      removeListener: (l: Listener): void => rt.sw.onMessage.removeListener(l as never),
    },
  };
  vi.stubGlobal("indexedDB", new IDBFactory()); // a fresh store per test: nothing carries over from an earlier job
  vi.stubGlobal("defineBackground", (main: () => void) => main);
  vi.stubGlobal("browser", {
    tabs: { onRemoved: { addListener: () => undefined } },
    runtime: swRuntime,
    offscreen: {
      createDocument: async (o: { url: string }) => {
        documents.push(o.url);
        rt.bringUpOffscreen();
      },
      closeDocument: async () => rt.down(),
    },
  });
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
  const mod = (await import("../entrypoints/background")) as unknown as { default: () => void };
  mod.default();
  if (listener === undefined) throw new Error("background registered no onMessage listener");
  return { listener, documents };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  urls.length = 0;
});

const from = (tab: number) => ({ id: RUNTIME_ID, url: PAGE, frameId: 0, tab: { id: tab } });
async function ask(listener: Listener, message: unknown, sender: unknown): Promise<unknown> {
  const reply = vi.fn();
  expect(listener(message, sender, reply)).toBe(true);
  await vi.waitFor(() => expect(reply).toHaveBeenCalledTimes(1));
  return reply.mock.calls[0]?.[0];
}

describe("background entry: the shard reply after a completed index job (CB01-T02, shard seam)", () => {
  it("answers an indexed shard that resolves the cross-file definition, with no further download", {
    timeout: 30_000,
  }, async () => {
    const { listener } = await installed();
    const started = await ask(listener, { kind: "index", href: PAGE, observed: SHA }, from(1));
    const jobId = (started as { jobId: string }).jobId;
    await vi.waitFor(
      async () => {
        expect(await ask(listener, { kind: "indexStatus", jobId }, from(1))).toMatchObject({
          ok: true,
          status: "job",
          phase: "complete",
          indexed: 2,
        });
      },
      { timeout: 20_000, interval: 100 },
    );
    const before = urls.length;
    const reply = (await ask(listener, { kind: "shard", href: PAGE, observed: SHA }, from(1))) as ShardReply;
    expect(reply).toMatchObject({ ok: true, status: "indexed", sha: SHA, path: "src/main.ts" });
    if (reply.ok !== true || reply.status !== "indexed") throw new Error("expected an indexed shard reply");
    const bytes = decodeShardData(reply);
    expect(bytes).not.toBeNull();
    const decoded = decodeShard(bytes as Uint8Array, "src/main.ts");
    if (!decoded.ok) throw new Error(`shard did not decode: ${decoded.reason}`);
    // line 2 is `export const two = add(1, 1);`: the call of `add` is at UTF-16 column 19 and resolves to its declaration in util.ts, line 1
    const hit = lookup(decoded.shard, 2, 19);
    expect(hit).toMatchObject({ kind: "definition", path: "src/util.ts", line: 1 });
    // the query is answered from the store: only API reads that resolve the displayed commit, never another download
    expect(urls.slice(before).every((u) => u.startsWith("https://api.github.com/"))).toBe(true);
    expect(urls.some((u) => u.startsWith("https://codeload.github.com/"))).toBe(true);
    expect(urls.filter((u) => u.startsWith("https://codeload.github.com/"))).toHaveLength(1);
  });

  it("answers unindexed for a shard query before any job has run", async () => {
    const { listener } = await installed();
    expect(await ask(listener, { kind: "shard", href: PAGE, observed: SHA }, from(1))).toEqual({
      ok: true,
      status: "unindexed",
    });
    expect(urls.some((u) => u.startsWith("https://codeload.github.com/"))).toBe(false);
  });
});
