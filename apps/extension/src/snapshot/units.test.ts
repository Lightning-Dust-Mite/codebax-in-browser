import { describe, expect, it } from "vitest";
import { gzip } from "../../tests/support/tarWriter";
import { codeloadUrl } from "../fetcher";
import { isAllowlisted } from "./allowlist";
import { gunzipBounded } from "./gunzip";
import { identityMatchesKey, isValidIdentity, makeSnapshotIdentity, rootMatchesSha } from "./identity";

const SHA = "0123456789abcdef0123456789abcdef01234567";

async function drain(s: ReadableStream<Uint8Array>): Promise<number | "error"> {
  const r = s.getReader();
  let n = 0;
  try {
    for (;;) {
      const x = await r.read();
      if (x.done) return n;
      n += x.value.length;
    }
  } catch {
    return "error";
  }
}

describe("isAllowlisted", () => {
  it.each([
    "a.ts",
    "a.tsx",
    "a.mts",
    "a.cts",
    "x/y.d.ts",
    "a.js",
    "a.jsx",
    "a.mjs",
    "a.cjs",
    "a.py",
    "a.pyi",
    "package.json",
    "pkg/tsconfig.json",
    "tsconfig.base.json",
    "x/jsconfig.json",
  ])("keeps %s", (p) => expect(isAllowlisted(p)).toBe(true));
  it.each([
    "a.json",
    "data/package.json.bak",
    "xpackage.json",
    "a.TS",
    "a.ts.txt",
    "a.pyc",
    "a.so",
    "a.wasm",
    "node_modules/.bin/tsc",
    "Makefile",
    "a.md",
    "a.sh",
    "tsconfig.json/x",
    ".env",
  ])("drops %s", (p) => expect(isAllowlisted(p)).toBe(false));
});

describe("identity", () => {
  it("builds only from a usable repo id, owner/repo and 40-hex lower-case SHA", () => {
    expect(makeSnapshotIdentity({ repoId: 1, sha: SHA, owner: "o", repo: "r" })).toEqual({
      host: "github.com",
      repoId: 1,
      sha: SHA,
      owner: "o",
      repo: "r",
    });
    for (const bad of [
      { repoId: 0, sha: SHA, owner: "o", repo: "r" },
      { repoId: 1.5, sha: SHA, owner: "o", repo: "r" },
      { repoId: Number.NaN, sha: SHA, owner: "o", repo: "r" },
      { repoId: 1, sha: SHA.slice(1), owner: "o", repo: "r" },
      { repoId: 1, sha: SHA.toUpperCase(), owner: "o", repo: "r" },
      { repoId: 1, sha: SHA, owner: "o/../x", repo: "r" },
      { repoId: 1, sha: SHA, owner: "o", repo: ".." },
    ])
      expect(makeSnapshotIdentity(bad)).toBeNull();
  });
  it("agrees with the fetcher's codeloadUrl on what a valid owner, repo and SHA are (the regexes are restated, not imported)", () => {
    const owners = ["o", "octo-cat", "-x", "x-", "a".repeat(40), "o/../x", "", "o_o"];
    const repos = ["r", "r.js", ".", "..", "a b", "r".repeat(101), "", "r_x-y.z"];
    const shas = [SHA, SHA.toUpperCase(), SHA.slice(1), `${SHA}0`, ""];
    for (const owner of owners)
      for (const repo of repos)
        for (const sha of shas)
          expect(makeSnapshotIdentity({ repoId: 1, sha, owner, repo }) !== null).toBe(
            codeloadUrl(owner, repo, sha) !== null,
          );
  });
  it("re-validates a hand-built identity and matches only the same host, repo id and commit", () => {
    const id = makeSnapshotIdentity({ repoId: 1, sha: SHA, owner: "o", repo: "r" });
    if (id === null) throw new Error("unreachable");
    expect(isValidIdentity({ ...id, host: "evil.example" as "github.com" })).toBe(false);
    const key = {
      host: "github.com" as const,
      repoId: 1,
      sha: SHA,
      configFingerprint: "c",
      analyzer: { id: "a", version: "1" },
      schemaVersion: 1,
    };
    expect(identityMatchesKey(id, key)).toBe(true);
    expect(identityMatchesKey(id, { ...key, repoId: 2 })).toBe(false);
    expect(identityMatchesKey(id, { ...key, sha: SHA.replace("0", "1") })).toBe(false);
  });
  it("rootMatchesSha needs the exact SHA as the final -<40 hex> component", () => {
    expect(rootMatchesSha(`repo-${SHA}`, SHA)).toBe(true);
    expect(rootMatchesSha(`o-r-${SHA}`, SHA)).toBe(true);
    expect(rootMatchesSha(`-${SHA}`, SHA)).toBe(false);
    expect(rootMatchesSha(SHA, SHA)).toBe(false);
    expect(rootMatchesSha(`repo-${SHA}x`, SHA)).toBe(false);
    expect(rootMatchesSha(`repo-${SHA.slice(0, 39)}f`, SHA)).toBe(false);
  });
});

describe("gunzipBounded", () => {
  const limits = { maxOutputBytes: 1_000_000, maxRatio: 10, ratioGraceBytes: 1000 };
  it("passes data under the caps through unchanged", async () => {
    const data = new Uint8Array(500).map((_, i) => i % 251);
    const g = gunzipBounded(gzip(data), limits);
    expect(await drain(g.stream)).toBe(500);
    expect(g.tripped()).toBeNull();
  });
  it("trips the ratio cap and the absolute cap separately and stops delivering at the cap", async () => {
    const ratio = gunzipBounded(gzip(new Uint8Array(500_000)), limits);
    expect(await drain(ratio.stream)).toBe("error");
    expect(ratio.tripped()).toBe("ratio");
    expect(ratio.inflatedBytes()).toBeLessThanOrEqual(Math.max(1000, gzip(new Uint8Array(500_000)).length * 10));
    const abs = gunzipBounded(gzip(new Uint8Array(500_000)), { ...limits, maxRatio: 1e9, maxOutputBytes: 100_000 });
    expect(await drain(abs.stream)).toBe("error");
    expect(abs.tripped()).toBe("output-cap");
    expect(abs.inflatedBytes()).toBe(100_000);
  });
  it("errors without a trip on corrupt input, and on a cancel token", async () => {
    const bad = gunzipBounded(new Uint8Array([1, 2, 3, 4]), limits);
    expect(await drain(bad.stream)).toBe("error");
    expect(bad.tripped()).toBeNull();
    const c = gunzipBounded(gzip(new Uint8Array(100)), limits, { isCancellationRequested: () => true });
    expect(await drain(c.stream)).toBe("error");
    expect(c.tripped()).toBe("cancelled");
  });
});
