import { describe, expect, it } from "vitest";
import { repoTarball } from "../tests/support/tarWriter";
import { createGithubApi } from "./githubApi";
import { makeSnapshotIdentity, type SnapshotIdentity } from "./snapshot/identity";
import { loadSnapshot } from "./snapshotLoader";

// CIB-25 negative matrix, redirect rows: a followed redirect may end on an allow-listed host yet name another repository
// or another commit. Synthetic Responses only; nothing touches the network or the disk.

const SHA = "a".repeat(40);
const OTHER = "b".repeat(40);

/** A fetch whose Response reports `finalUrl` as its post-redirect URL, whatever was requested. */
function redirected(finalUrl: string, body: BodyInit): typeof fetch {
  return (async () => {
    const res = new Response(body);
    Object.defineProperty(res, "url", { value: finalUrl });
    return res;
  }) as typeof fetch;
}

describe("githubApi: a redirect that lands on another repository", () => {
  async function pinned(finalUrl: string, body: unknown) {
    let first = true;
    const fetchFn = (async (input: Parameters<typeof fetch>[0]) => {
      const res = new Response(JSON.stringify(first ? { id: 42 } : body));
      Object.defineProperty(res, "url", { value: first ? String(input) : finalUrl });
      first = false;
      return res;
    }) as typeof fetch;
    const api = createGithubApi({ fetchFn });
    expect(await api.repoId("o", "r")).toEqual({ ok: true, value: 42 });
    return api;
  }

  it("control: the pinned repository's own final URL is answered", async () => {
    const api = await pinned(`https://api.github.com/repositories/42/git/commits/${SHA}`, { sha: SHA });
    expect(await api.isCommit("o", "r", SHA)).toEqual({ ok: true, value: true });
  });

  it("refuses a commit check whose final URL is another repository id", async () => {
    const api = await pinned(`https://api.github.com/repositories/999/git/commits/${SHA}`, { sha: SHA });
    expect(await api.isCommit("o", "r", SHA)).toEqual({ ok: false, reason: "error" });
  });

  it("refuses a branch list whose final URL is another repository id", async () => {
    const api = await pinned("https://api.github.com/repositories/999/git/matching-refs/heads/main?per_page=100", [
      { ref: "refs/heads/main", object: { sha: OTHER, type: "commit" } },
    ]);
    expect(await api.matchingHeads("o", "r", "main")).toEqual({ ok: false, reason: "error" });
  });
});

describe("githubApi: redirect rows around the pinned-path check", () => {
  it("an UNPINNED repoId call still follows a rename redirect and returns the new repository identity", async () => {
    const calls: string[] = [];
    const fetchFn = (async (input: Parameters<typeof fetch>[0]) => {
      calls.push(String(input));
      const res = new Response(JSON.stringify({ id: 77 }));
      Object.defineProperty(res, "url", { value: "https://api.github.com/repositories/77" });
      return res;
    }) as typeof fetch;
    expect(await createGithubApi({ fetchFn }).repoId("o", "old-name")).toEqual({ ok: true, value: 77 });
    expect(calls).toEqual(["https://api.github.com/repos/o/old-name"]);
  });

  it.each([
    ["an empty", ""],
    ["a missing", undefined],
  ])("a pinned call whose response has %s final URL fails closed", async (_n, url) => {
    let first = true;
    const fetchFn = (async (input: Parameters<typeof fetch>[0]) => {
      const res = new Response(JSON.stringify(first ? { id: 42 } : { sha: SHA }));
      if (!first) Object.defineProperty(res, "url", { value: url });
      else Object.defineProperty(res, "url", { value: String(input) });
      first = false;
      return res;
    }) as typeof fetch;
    const api = createGithubApi({ fetchFn });
    expect(await api.repoId("o", "r")).toEqual({ ok: true, value: 42 });
    expect(await api.isCommit("o", "r", SHA)).toEqual({ ok: false, reason: "error" });
  });
});

describe("loadSnapshot: a redirect to a different commit", () => {
  const id = makeSnapshotIdentity({ repoId: 9, owner: "o", repo: "r", sha: SHA }) as SnapshotIdentity;
  const load = (finalUrl: string, root: string) =>
    loadSnapshot(id, {
      fetch: { fetchFn: redirected(finalUrl, repoTarball(root, { "src/a.py": "x = 1\n" }) as BlobPart) },
    });

  it("control: the requested commit's own URL and wrapper load", async () => {
    expect((await load(`https://codeload.github.com/o/r/tar.gz/${SHA}`, `r-${SHA}`)).ok).toBe(true);
  });

  it("refuses an archive of another commit even when the final URL names that other commit consistently", async () => {
    expect(await load(`https://codeload.github.com/o/r/tar.gz/${OTHER}`, `r-${OTHER}`)).toEqual({
      ok: false,
      reason: "wrong-commit",
    });
  });

  it("refuses an archive of another commit behind a final URL that still names the requested commit", async () => {
    expect(await load(`https://codeload.github.com/o/r/tar.gz/${SHA}`, `r-${OTHER}`)).toEqual({
      ok: false,
      reason: "wrong-commit",
    });
  });
});
