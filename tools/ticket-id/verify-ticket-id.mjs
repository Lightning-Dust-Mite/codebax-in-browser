#!/usr/bin/env node
// Verifies that a Jira key really names the work it is about to be used for (CIB-147).
// Dependency-free. Credentials come from the environment only and are never printed.
//   node tools/ticket-id/verify-ticket-id.mjs <KEY> "<intent summary words>"
//   node tools/ticket-id/verify-ticket-id.mjs --check-pr <number>
// Exit codes: 0 match, 1 mismatch or issue not found, 2 BLOCKED (credentials or network unavailable), 64 usage.
import { execFile } from "node:child_process";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

export const EXIT = { MATCH: 0, MISMATCH: 1, BLOCKED: 2, USAGE: 64 };
export const KEY_PATTERN = /^[A-Z][A-Z0-9]+-[1-9][0-9]*$/;
const REQUIRED_ENV = ["JIRA_BASE_URL", "JIRA_EMAIL", "JIRA_API_TOKEN"];
const STOPWORDS = new Set(["the", "and", "for", "with", "from", "into", "that", "this", "are", "not", "per", "via"]);
const INTENT_COVERAGE = 0.5;

/** Lower-case word stems of a text, without `[tag]` prefixes, stopwords and very short words. */
export function tokens(text) {
  const words = String(text)
    .replace(/\[[^\]]*\]/g, " ")
    .toLowerCase()
    .match(/[a-z0-9]+/g);
  const stems = (words ?? [])
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w))
    .map((w) => w.replace(/(x|ch|sh)es$/, "$1").replace(/([^s])s$/, "$1"));
  return [...new Set(stems)];
}

/** Share of the intent's tokens that also occur in the summary. */
export function compareSummary(summary, intent) {
  const want = tokens(intent);
  const have = new Set(tokens(summary));
  const shared = want.filter((t) => have.has(t));
  return { shared, wanted: want.length, coverage: want.length === 0 ? 0 : shared.length / want.length };
}

export function missingEnv(env) {
  return REQUIRED_ENV.filter((name) => !env[name]);
}

/** Fetches summary, type, status and parent of one issue. Throws an Error whose message never contains credentials. */
export async function fetchIssue(key, env, fetchImpl = globalThis.fetch) {
  if (!KEY_PATTERN.test(key)) throw Object.assign(new Error(`not a Jira key: ${key}`), { code: "usage" });
  const base = env.JIRA_BASE_URL.replace(/\/+$/, "");
  const auth = Buffer.from(`${env.JIRA_EMAIL}:${env.JIRA_API_TOKEN}`).toString("base64");
  let res;
  try {
    res = await fetchImpl(`${base}/rest/api/3/issue/${key}?fields=summary,issuetype,status,parent`, {
      headers: { Authorization: `Basic ${auth}`, Accept: "application/json" },
    });
  } catch {
    throw Object.assign(new Error("Jira is unreachable (network error)"), { code: "blocked" });
  }
  if (res.status === 404) throw Object.assign(new Error(`${key} does not exist in Jira`), { code: "missing" });
  if (res.status === 401 || res.status === 403) {
    throw Object.assign(new Error(`Jira refused the credentials (HTTP ${res.status})`), { code: "blocked" });
  }
  if (!res.ok) throw Object.assign(new Error(`Jira answered HTTP ${res.status}`), { code: "blocked" });
  const body = await res.json();
  const f = body.fields ?? {};
  return {
    key: body.key ?? key,
    summary: String(f.summary ?? ""),
    type: f.issuetype?.name ?? "",
    status: f.status?.name ?? "",
    parent: f.parent?.key ?? "",
  };
}

/** Verifies one key against an intent. Returns { exit, lines }. */
export async function verifyKey(key, intent, env, fetchImpl) {
  const issue = await fetchIssue(key, env, fetchImpl);
  const { shared, wanted, coverage } = compareSummary(issue.summary, intent);
  const head = `${issue.key} [${issue.status}] ${issue.summary}`;
  if (wanted > 0 && coverage >= INTENT_COVERAGE) {
    return { exit: EXIT.MATCH, lines: [`MATCH ${head}`, `shared words: ${shared.join(", ")}`] };
  }
  return {
    exit: EXIT.MISMATCH,
    lines: [
      `MISMATCH ${head}`,
      `intent: ${intent}`,
      `shared words: ${shared.length ? shared.join(", ") : "none"} (${shared.length}/${wanted}, need ${INTENT_COVERAGE * 100}%)`,
      "Do not assign this key. Find the right ticket, or create one first and read it back.",
    ],
  };
}

/** Pulls the keys a PR claims: title `[KEY]`, `Jira:` body line and `<version>/<KEY>/...` branch. */
export function prClaims(pr) {
  const find = (text) => /\b([A-Z][A-Z0-9]+-[1-9][0-9]*)\b/.exec(text ?? "")?.[1] ?? null;
  const titleKey = /^\[([A-Z][A-Z0-9]+-[1-9][0-9]*)\]/.exec(pr.title ?? "")?.[1] ?? null;
  const jiraLine = (pr.body ?? "").split("\n").find((l) => /^Jira:/i.test(l.trim()));
  const branchKey = (pr.headRefName ?? "").split("/").map(find).find(Boolean) ?? null;
  const titleText = (pr.title ?? "").replace(/^\[[^\]]*\]\s*/, "").replace(/^[^(:]*\([^)]*\):\s*/, "");
  return { titleKey, jiraKey: jiraLine ? find(jiraLine) : null, branchKey, titleText };
}

/** Checks one PR: key consistency across title, `Jira:` line and branch, and title text against the Jira summary. */
export async function checkPr(pr, env, fetchImpl) {
  const { titleKey, jiraKey, branchKey, titleText } = prClaims(pr);
  const problems = [];
  if (!titleKey) problems.push("title has no leading [KEY]");
  if (!jiraKey) problems.push("body has no `Jira: KEY` line");
  if (titleKey && jiraKey && titleKey !== jiraKey)
    problems.push(`title key ${titleKey} differs from Jira line ${jiraKey}`);
  if (titleKey && branchKey && titleKey !== branchKey)
    problems.push(`branch key ${branchKey} differs from title key ${titleKey}`);
  const lines = [];
  if (titleKey) {
    const issue = await fetchIssue(titleKey, env, fetchImpl);
    const { shared } = compareSummary(issue.summary, titleText);
    lines.push(`${issue.key} [${issue.status}] ${issue.summary}`);
    if (shared.length === 0) problems.push(`PR title shares no words with the summary of ${titleKey}`);
  }
  if (problems.length === 0) return { exit: EXIT.MATCH, lines: ["MATCH", ...lines] };
  return { exit: EXIT.MISMATCH, lines: ["MISMATCH", ...lines, ...problems.map((p) => `- ${p}`)] };
}

const run = promisify(execFile);
async function ghPr(number) {
  const { stdout } = await run("gh", ["pr", "view", String(number), "--json", "title,body,headRefName"]);
  return JSON.parse(stdout);
}

export async function main(argv, env, deps = {}) {
  const out = deps.out ?? ((l) => console.log(l));
  const err = deps.err ?? ((l) => console.error(l));
  const usage = () => {
    err('usage: verify-ticket-id.mjs <KEY> "<intent summary words>" | --check-pr <number>');
    return EXIT.USAGE;
  };
  const prMode = argv[0] === "--check-pr";
  if (prMode ? argv.length !== 2 || !/^[1-9][0-9]*$/.test(argv[1]) : argv.length !== 2 || !KEY_PATTERN.test(argv[0])) {
    return usage();
  }
  const absent = missingEnv(env);
  if (absent.length > 0) {
    err(
      `BLOCKED: set ${absent.join(", ")} to verify against Jira. Until credentials are provisioned, check manually with getJiraIssue.`,
    );
    return EXIT.BLOCKED;
  }
  try {
    const result = prMode
      ? await checkPr(await (deps.ghPr ?? ghPr)(argv[1]), env, deps.fetch)
      : await verifyKey(argv[0], argv[1], env, deps.fetch);
    for (const line of result.lines) out(line);
    return result.exit;
  } catch (e) {
    err(`${e.code === "blocked" ? "BLOCKED" : "FAIL"}: ${e.message}`);
    return e.code === "blocked" ? EXIT.BLOCKED : EXIT.MISMATCH;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2), process.env);
}
