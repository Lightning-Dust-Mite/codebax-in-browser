// Identity binding for snapshot acquisition (threat model T3, CIB-26). Pure and network-free.
//
// An archive is only ever trusted as the commit the CALLER already verified (`identifyCommit` / the service worker's own API
// resolution). The tarball's wrapper directory carries the commit SHA it was built from; this module checks that it is the SHA
// that was requested, so a redirect, a cache mix-up or a hostile mirror cannot make the analyzer answer for another commit.
// Nothing here reads a SHA from page DOM text: callers hand over the verified values.

import type { SnapshotKey } from "../snapshot";

/** The verified identity an acquisition is bound to and that every outcome carries back. */
export type SnapshotIdentity = {
  host: "github.com";
  /** Numeric repository id from the API: survives renames and transfers. */
  repoId: number;
  /** Full 40-hex commit SHA (lower case). */
  sha: string;
  owner: string;
  repo: string;
};

export type IdentityInput = { repoId: number; sha: string; owner: string; repo: string };

// Same shapes as fetcher.ts (`codeloadUrl`), restated here on purpose: importing the fetcher would put network-capable code
// into the analyzer bundle, which must have none (founder decision 2026-12-03, no analyzer-worker network access).
const SHA = /^[0-9a-f]{40}$/;
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;

/** An identity, or null when any field is not usable (non-positive id, short or upper-case SHA, owner/repo that fail the codeload rules). */
export function makeSnapshotIdentity(input: IdentityInput): SnapshotIdentity | null {
  if (!Number.isSafeInteger(input.repoId) || input.repoId <= 0) return null;
  const { owner, repo, sha } = input;
  if (owner.length > 39 || !OWNER.test(owner) || !REPO.test(repo) || repo === "." || repo === ".." || !SHA.test(sha))
    return null;
  return { host: "github.com", repoId: input.repoId, sha: input.sha, owner: input.owner, repo: input.repo };
}

/** Same identity re-checked at runtime: the type alone does not stop a hand-built object. */
export function isValidIdentity(identity: SnapshotIdentity): boolean {
  return (
    (identity.host as string) === "github.com" &&
    makeSnapshotIdentity({
      repoId: identity.repoId,
      sha: identity.sha,
      owner: identity.owner,
      repo: identity.repo,
    }) !== null
  );
}

/** Does this identity describe the same source as a shard key (host, repo id and commit; analyzer fields are not source)? */
export function identityMatchesKey(identity: SnapshotIdentity, key: SnapshotKey): boolean {
  return identity.host === key.host && identity.repoId === key.repoId && identity.sha === key.sha;
}

const ROOT = /^(.+)-([0-9a-f]{40})$/;

/**
 * Is `root` (the archive's single top-level directory) the wrapper of THIS commit? It must end in `-<40 hex>` and that SHA
 * must equal the requested one exactly. The part before it (`repo` or `owner-repo`, depending on GitHub's endpoint, and subject
 * to renames) is deliberately not compared: it carries no commit identity and checking it would refuse legitimate renamed repos.
 */
export function rootMatchesSha(root: string, sha: string): boolean {
  const m = ROOT.exec(root);
  return m !== null && m[2] === sha;
}
