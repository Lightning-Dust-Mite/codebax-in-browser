// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import type { SnapshotKey } from "../snapshot";
import type { StoreEntry } from "../store/shardStore";
import { formatDay, languageOf, latestOf, type OptionsStore, renderOptions } from "./view";

// CIB-226: the per-repository inventory. Everything shown is derived from the stored entry; nothing is fetched, and an absent value reads
// `unknown`, never an invented one.

const MIB = 1024 * 1024;
const sha = (n: number): string => n.toString(16).padEnd(40, "0");
const DAY = Date.UTC(2026, 11, 20, 13, 30);

function entry(n: number, over: Partial<StoreEntry> = {}, keyOver: Partial<SnapshotKey> = {}): StoreEntry {
  const key: SnapshotKey = {
    host: "github.com",
    repoId: 100,
    sha: sha(n),
    configFingerprint: "cfg",
    analyzer: { id: "codebax-ts", version: "5.9.3" },
    schemaVersion: 1,
    ...keyOver,
  };
  return {
    id: `id-${n}`,
    key,
    repoId: key.repoId,
    bytes: MIB,
    shardCount: 2,
    createdAt: DAY,
    lastUsed: DAY,
    completeness: "complete",
    ...over,
  };
}

function storeOf(entries: StoreEntry[]): OptionsStore {
  return {
    list: async () => entries,
    deleteRepository: async () => 0,
    deleteAll: async () => undefined,
    close: () => undefined,
  };
}

async function page(entries: StoreEntry[]): Promise<HTMLElement> {
  const root = document.createElement("div");
  document.body.append(root);
  const c = renderOptions(root, { openStore: async () => storeOf(entries), budgetBytes: 256 * MIB });
  await c.idle();
  return root;
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("languageOf", () => {
  it("names only the analyzers this build writes", () => {
    expect(languageOf("codebax-ts")).toBe("TypeScript");
    expect(languageOf("pyright-codebax")).toBe("Python");
  });
  it("reads `unknown` for anything else and never echoes the raw id", () => {
    expect(languageOf("<img src=x onerror=alert(1)>")).toBe("unknown");
    expect(languageOf("")).toBe("unknown");
  });
});

describe("formatDay", () => {
  it("is a UTC day", () => {
    expect(formatDay(DAY)).toBe("2026-12-20");
  });
  it("reads `unknown` for a missing, zero, negative or non-finite value", () => {
    for (const v of [0, -5, Number.NaN, Number.POSITIVE_INFINITY, 8.64e15, 8.64e15 + 1, 253402300799999 + 1])
      expect(formatDay(v)).toBe("unknown");
    expect(formatDay(253402300799999)).toBe("9999-12-31");
  });
});

describe("latestOf", () => {
  it("is undefined for an empty list", () => {
    expect(latestOf([])).toBeUndefined();
  });
  it("picks the most recently indexed snapshot, not the most recently used", () => {
    const older = entry(1, { createdAt: DAY, lastUsed: DAY + 9000 });
    const newer = entry(2, { createdAt: DAY + 1000, lastUsed: DAY });
    expect(latestOf([older, newer])?.key.sha).toBe(sha(2));
  });
  it("breaks a tie on creation time by the more recent use", () => {
    const a = entry(1, { createdAt: DAY, lastUsed: DAY });
    const b = entry(2, { createdAt: DAY, lastUsed: DAY + 5 });
    expect(latestOf([a, b])?.key.sha).toBe(sha(2));
  });
});

describe("repository inventory", () => {
  it("shows the latest sha, language and dates of each repository", async () => {
    const root = await page([
      entry(1, { createdAt: DAY - 86_400_000, lastUsed: DAY - 86_400_000 }),
      entry(2, { createdAt: DAY, lastUsed: DAY + 3_600_000 }),
      entry(3, { repoId: 200 }, { repoId: 200, analyzer: { id: "pyright-codebax", version: "1.1.414" } }),
    ]);
    const text = root.textContent ?? "";
    expect(text).toContain(
      `Latest indexed: ${sha(2).slice(0, 7)} · TypeScript · indexed 2026-12-20 · last used 2026-12-20`,
    );
    expect(text).toContain(
      `Latest indexed: ${sha(3).slice(0, 7)} · Python · indexed 2026-12-20 · last used 2026-12-20`,
    );
  });

  it("reads unknown for an unrecognised analyzer and for absent timestamps", async () => {
    const root = await page([
      entry(4, { createdAt: 0, lastUsed: 0 }, { analyzer: { id: "future-analyzer", version: "9" } }),
    ]);
    expect(root.textContent).toContain(
      `Latest indexed: ${sha(4).slice(0, 7)} · unknown · indexed unknown · last used unknown`,
    );
  });

  it("does not show a freshness claim it cannot know offline", async () => {
    const root = await page([entry(5)]);
    expect(root.textContent).not.toMatch(/up to date|out of date|stale|latest commit/i);
  });

  it("shows no inventory line for an empty store and still says nothing is stored", async () => {
    const root = await page([]);
    expect(root.textContent).not.toContain("Latest indexed");
    expect(root.textContent).toContain("No indexes are stored.");
  });

  it("keeps a hostile analyzer id out of the page text", async () => {
    const hostile = '<script>globalThis.__pwned = 1</script>"><img src=x>';
    const root = await page([entry(6, {}, { analyzer: { id: hostile, version: "1" } })]);
    expect(root.querySelector("script,img")).toBeNull();
    expect((globalThis as { __pwned?: number }).__pwned).toBeUndefined();
    expect(root.textContent).toContain("· unknown ·");
  });
});
