import { type DefShard, FLAG_ABSTAIN, FLAG_EXTERNAL } from "../src/defShard";

/** Line 2 [4,9) -> b.py:7:4 (definition); line 3 [0,3) abstain; line 4 [0,3) external. Paths are a.py (own file) and b.py. */
export function sampleShard(own = "a.py"): DefShard {
  return {
    paths: [own, "b.py"],
    occ: Uint32Array.of(2, 4, 9, 3, 0, 3, 4, 0, 3),
    targets: Uint32Array.of(1, 7, 4, 0, 0, 0, 0, 0, 0),
    flags: Uint8Array.of(0, FLAG_ABSTAIN, FLAG_EXTERNAL),
  };
}

/** The commit a fixture reply claims to answer for (a reply must name it: 40 lower-case hex). */
export const REPLY_SHA = "0123456789abcdef0123456789abcdef01234567";

export function indexedReply(bytes: Uint8Array, path = "a.py", size = bytes.length, sha = REPLY_SHA) {
  return { ok: true, status: "indexed", sha, path, size, data: Buffer.from(bytes).toString("base64") };
}
