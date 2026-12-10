// SCIP identity gate (CIB-48 part A, acceptance 1). Pure: no network, no process spawn, no repository code, no decoder dependency.
//
// A SCIP index is a claim about some commit. It may be reused only when the claim equals the snapshot the page resolves to:
// exact repo id + commit SHA + config fingerprint + analyzer id/version + schema version (`checkShard`), and every document it
// describes exists in that snapshot with the same size and language. Anything else is rejected, never reused or repaired
// (a `reindex` verdict from `checkShard` is also a rejection here: an imported index cannot be rebuilt in place).
//
// SCIP metadata carries no repository id or commit, so the identity comes from an envelope the CALLER supplies (the verified
// provenance of the download), never from page text. Decoding the protobuf is out of scope: callers hand over the decoded shape.
// Size is verified only for a document that embeds its text (`text`): SCIP carries no content hash, so a document without
// embedded text is checked for path, language and existence in the snapshot, not for content or size.
// Not wired into any entrypoint.

import { isSafePath } from "../pathSafety";
import { checkShard, isWellFormedKey, type KeyField, type SnapshotKey } from "../snapshot";

/** The decoded subset of a SCIP index this gate reads. Fields are optional because the input is untrusted. */
export type ScipIndexView = {
  metadata?: {
    version?: number | undefined;
    toolInfo?: { name?: string | undefined; version?: string | undefined } | undefined;
    projectRoot?: string | undefined;
  };
  documents?:
    | { relativePath?: string | undefined; language?: string | undefined; text?: string | undefined }[]
    | undefined;
};

/** One file of the exact commit snapshot: repo-relative path and byte size. */
export type SnapshotFileEntry = { path: string; size: number };

export type ScipGateOptions = {
  /** The snapshot the page resolved to. */
  wanted: SnapshotKey;
  /** The identity the index was published or produced under, from verified provenance. */
  claimed: SnapshotKey;
  /** Every file of the snapshot. */
  files: readonly SnapshotFileEntry[];
  /** SCIP language name the analyzer indexes (compared case-insensitively). */
  language: string;
  /** Upper bound on the number of documents. */
  maxDocuments: number;
  /** Upper bound on the summed byte size of the documents' snapshot files. */
  maxTotalBytes: number;
};

export type ScipRejection =
  | { reason: "identity-malformed" }
  | { reason: "bad-options" }
  | { reason: "bad-snapshot" }
  | { reason: "identity-mismatch"; mismatched: KeyField[] }
  | { reason: "metadata-missing" }
  | { reason: "tool-info-missing" }
  | { reason: "tool-mismatch"; field: "name" | "version" }
  | { reason: "project-root-mismatch" }
  | { reason: "no-documents" }
  | { reason: "too-many-documents" }
  | { reason: "unsafe-path"; index: number }
  | { reason: "duplicate-document"; path: string }
  | { reason: "unknown-document"; path: string }
  | { reason: "language-mismatch"; path: string }
  | { reason: "size-mismatch"; path: string }
  | { reason: "over-budget" };

export type ScipVerdict = { ok: true; documents: number; bytes: number } | ({ ok: false } & ScipRejection);

const reject = (r: ScipRejection): ScipVerdict => ({ ok: false, ...r });
const utf8 = new TextEncoder();

/** Accept an index only when it provably describes the wanted snapshot; otherwise say exactly why not. Fail closed on every doubt. */
export function checkScipIdentity(index: ScipIndexView, o: ScipGateOptions): ScipVerdict {
  if (!isWellFormedKey(o.wanted) || !isWellFormedKey(o.claimed)) return reject({ reason: "identity-malformed" });
  const verdict = checkShard(o.wanted, o.claimed);
  if (!verdict.ok) return reject({ reason: "identity-mismatch", mismatched: verdict.mismatched });

  const isCount = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
  if (!isCount(o.maxDocuments) || !isCount(o.maxTotalBytes) || typeof o.language !== "string" || o.language === "")
    return reject({ reason: "bad-options" });
  const sizes = new Map<string, number>();
  for (const f of o.files) {
    if (typeof f?.path !== "string" || !isCount(f.size) || sizes.has(f.path)) return reject({ reason: "bad-snapshot" });
    sizes.set(f.path, f.size);
  }

  const m = index.metadata;
  if (m === undefined || m === null || typeof m !== "object") return reject({ reason: "metadata-missing" });
  const t = m.toolInfo;
  if (t === undefined || t === null || typeof t.name !== "string" || typeof t.version !== "string")
    return reject({ reason: "tool-info-missing" });
  if (t.name !== o.wanted.analyzer.id) return reject({ reason: "tool-mismatch", field: "name" });
  if (t.version !== o.wanted.analyzer.version) return reject({ reason: "tool-mismatch", field: "version" });
  // A project root without any 40-hex id is ACCEPTED (real scip-typescript roots are file:// paths): identity then rests entirely
  // on the caller's claimed key. A root that names any other 40-hex id (alone or beside the right one) is rejected.
  if (m.projectRoot !== undefined) {
    if (typeof m.projectRoot !== "string") return reject({ reason: "project-root-mismatch" });
    const shas = m.projectRoot.toLowerCase().match(/[0-9a-f]{40}/g) ?? [];
    if (shas.some((s) => s !== o.wanted.sha)) return reject({ reason: "project-root-mismatch" });
  }

  const docs = index.documents;
  if (!Array.isArray(docs) || docs.length === 0) return reject({ reason: "no-documents" });
  if (docs.length > o.maxDocuments) return reject({ reason: "too-many-documents" });

  const seen = new Set<string>();
  const language = o.language.toLowerCase();
  let bytes = 0;
  for (const [i, d] of docs.entries()) {
    const p = d?.relativePath;
    if (!isSafePath(p)) return reject({ reason: "unsafe-path", index: i });
    if (seen.has(p)) return reject({ reason: "duplicate-document", path: p });
    seen.add(p);
    const size = sizes.get(p);
    if (size === undefined) return reject({ reason: "unknown-document", path: p });
    if (typeof d.language !== "string" || d.language.toLowerCase() !== language)
      return reject({ reason: "language-mismatch", path: p });
    if (d.text !== undefined && (typeof d.text !== "string" || utf8.encode(d.text).length !== size))
      return reject({ reason: "size-mismatch", path: p });
    bytes += size;
    if (bytes > o.maxTotalBytes) return reject({ reason: "over-budget" });
  }
  return { ok: true, documents: docs.length, bytes };
}
