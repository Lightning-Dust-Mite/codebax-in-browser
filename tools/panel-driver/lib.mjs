// Pure parts of the native-panel driver (CIB-21, ADR-0001 falsifier 1): query planning, URL building, column mapping and page
// classification. Nothing here touches a browser or the network, so it is unit-tested offline (lib.test.mjs).

export const EVIDENCE_FORMAT = "native-panel-evidence/1";
const BLOB_HOST = "https://github.com";
const SHA = /^[0-9a-f]{40}$/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** Pinned-SHA blob URL for a repo-relative file; throws on anything that is not a 40-hex SHA or an owner/name repo. */
export function blobUrl(repo, sha, file, line) {
  if (!REPO.test(repo)) throw new Error(`bad repo: ${repo}`);
  if (!SHA.test(sha)) throw new Error(`not a 40-hex sha: ${sha}`);
  const path = file.split("/").map(encodeURIComponent).join("/");
  return `${BLOB_HOST}/${repo}/blob/${sha}/${path}#L${line}`;
}

/** Split "file:line:col" (file may contain colons) into its parts. */
export function parseSite(site) {
  const m = /^(.*):(\d+):(\d+)$/.exec(site);
  if (m === null) throw new Error(`bad site: ${site}`);
  return { file: m[1], line: Number(m[2]), col_cp: Number(m[3]) };
}

/**
 * Queries for the first `limit` packets (sorted by packet_id, so the choice is deterministic and independent of file order):
 * one `refs` query at the definition site (the panel lists the references) and up to `usesPerPacket` `def` queries at labelled
 * target sites (the panel answers "where is this defined"). Sites with the label `target` only; neutral labels are not queried.
 */
export function planQueries(doc, { limit, usesPerPacket = 3 }) {
  if (!Array.isArray(doc?.symbols)) throw new Error("labels document has no symbols array");
  const packets = [...doc.symbols]
    .sort((a, b) => (a.packet_id < b.packet_id ? -1 : a.packet_id > b.packet_id ? 1 : 0))
    .slice(0, limit);
  const out = [];
  for (const p of packets) {
    const base = { packet_id: p.packet_id, repo: p.repo, sha: p.sha };
    out.push({
      ...base,
      id: `${p.packet_id}#refs`,
      kind: "refs",
      file: p.def.file,
      line: p.def.line,
      col_cp: p.def.col_cp,
      token: p.def.token,
    });
    const uses = Object.entries(p.labels)
      .filter(([, label]) => label === "target")
      .map(([site]) => site)
      .sort();
    for (const site of uses.slice(0, usesPerPacket)) {
      const { file, line, col_cp } = parseSite(site);
      out.push({
        ...base,
        id: `${p.packet_id}#def:${site}`,
        kind: "def",
        file,
        line,
        col_cp,
        token: p.def.token,
        site,
      });
    }
  }
  return out;
}

/** UTF-16 offset of a 0-based code-point column; null when the column is past the end of the text. */
export function cpToUtf16(text, colCp) {
  let units = 0;
  let cps = 0;
  for (const ch of text) {
    if (cps === colCp) return units;
    units += ch.length;
    cps += 1;
  }
  return cps === colCp ? units : null;
}

/** Offset of the token at the labelled column, or an error reason: the line shown must really carry the token there. */
export function locateToken(rowText, colCp, token) {
  const at = cpToUtf16(rowText, colCp);
  if (at === null) return { error: "column-out-of-range" };
  if (rowText.slice(at, at + token.length) !== token) return { error: "token-mismatch" };
  const before = rowText.slice(0, at);
  const after = rowText.slice(at + token.length);
  if (/[\w$]$/.test(before) || /^[\w$]/.test(after)) return { error: "token-mismatch" };
  return { offset: at };
}

/** Whether a navigation says GitHub is refusing us. Any hit stops the whole run: no retry loop against a rate limit. */
export function classifyNavigation(httpStatus, bodyText) {
  if (!httpStatus) return "no-document-response";
  if (httpStatus === 429) return "rate-limited";
  if (httpStatus === 403 || httpStatus === 401) return "blocked";
  if (httpStatus === 404) return "not-found";
  if (httpStatus >= 500) return "server-error";
  const t = String(bodyText ?? "")
    .slice(0, 4000)
    .toLowerCase();
  if (t.includes("too many requests") || t.includes("rate limit")) return "rate-limited";
  if (t.includes("verify you are human") || t.includes("captcha")) return "blocked";
  return "ok";
}

export const ABORTING = new Set(["rate-limited", "blocked"]);

/** A panel text is usable only when it is the symbols panel; anything else is recorded as such, not guessed at. */
export function isSymbolsPanel(text) {
  return typeof text === "string" && text.split("\n")[0].trim() === "All symbols";
}

/** Delay before the next navigation: the base delay plus deterministic jitter derived from the query index (no RNG, reproducible). */
export function nextDelayMs(baseMs, index) {
  return baseMs + ((index * 7919) % 1000);
}

/** True while another query may run within the query count and time budgets. */
export function withinBudget({ done, maxQueries, startedMs, nowMs, deadlineMs }) {
  return done < maxQueries && nowMs - startedMs < deadlineMs;
}

/** Politeness floor enforced by the driver itself, not only by the workflow inputs. */
export const MIN_DELAY_MS = 3000;

export function checkedDelayMs(baseMs) {
  if (!Number.isInteger(baseMs) || baseMs < MIN_DELAY_MS)
    throw new Error(`DELAY_MS must be an integer >= ${MIN_DELAY_MS}, got ${baseMs}`);
  return baseMs;
}

/** Statuses that count as a failed navigation toward the consecutive-failure abort. */
export const NAV_FAILURES = new Set(["no-document-response", "server-error", "error", "not-found"]);
export const MAX_CONSECUTIVE_FAILURES = 5;

/** Next consecutive-failure count after a query with this status: a failure adds one, anything else resets to zero. */
export function nextFailureStreak(streak, status) {
  return NAV_FAILURES.has(status) ? streak + 1 : 0;
}
