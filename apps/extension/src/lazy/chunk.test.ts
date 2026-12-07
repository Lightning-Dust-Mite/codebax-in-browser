// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { loadFixture, PLANTED_SHA, textNodeWith } from "../../tests/github-fixtures";
import { createChunk } from "./chunk";
import type { CaretResolver } from "./domHit";
import type { LookupClient, LookupReply, LookupRequest } from "./lookup";

const IDENTITY = { sha: "a".repeat(40), path: "a.py" };

const HREF = "https://github.com/o/r/blob/main/a.py#L3";

function setup(lookup: (r: LookupRequest) => Promise<LookupReply>, href = HREF) {
  const d = loadFixture("blob-python.html");
  const node = textNodeWith(d.querySelector("#LC2") as Element, "total");
  const resolver: CaretResolver = { caretAt: () => ({ node, offset: 1 }) };
  const client: LookupClient = { lookup: vi.fn(lookup) };
  return { chunk: createChunk({ root: d, resolver, client, getHref: () => href }), client };
}

describe("lazy chunk", () => {
  it("sends only the page href and the token position, never text or DOM-derived values", async () => {
    const { chunk, client } = setup(() => Promise.resolve({ ok: true, target: null, identity: IDENTITY }));
    const out = await chunk.lookupAt(1, 1);
    expect(client.lookup).toHaveBeenCalledTimes(1);
    expect(vi.mocked(client.lookup).mock.calls[0]?.[0]).toEqual({ href: HREF, line: 2, start: 4, end: 9 });
    expect(JSON.stringify(vi.mocked(client.lookup).mock.calls)).not.toContain(PLANTED_SHA);
    expect(out).toEqual({
      kind: "answer",
      token: { line: 2, start: 4, end: 9, text: "total" },
      target: null,
      identity: IDENTITY,
    });
  });
  it("passes a definition target through", async () => {
    const target = { path: "b.py", line: 7, start: 4 };
    const { chunk } = setup(() => Promise.resolve({ ok: true, target, identity: IDENTITY }));
    expect(await chunk.lookupAt(1, 1)).toMatchObject({ kind: "answer", target });
  });
  it("marks an answer served from a partial index, and only that one", async () => {
    const target = { path: "b.py", line: 7, start: 4 };
    const partial = setup(() => Promise.resolve({ ok: true, target, identity: IDENTITY, partial: true }));
    expect(await partial.chunk.lookupAt(1, 1)).toMatchObject({ kind: "answer", target, partial: true });
    const plain = setup(() => Promise.resolve({ ok: true, target, identity: IDENTITY }));
    expect(await plain.chunk.lookupAt(1, 1)).not.toHaveProperty("partial");
  });
  it("a rejecting or throwing client is unavailable, never an answer", async () => {
    for (const lookup of [
      () => Promise.reject(new Error("port closed")),
      () => {
        throw new Error("sync");
      },
    ]) {
      const { chunk } = setup(lookup);
      expect(await chunk.lookupAt(1, 1)).toEqual({ kind: "unavailable" });
    }
  });
  it("an unavailable or refused reply is passed on as such", async () => {
    expect(await setup(() => Promise.resolve({ ok: false, reason: "unavailable" })).chunk.lookupAt(1, 1)).toEqual({
      kind: "unavailable",
    });
    expect(await setup(() => Promise.resolve({ ok: false, reason: "refused" })).chunk.lookupAt(1, 1)).toEqual({
      kind: "refused",
    });
  });
  it("a stale reply is its own outcome: page out of date, no target", async () => {
    expect(await setup(() => Promise.resolve({ ok: false, reason: "stale" })).chunk.lookupAt(1, 1)).toEqual({
      kind: "stale",
    });
  });
  it("does not ask the client on a non-blob page or when the DOM is unsupported", async () => {
    const off = setup(() => Promise.resolve({ ok: true, target: null, identity: IDENTITY }), "https://github.com/o/r");
    expect(await off.chunk.lookupAt(1, 1)).toEqual({ kind: "not-a-blob-route" });
    expect(off.client.lookup).not.toHaveBeenCalled();

    const drift = setup(() => Promise.resolve({ ok: true, target: null, identity: IDENTITY }));
    document.body.querySelector(".react-code-lines")?.setAttribute("class", "renamed");
    expect(await drift.chunk.lookupAt(1, 1)).toEqual({ kind: "unsupported-dom", reason: "no-code-view" });
    expect(drift.client.lookup).not.toHaveBeenCalled();
  });
});

describe("lazy chunk modules have no top-level effects", () => {
  it("importing them touches no listener, query, timer or network API", async () => {
    const spies = [
      vi.spyOn(document, "addEventListener"),
      vi.spyOn(window, "addEventListener"),
      vi.spyOn(document, "querySelector"),
      vi.spyOn(document, "querySelectorAll"),
      vi.spyOn(globalThis, "setTimeout"),
      vi.spyOn(globalThis, "setInterval"),
      vi.spyOn(globalThis, "fetch"),
    ];
    vi.resetModules();
    await import("./boot");
    await import("./chunk");
    await import("./domHit");
    await import("./lookup");
    await import("./transport");
    for (const s of spies) expect(s).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
