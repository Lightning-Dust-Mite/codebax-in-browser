// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import type { StoreEntry } from "../store/shardStore";
import { type CacheStatsView, parseOptionsJobReply } from "./jobWire";
import { hitRateText, NO_SAMPLES, readStats, resetStats, statsLines, statsPanel } from "./statsPanel";
import { type OptionsStore, renderOptions } from "./view";

const HERE = dirname(fileURLToPath(import.meta.url));
const zero: CacheStatsView = { hits: 0, misses: 0, evictions: 0, lastBuildMs: null, lastFailure: null };
const reply = (stats: CacheStatsView) => ({ ok: true as const, v: 1 as const, stats });
const USAGE = "1.0 KiB of 1.0 MiB";

describe("hit rate", () => {
  it("is 'no samples' for zero samples, never 0% or NaN", () => {
    expect(hitRateText(zero)).toBe(NO_SAMPLES);
    expect(hitRateText({ ...zero, evictions: 9 })).toBe(NO_SAMPLES); // evictions are not reads
    expect(statsLines({ ok: true, stats: zero }, USAGE).join("\n")).not.toMatch(/NaN|0\.0%|Infinity/);
  });
  it("is hits over hits plus misses", () => {
    expect(hitRateText({ ...zero, hits: 1, misses: 3 })).toBe("25.0%");
    expect(hitRateText({ ...zero, hits: 5 })).toBe("100.0%");
    expect(hitRateText({ ...zero, misses: 5 })).toBe("0.0%"); // a real zero, with samples
  });
  it("stays finite at the counter bound", () => {
    const max = 2 ** 31 - 1;
    expect(hitRateText({ ...zero, hits: max, misses: max })).toBe("50.0%");
  });
});

describe("statsLines", () => {
  it("shows every counter, the last build, storage use and the window", () => {
    const text = statsLines(
      { ok: true, stats: { hits: 3, misses: 1, evictions: 2, lastBuildMs: 1500, lastFailure: null } },
      USAGE,
    );
    expect(text).toContain("Cache hits: 3");
    expect(text).toContain("Cache misses: 1");
    expect(text).toContain("Hit rate: 75.0%");
    expect(text).toContain("Evictions: 2");
    expect(text).toContain("Last build: 1.5 s");
    expect(text).toContain(`Storage used: ${USAGE}`);
    expect(text.join(" ")).toMatch(/since the background worker last started/);
  });
  it("shows a failure through the existing label, an unknown code as its own text, and 'none' for no build", () => {
    const failed = (code: string) => statsLines({ ok: true, stats: { ...zero, lastFailure: code } }, USAGE);
    expect(failed("rate-limited")).toContain("Last build failed: GitHub rate limit");
    expect(failed("odd-code")).toContain("Last build failed: odd-code");
    expect(statsLines({ ok: true, stats: zero }, USAGE)).toContain("Last build: none since the worker started");
  });
  it("a failed read says so, keeps the page's own storage line and offers no reset", () => {
    expect(statsLines({ ok: false }, USAGE)).toEqual([
      "The counters could not be read from the background worker.",
      `Storage used: ${USAGE}`,
    ]);
    const node = statsPanel(document, { ok: false }, USAGE, () => undefined, false);
    expect(node.querySelector("button")).toBeNull();
  });
  it("is reading… before the first answer", () => {
    expect(statsLines(undefined, USAGE)).toEqual(["Cache diagnostics: reading…"]);
  });
});

describe("readStats / resetStats", () => {
  it("send exactly the two versioned requests and return the parsed counters", async () => {
    const sent: unknown[] = [];
    const send = async (m: unknown): Promise<unknown> => {
      sent.push(m);
      return reply({ ...zero, hits: 1 });
    };
    expect(await readStats(send)).toEqual({ ok: true, stats: { ...zero, hits: 1 } });
    expect(await resetStats(send)).toEqual({ ok: true, stats: { ...zero, hits: 1 } });
    expect(sent).toEqual([
      { kind: "optionsStats", v: 1 },
      { kind: "optionsStatsReset", v: 1 },
    ]);
  });
  it("a reject, a refusal, a job reply, an extra-key reply and an id-carrying reply are all a failed read", async () => {
    const bad = async (x: unknown) => readStats(async () => x);
    expect(await readStats(async () => Promise.reject(new Error("no worker")))).toEqual({ ok: false });
    expect(await bad({ ok: false, reason: "forbidden" })).toEqual({ ok: false });
    expect(await bad({ ok: true, v: 1, job: null })).toEqual({ ok: false });
    expect(await bad({ ...reply(zero), jobId: "x" })).toEqual({ ok: false });
    expect(await bad(reply({ ...zero, repoId: 42 } as unknown as CacheStatsView))).toEqual({ ok: false });
    expect(await bad(reply({ ...zero, hits: -1 }))).toEqual({ ok: false });
    expect(parseOptionsJobReply(reply({ ...zero, hits: Number.NaN }))).toBeNull();
  });
});

function entry(): StoreEntry {
  return {
    id: "id",
    key: {
      host: "github.com",
      repoId: 100,
      sha: "a".repeat(40),
      configFingerprint: "c",
      analyzer: { id: "codebax-ts", version: "1" },
      schemaVersion: 1,
    },
    repoId: 100,
    bytes: 1024,
    shardCount: 1,
    createdAt: 1,
    lastUsed: 1,
    completeness: "complete",
  } as StoreEntry;
}

function page(stats: CacheStatsView, afterReset: CacheStatsView = zero) {
  const sent: { kind: string }[] = [];
  const send = vi.fn(async (m: unknown) => {
    const kind = (m as { kind: string }).kind;
    sent.push({ kind });
    if (kind === "optionsStats") return reply(stats);
    if (kind === "optionsStatsReset") return reply(afterReset);
    return { ok: true, v: 1, job: null };
  });
  const store: OptionsStore = {
    list: async () => [entry()],
    deleteRepository: async () => 1,
    deleteAll: async () => undefined,
    close: () => undefined,
  };
  document.body.replaceChildren();
  const root = document.createElement("main");
  document.body.append(root);
  const c = renderOptions(root, { openStore: async () => store, budgetBytes: 1 << 20, job: { send } });
  return { root, c, send, sent };
}
const btn = (root: HTMLElement, label: string) =>
  [...root.querySelectorAll("button")].find((b) => b.textContent === label);

describe("the Options page section", () => {
  it("shows no samples for a fresh worker and the page's own storage use, with a single shared send function", async () => {
    const { root, c, sent } = page(zero);
    await c.idle();
    const t = root.textContent ?? "";
    expect(t).toContain("Cache diagnostics");
    expect(t).toContain("Hit rate: no samples");
    expect(t).toContain("Storage used: 1.0 KiB of 1.0 MiB");
    expect(sent.map((s) => s.kind)).toEqual(["optionsJob", "optionsStats"]); // one read each, no timer
  });

  it("Refresh re-reads; Reset counters sends the reset and shows the zeroed counters without deleting data", async () => {
    const { root, c, sent } = page({ ...zero, hits: 4, misses: 4, evictions: 1 });
    await c.idle();
    expect(root.textContent).toContain("Hit rate: 50.0%");
    btn(root, "Refresh")?.click();
    await c.idle();
    expect(sent.filter((s) => s.kind === "optionsStats")).toHaveLength(2);
    btn(root, "Reset counters")?.click();
    await c.idle();
    expect(sent.at(-1)?.kind).toBe("optionsStatsReset");
    expect(root.textContent).toContain("Hit rate: no samples");
    expect(root.textContent).toContain("Cache hits: 0");
    expect(root.textContent).toContain("Storage used: 1.0 KiB of 1.0 MiB"); // stored data untouched
  });

  it("a worker that cannot answer shows the failure, no Reset button, and the rest of the page still works", async () => {
    const send = vi.fn(async (m: unknown) => {
      if ((m as { kind: string }).kind.startsWith("optionsStats")) throw new Error("no worker");
      return { ok: true, v: 1, job: null };
    });
    document.body.replaceChildren();
    const root = document.createElement("main");
    document.body.append(root);
    const c = renderOptions(root, {
      openStore: async () => ({
        list: async () => [entry()],
        deleteRepository: async () => 1,
        deleteAll: async () => undefined,
        close: () => undefined,
      }),
      budgetBytes: 1 << 20,
      job: { send },
    });
    await c.idle();
    expect(root.textContent).toContain("The counters could not be read from the background worker.");
    expect(btn(root, "Reset counters")).toBeUndefined();
    expect(btn(root, "Clear all")?.disabled).toBe(false);
  });

  it("renders a hostile failure code only as text (textContent), and no id or repository appears in the section", async () => {
    const { root, c } = page({ ...zero, lastFailure: "bad-code" });
    await c.idle();
    const section = [...root.querySelectorAll("section")].find(
      (s) => s.querySelector("h2")?.textContent === "Cache diagnostics",
    );
    expect(section?.querySelectorAll("*").length).toBeLessThan(14);
    expect(section?.innerHTML).not.toMatch(/<(?:script|img|a)\b/);
    expect(section?.textContent).not.toMatch(/Repository 100|a{40}|github\.com/);
  });
});

describe("source scan (CIB-230)", () => {
  const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  it("statsPanel.ts never names an extension global, a timer, storage or the network", () => {
    const code = strip(readFileSync(join(HERE, "statsPanel.ts"), "utf8"));
    expect(code).not.toMatch(
      /\b(?:chrome|browser)\b|\.runtime\b|\bsendMessage\b|\bsetInterval\b|\bsetTimeout\b|\bfetch\b|\bindexedDB\b|\blocalStorage\b|\binnerHTML\b/,
    );
  });
  it("the options entrypoint still holds exactly one counted send call", () => {
    const main = strip(readFileSync(join(HERE, "../../entrypoints/options/main.ts"), "utf8"));
    expect(main.match(/chrome\.runtime\.sendMessage\(\w+\)/g)?.length).toBe(1);
  });
  it("the worker's counters module holds no repository, path, sha or message text", () => {
    const code = strip(readFileSync(join(HERE, "../sw/cacheStats.ts"), "utf8"));
    expect(code).not.toMatch(/\brepoId\b|\bsha\b|\bpath\b|\bhref\b|\.message\b|\bstorage\b|\bfetch\b/);
  });
});
