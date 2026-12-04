// End to end through the production wiring (background.ts): handleMessage + the REAL loadSnapshot + the verified extractor,
// with only the network faked (a codeload response carrying a crafted tarball).
import { describe, expect, it } from "vitest";
import { entry, gzip, repoTarball, tarball } from "../tests/support/tarWriter";
import type { GithubApi } from "./refResolver";
import { loadSnapshot } from "./snapshotLoader";
import { handleMessage, type SwDeps } from "./swHandler";

const SHA = "c".repeat(40);
const OTHER = "d".repeat(40);
const PAGE = `https://github.com/o/r/blob/${SHA}/src/x.ts`;
const sender = { id: "ext", url: PAGE, frameId: 0, tab: {} };
const api: GithubApi = {
  repoId: async () => ({ ok: true, value: 77 }),
  isCommit: async () => ({ ok: true, value: true }),
  matchingHeads: async () => ({ ok: true, value: { heads: [], complete: true } }),
  matchingTags: async () => ({ ok: true, value: { heads: [], complete: true } }),
  pin: () => undefined,
};

function deps(body: Uint8Array, urls: string[]): SwDeps {
  const fetchFn = (async (input: Parameters<typeof fetch>[0]) => {
    urls.push(String(input));
    const res = new Response(body as BlobPart, { status: 200 });
    Object.defineProperty(res, "url", { value: String(input) });
    return res;
  }) as typeof fetch;
  return {
    createApi: () => api,
    load: (identity, options) => loadSnapshot(identity, { ...options, fetch: { fetchFn } }),
    analyze: async () => ({ status: "complete", indexed: 1, skipped: 0, cached: false }),
    runtimeId: "ext",
  };
}

describe("service worker, production path", () => {
  it("answers identity and coverage only for a good archive of the verified commit", async () => {
    const urls: string[] = [];
    const answer = await handleMessage(
      deps(repoTarball(`r-${SHA}`, { "src/x.ts": "x = 1\n", "README.md": "hi" }), urls),
      { kind: "defShard", href: PAGE },
      sender,
    );
    expect(urls).toEqual([`https://codeload.github.com/o/r/tar.gz/${SHA}`]);
    expect(answer).toMatchObject({
      ok: true,
      identity: { repoId: 77, sha: SHA },
      coverage: { complete: true, keptFiles: 1 },
    });
    expect(JSON.stringify(answer)).not.toContain("x = 1");
    expect("files" in answer).toBe(false);
  });

  it("does not download anything for a Python file and says so explicitly", async () => {
    const urls: string[] = [];
    const href = `https://github.com/o/r/blob/${SHA}/src/x.py`;
    const answer = await handleMessage(
      deps(repoTarball(`r-${SHA}`, { "src/x.py": "x = 1\n" }), urls),
      { kind: "defShard", href },
      { ...sender, url: href },
    );
    expect(urls).toEqual([]);
    expect(answer).toMatchObject({
      ok: true,
      analysisStatus: "unavailable",
      analysis: { status: "unavailable", reason: "unsupported-language" },
    });
  });

  it("refuses with load-failed/wrong-commit when the archive belongs to another commit", async () => {
    const answer = await handleMessage(
      deps(repoTarball(`r-${OTHER}`, { "src/x.ts": "x = 1\n" }), []),
      { kind: "defShard", href: PAGE },
      sender,
    );
    expect(answer).toEqual({ ok: false, reason: "load-failed", detail: "wrong-commit" });
  });

  it("reports a partial archive (source-named symlink) as coverage.complete === false and never echoes archive paths", async () => {
    const gz = gzip(
      tarball([
        entry({ name: `r-${SHA}/`, type: "5" }),
        entry({ name: `r-${SHA}/EVIL-<img onerror=x>.py`, type: "2", linkname: "/etc/passwd" }),
        entry({ name: `r-${SHA}/src/x.ts`, body: "x = 1\n" }),
      ]),
    );
    const answer = await handleMessage(deps(gz, []), { kind: "defShard", href: PAGE }, sender);
    expect(answer).toMatchObject({ ok: true, coverage: { complete: false, droppedByReason: { symlink: 1 } } });
    if (!answer.ok) return;
    const reported: object = answer.coverage ?? {}; // defined: the toMatchObject above requires it
    expect("skipped" in reported).toBe(false);
    expect("skippedTruncated" in reported).toBe(false);
    expect(JSON.stringify(answer)).not.toContain("EVIL");
  });
});
