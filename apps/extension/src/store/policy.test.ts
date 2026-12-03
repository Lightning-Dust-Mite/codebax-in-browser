import { describe, expect, it } from "vitest";
import { bytesByRepository, evictionPlan, type PolicyEntry, totalBytes } from "./policy";

const e = (id: string, bytes: number, lastUsed: number, repoId = 1): PolicyEntry => ({ id, repoId, bytes, lastUsed });
const none = new Set<string>();

describe("accounting", () => {
  it("sums bytes in total and per repository", () => {
    const entries = [e("a", 10, 1, 1), e("b", 5, 2, 1), e("c", 7, 3, 2)];
    expect(totalBytes(entries)).toBe(22);
    expect(Object.fromEntries(bytesByRepository(entries))).toEqual({ 1: 15, 2: 7 });
    expect(totalBytes([])).toBe(0);
  });
});

describe("evictionPlan", () => {
  it("evicts nothing when the total fits", () => {
    expect(evictionPlan([e("a", 10, 1)], 10, none)).toEqual({ evict: [], remainingBytes: 10, fits: true });
  });

  it("evicts least recently used first and stops as soon as the budget is met", () => {
    const entries = [e("new", 10, 30), e("old", 10, 10), e("mid", 10, 20)];
    expect(evictionPlan(entries, 20, none)).toEqual({ evict: ["old"], remainingBytes: 20, fits: true });
    expect(evictionPlan(entries, 10, none).evict).toEqual(["old", "mid"]);
  });

  it("never evicts an in-use snapshot, even the oldest, and reports when the budget cannot be met", () => {
    const entries = [e("pinned", 10, 1), e("other", 10, 2)];
    const plan = evictionPlan(entries, 0, new Set(["pinned"]));
    expect(plan.evict).toEqual(["other"]);
    expect(plan).toMatchObject({ remainingBytes: 10, fits: false });
  });

  it("is deterministic on equal lastUsed (ties by id) and does not mutate its input", () => {
    const entries = [e("b", 1, 5), e("a", 1, 5)];
    const copy = structuredClone(entries);
    expect(evictionPlan(entries, 0, none).evict).toEqual(["a", "b"]);
    expect(entries).toEqual(copy);
  });

  it("treats a negative budget as zero", () => {
    expect(evictionPlan([e("a", 1, 1)], -5, none)).toMatchObject({ evict: ["a"], fits: true });
  });
});
