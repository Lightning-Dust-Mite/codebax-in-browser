import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RUNTIME_ID } from "../tests/support/analyzerPort";
import { repoTarball } from "../tests/support/tarWriter";

// CIB-219 CB01-T02, first assertions: the REAL background entry answers an `index` request from a github.com tab with `started` and a job id,
// answers `indexStatus` for that job from the same tab, and answers `unknown` for another tab. The global fetch answers only the repository,
// branch and codeload requests the entry makes (anything else fails the test). NOT exercised here: the analyzer (the offscreen document
// is absent, so the job ends failed with no host), a finished job, the shard and usages answers.

type Listener = (m: unknown, s: unknown, send: (r?: unknown) => void) => boolean | undefined;

const SHA = "a".repeat(40);
const PAGE = `https://github.com/o/r/blob/main/src/x.ts`;
const FILES = repoTarball(`o-r-${SHA}`, { "src/x.ts": "export const x = 1;\n", "tsconfig.json": "{}" });

const urls: string[] = [];
function fakeFetch(input: Parameters<typeof fetch>[0]): Promise<Response> {
  const url = String(input);
  urls.push(url);
  const json = (body: unknown): Response => {
    const res = new Response(JSON.stringify(body), { status: 200 });
    Object.defineProperty(res, "url", { value: url });
    return res;
  };
  if (url.startsWith("https://api.github.com/repositories/42/git/matching-refs/heads/main"))
    return Promise.resolve(json([{ ref: "refs/heads/main", object: { sha: SHA } }]));
  if (url.startsWith("https://api.github.com/repositories/42/git/matching-refs/tags/"))
    return Promise.resolve(json([]));
  if (url === "https://api.github.com/repos/o/r") return Promise.resolve(json({ id: 42 }));
  if (url === `https://codeload.github.com/o/r/tar.gz/${SHA}`) {
    const res = new Response(FILES as BlobPart, { status: 200 });
    Object.defineProperty(res, "url", { value: url });
    return Promise.resolve(res);
  }
  return Promise.reject(new Error(`unexpected request: ${url}`));
}

async function installed(): Promise<Listener> {
  let listener: Listener | undefined;
  vi.stubGlobal("defineBackground", (main: () => void) => main);
  vi.stubGlobal("browser", {
    tabs: { onRemoved: { addListener: () => undefined } },
    runtime: {
      id: RUNTIME_ID,
      getPlatformInfo: async () => ({}),
      onMessage: {
        addListener: (l: Listener): void => {
          listener = l;
        },
      },
    },
  });
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
  const mod = (await import("../entrypoints/background")) as unknown as { default: () => void };
  mod.default();
  if (listener === undefined) throw new Error("background registered no onMessage listener");
  return listener;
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

describe("background entry: index request from a github.com tab (CB01-T02, first assertions)", () => {
  it("replies started with a job id, answers its status to the same tab and unknown to another tab", async () => {
    const listener = await installed();
    const started = await ask(listener, { kind: "index", href: PAGE, observed: SHA }, from(1));
    expect(started).toMatchObject({ ok: true, status: "started", sha: SHA, path: "src/x.ts" });
    const jobId = (started as { jobId: string }).jobId;
    expect(jobId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await ask(listener, { kind: "indexStatus", jobId }, from(1))).toMatchObject({
      ok: true,
      status: "job",
      jobId,
    });
    expect(await ask(listener, { kind: "indexStatus", jobId }, from(2))).toEqual({
      ok: true,
      status: "unknown",
      jobId,
    });
    for (const url of urls)
      expect(url).toMatch(
        /^https:\/\/(api\.github\.com\/(repos\/o\/r|repositories\/42\/git\/matching-refs\/(heads|tags)\/.*)|codeload\.github\.com\/o\/r\/tar\.gz\/a{40})$/,
      );
  });

  it("answers forbidden to a request from a page that is not github.com's tab with an id of another extension", async () => {
    const listener = await installed();
    const out = await ask(listener, { kind: "index", href: PAGE, observed: SHA }, { ...from(1), id: "someone-else" });
    expect(out).toEqual({ ok: false, reason: "forbidden" });
    expect(urls).toEqual([]);
  });
});
