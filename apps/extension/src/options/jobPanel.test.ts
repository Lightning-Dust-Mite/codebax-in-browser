// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StoreEntry } from "../store/shardStore";
import { cancelJob, isIndexing, jobLines, jobPanel, progressText, RETRY_TEXT, readJob } from "./jobPanel";
import type { OptionsJob } from "./jobWire";
import { type OptionsController, type OptionsStore, renderOptions } from "./view";

const HERE = dirname(fileURLToPath(import.meta.url));
const ok = (job: OptionsJob | null) => ({ ok: true as const, v: 1 as const, job });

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

function page(replies: unknown[]) {
  const sent: unknown[] = [];
  let i = 0;
  const statsSent: unknown[] = [];
  const send = vi.fn(async (m: unknown) => {
    // CIB-230: the diagnostics requests share the one send function; this file's `sent` lists the job requests only.
    if ((m as { kind?: string }).kind?.startsWith("optionsStats")) {
      statsSent.push(m);
      return { ok: true, v: 1, stats: { hits: 0, misses: 0, evictions: 0, lastBuildMs: null, lastFailure: null } };
    }
    sent.push(m);
    const r = replies[Math.min(i++, replies.length - 1)];
    if (r instanceof Error) throw r;
    return r;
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
  const c: OptionsController = renderOptions(root, {
    openStore: async () => store,
    budgetBytes: 1 << 20,
    job: { send },
  });
  return { root, c, send, sent, statsSent };
}
const button = (root: HTMLElement, label: string): HTMLButtonElement | undefined =>
  [...root.querySelectorAll("button")].find((b) => b.textContent === label);
const text = (root: HTMLElement): string => root.textContent ?? "";

afterEach(() => {
  vi.useRealTimers();
});

describe("progressText", () => {
  it("never invents a percentage", () => {
    expect(progressText({ state: "indexing", unit: "files", done: 3, total: 10 })).toBe("3 of 10 files");
    expect(progressText({ state: "indexing", unit: "files", done: 3, total: 10 })).not.toMatch(/%/);
  });
  it("shows done without total as a plain count", () => {
    expect(progressText({ state: "indexing", unit: "bytes", done: 512 })).toBe("512 bytes");
  });
  it("shows total without done as a total", () => {
    expect(progressText({ state: "indexing", unit: "files", total: 7 })).toBe("7 files in total");
  });
  it("shows nothing for unit none or no counts", () => {
    expect(progressText({ state: "ready", unit: "none" })).toBeNull();
    expect(progressText({ state: "indexing", unit: "files" })).toBeNull();
  });
});

describe("readJob / cancelJob", () => {
  it("sends exactly the two versioned requests", async () => {
    const sent: unknown[] = [];
    const send = async (m: unknown): Promise<unknown> => {
      sent.push(m);
      return ok(null);
    };
    await readJob(send);
    await cancelJob(send);
    expect(sent).toEqual([
      { kind: "optionsJob", v: 1 },
      { kind: "optionsJobCancel", v: 1 },
    ]);
  });
  it("a reject, a foreign reply and an extra-key reply are all a failed read", async () => {
    expect(await readJob(async () => Promise.reject(new Error("no worker")))).toEqual({ ok: false });
    expect(await readJob(async () => ({ ok: false, reason: "forbidden" }))).toEqual({ ok: false });
    expect(await readJob(async () => ({ ...ok(null), jobId: "x" }))).toEqual({ ok: false });
    expect(await readJob(async () => "hi")).toEqual({ ok: false });
  });
  it("cancel yields the outcome or undefined", async () => {
    expect(await cancelJob(async () => ({ ok: true, v: 1, outcome: "acked" }))).toBe("acked");
    expect(await cancelJob(async () => Promise.reject(new Error("x")))).toBeUndefined();
    expect(await cancelJob(async () => ({ ok: false, reason: "forbidden" }))).toBeUndefined();
  });
});

describe("jobLines and the retry text", () => {
  it.each(["failed", "stale", "interrupted"] as const)("%s shows the retry instruction", (state) => {
    expect(jobLines({ ok: true, job: { state, unit: "none" } })).toContain(RETRY_TEXT);
  });
  it.each(["ready", "partial", "cancelled", "indexing"] as const)("%s does not", (state) => {
    expect(jobLines({ ok: true, job: { state, unit: "none" } })).not.toContain(RETRY_TEXT);
  });
  it("unknown after a failed read shows it; unknown from a worker with no job does not", () => {
    expect(jobLines({ ok: false })).toContain(RETRY_TEXT);
    expect(jobLines({ ok: true, job: null })).toEqual(["State: unknown"]);
  });
  it("labels a known reason and shows an unknown code as its own text", () => {
    expect(jobLines({ ok: true, job: { state: "failed", unit: "none", reason: "not-stored" } })).toContain(
      "Reason: the index could not be saved",
    );
    expect(jobLines({ ok: true, job: { state: "failed", unit: "none", reason: "weird-code" } })).toContain(
      "Reason: weird-code",
    );
  });
  it("isIndexing is true only for a successful indexing read", () => {
    expect(isIndexing({ ok: true, job: { state: "indexing", unit: "none" } })).toBe(true);
    expect(isIndexing({ ok: true, job: { state: "ready", unit: "none" } })).toBe(false);
    expect(isIndexing({ ok: true, job: null })).toBe(false);
    expect(isIndexing({ ok: false })).toBe(false);
    expect(isIndexing(undefined)).toBe(false);
  });
});

describe("the page with the job panel", () => {
  it("renders state, unit and done of total as text, with Cancel only while indexing", async () => {
    const { root, c } = page([ok({ state: "indexing", unit: "files", done: 3, total: 10 })]);
    await c.idle();
    expect(text(root)).toContain("State: indexing");
    expect(text(root)).toContain("Unit: files");
    expect(text(root)).toContain("Progress: 3 of 10 files");
    expect(button(root, "Cancel job")).toBeDefined();
  });
  it("shows done without total and no Cancel for a finished job", async () => {
    const { root, c } = page([ok({ state: "ready", unit: "none" })]);
    await c.idle();
    expect(text(root)).toContain("State: ready");
    expect(button(root, "Cancel job")).toBeUndefined();
    const second = page([ok({ state: "indexing", unit: "bytes", done: 9 })]);
    await second.c.idle();
    expect(text(second.root)).toContain("Progress: 9 bytes");
  });
  it("a hostile reason is only ever text (the parser refuses it, the panel then shows a failed read)", async () => {
    const hostile = '<img src=x onerror="alert(1)">';
    const { root, c } = page([ok({ state: "failed", unit: "none", reason: hostile })]);
    await c.idle();
    expect(root.querySelector("img")).toBeNull();
    expect(text(root)).not.toContain(hostile);
    expect(text(root)).toContain("State: unknown");
  });
  it("failing control for textContent: markup in a reason handed straight to the panel is text, never an element", () => {
    const hostile = '<img src=x onerror="alert(1)">';
    const node = jobPanel(
      document,
      { ok: true, job: { state: "failed", unit: "none", reason: hostile } },
      () => undefined,
      false,
    );
    document.body.replaceChildren(node);
    expect(node.querySelector("img")).toBeNull();
    expect(node.children.length).toBe(node.querySelectorAll("h2, p").length);
    expect(node.textContent).toContain(`Reason: ${hostile}`);
  });
  it("a valid but unlisted reason code is shown as text, with no element created", async () => {
    const { root, c } = page([ok({ state: "failed", unit: "none", reason: "script-alert" })]);
    await c.idle();
    expect(text(root)).toContain("Reason: script-alert");
    expect(root.querySelector("script")).toBeNull();
    expect(text(root)).toContain(RETRY_TEXT);
  });
  it("a failed read shows unknown and the retry text", async () => {
    const { root, c } = page([new Error("no worker")]);
    await c.idle();
    expect(text(root)).toContain("State: unknown");
    expect(text(root)).toContain(RETRY_TEXT);
  });
  it("reads once on load and once per Refresh, with no timer", async () => {
    vi.useFakeTimers();
    const { root, c, sent } = page([ok({ state: "ready", unit: "none" })]);
    await c.idle();
    expect(sent).toEqual([{ kind: "optionsJob", v: 1 }]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent.length).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    button(root, "Refresh")?.click();
    await c.idle();
    expect(sent.length).toBe(2);
  });
  it("Clear buttons are disabled while the last read says indexing, and enabled again after Refresh shows otherwise", async () => {
    const { root, c } = page([ok({ state: "indexing", unit: "none" }), ok({ state: "cancelled", unit: "none" })]);
    await c.idle();
    expect(button(root, "Clear all")?.disabled).toBe(true);
    expect(button(root, "Clear this repository")?.disabled).toBe(true);
    button(root, "Refresh")?.click();
    await c.idle();
    expect(button(root, "Clear all")?.disabled).toBe(false);
    expect(button(root, "Clear this repository")?.disabled).toBe(false);
  });
  it("Clear stays enabled when the read fails or the worker knows no job (delete wins, as before)", async () => {
    const failed = page([new Error("x")]);
    await failed.c.idle();
    expect(button(failed.root, "Clear all")?.disabled).toBe(false);
    const none = page([ok(null)]);
    await none.c.idle();
    expect(button(none.root, "Clear this repository")?.disabled).toBe(false);
  });
  it("Cancel sends the cancel request and re-reads the job", async () => {
    const { root, c, sent } = page([
      ok({ state: "indexing", unit: "none" }),
      { ok: true, v: 1, outcome: "acked" },
      ok({ state: "cancelled", unit: "none" }),
    ]);
    await c.idle();
    button(root, "Cancel job")?.click();
    await c.idle();
    expect(sent).toEqual([
      { kind: "optionsJob", v: 1 },
      { kind: "optionsJobCancel", v: 1 },
      { kind: "optionsJob", v: 1 },
    ]);
    expect(text(root)).toContain("State: cancelled");
    expect(button(root, "Cancel job")).toBeUndefined();
  });
});

describe("source scan (the panel never names an extension global)", () => {
  const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  it.each(["jobPanel.ts", "jobWire.ts", "view.ts"])(
    "src/options/%s has no chrome, browser, runtime or sendMessage",
    (f) => {
      const code = strip(readFileSync(join(HERE, f), "utf8"));
      expect(code).not.toMatch(/\b(?:chrome|browser)\b|\.runtime\b|\bsendMessage\b|\bsetInterval\b|\bsetTimeout\b/);
    },
  );
  it("the one counted call lives in entrypoints/options/main.ts and nowhere else in the options sources", () => {
    const main = strip(readFileSync(join(HERE, "../../entrypoints/options/main.ts"), "utf8"));
    expect(main.match(/chrome\.runtime\.sendMessage\(\w+\)/g)?.length).toBe(1);
    expect(main.replace(/chrome\.runtime\.sendMessage\(\w+\)/, "")).not.toMatch(
      /\bsendMessage\b|\.runtime\b|\bbrowser\b/,
    );
  });
});
