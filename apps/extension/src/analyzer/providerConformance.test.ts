// Language-neutral provider conformance (CIB-120, ADR-0018 section 7). The rules live in tests/support/providerConformance.ts and name
// no language. They run here against (1) the real offscreen dispatcher with the real TypeScript analyzer and the real Python driver
// around the FAKE test engine (the real Pyright engine is not run here), and (2) deliberately broken fake registries: every rule must
// be shown to FAIL a provider that violates it, so a rule that checks nothing cannot pass.
import { describe, expect, it } from "vitest";
import { FROM_SW, fakePort, key, RUNTIME_ID, SW_URL } from "../../tests/support/analyzerPort";
import { RULES, type Subject, type WireMsg } from "../../tests/support/providerConformance";
import { fakeEngine } from "../../tests/support/pyFakeEngine";
import { loadLibFiles, snapshotOf } from "../../tests/support/tsLibs";
import { indexPySnapshot } from "../indexer/py/indexSnapshot";
import { analyze } from "../indexer/ts/analyzerHost";
import { startOffscreenHandler } from "../indexer/ts/offscreenHandler";
import { PY_ANALYZER, TS_ANALYZER } from "./analysisKey";
import { CHANNEL, PROTOCOL_VERSION } from "./protocol";

const FIXTURE: Record<string, Record<string, string>> = {
  typescript: { "util.ts": "export function helper() {}\n", "app.ts": 'import { helper } from "./util";\nhelper();\n' },
  javascript: {
    "util.js": "export function helper() {}\n",
    "app.js": 'import { helper } from "./util.js";\nhelper();\n',
  },
  python: { "util.py": "def helper():\n    pass\n", "app.py": "from util import helper\nhelper()\n" },
};

const TERMINAL = new Set(["result", "cancel-ack", "error"]);

/** The real offscreen handler, with every provider wrapped in a spy. Nothing is stubbed except where a spy records the call. */
function realSubject(): Subject {
  const port = fakePort();
  const queue: (() => void)[] = [];
  const loaded: string[] = [];
  let assets = 0;
  const failing = new Map<string, "throw" | "reject">();
  const cancelled = new Set<string>();
  const take = (language: string): "throw" | "reject" | undefined => {
    const f = failing.get(language);
    failing.delete(language);
    return f;
  };
  startOffscreenHandler({
    port,
    runtimeId: RUNTIME_ID,
    swUrl: SW_URL,
    schedule: (fn) => void queue.push(fn),
    resolveRef: () => null,
    getLibFiles: () => {
      assets++;
      return loadLibFiles();
    },
    analyze: (req) => {
      loaded.push(TS_ANALYZER.id);
      const f = take(req.language);
      if (f === "throw") throw new Error("secret detail /home/x");
      if (f === "reject") return Promise.reject(new Error("secret detail /home/x"));
      return analyze(req);
    },
    python: {
      analyze: (id, req) => {
        loaded.push(PY_ANALYZER.id);
        const f = take("python");
        if (f === "throw") throw new Error("secret detail /home/x");
        if (f === "reject") return Promise.reject(new Error("secret detail /home/x"));
        const out = indexPySnapshot(req.files, fakeEngine, {
          cancel: { isCancellationRequested: () => cancelled.has(id) },
        });
        if (out.status === "cancelled") return Promise.resolve({ status: "cancelled" });
        if (out.status !== "complete") return Promise.resolve({ status: "unavailable", reason: "analyzer-error" });
        return Promise.resolve({ status: "complete", cacheable: true, shards: out.shards, coverage: out.coverage });
      },
      cancel: (id) => {
        cancelled.add(id);
        return true;
      },
    },
  });
  return {
    registered: [
      { language: "typescript", provider: TS_ANALYZER.id },
      { language: "javascript", provider: TS_ANALYZER.id },
      { language: "python", provider: PY_ANALYZER.id },
    ],
    send(id, language) {
      const files = FIXTURE[language] ?? { "a.rb": "x" };
      port.deliver(
        {
          channel: CHANNEL,
          v: PROTOCOL_VERSION,
          type: "analyze",
          id,
          key: key(),
          language,
          files: { kind: "bytes", entries: [...snapshotOf(files)].map(([path, bytes]) => ({ path, bytes })) },
          inputComplete: true,
        },
        FROM_SW,
      );
    },
    cancel(id) {
      port.deliver({ channel: CHANNEL, v: PROTOCOL_VERSION, type: "cancel", id }, FROM_SW);
    },
    async flush() {
      for (let i = 0; i < 50; i++) {
        for (const fn of queue.splice(0)) fn();
        await new Promise((r) => setTimeout(r, 0));
      }
    },
    terminals: (id) => (port.sent as WireMsg[]).filter((m) => m.id === id && TERMINAL.has(m.type)),
    loaded: () => [...loaded],
    assetsRequested: () => assets,
    failNext: (language, mode) => void failing.set(language, mode),
  };
}

/**
 * A small correct in-memory registry, with one switchable flaw. The unflawed one must pass every rule (so a rule is not vacuously red);
 * each flaw must make exactly its rule fail.
 */
type Flaw =
  | "fallback"
  | "dropsRegistered"
  | "inheritedLookup"
  | "eagerLoad"
  | "initOnUnknown"
  | "assetsOnUnknown"
  | "crossLanguageLeak"
  | "sharedAcrossSubjects"
  | "ignoreCancel"
  | "doubleTerminal"
  | "errorLeak"
  | "unstableUnsupported"
  | "aliasLoadsAll";

const shared = { n: 0 };

function fakeSubject(flaw?: Flaw): Subject {
  const providers: Record<string, string> = { alpha: "prov-a", beta: "prov-b", gamma: "prov-a" };
  const loaded: string[] = [];
  const sent: WireMsg[] = [];
  const jobs: { id: string; language: string }[] = [];
  const cancelled = new Set<string>();
  const failing = new Map<string, "throw" | "reject">();
  const done = new Set<string>();
  let assets = 0;
  let state = 0;
  let calls = 0;
  const load = (p: string): void => void loaded.push(p);
  if (flaw === "eagerLoad") load("prov-a");
  const emit = (m: WireMsg): void => void sent.push({ channel: CHANNEL, v: PROTOCOL_VERSION, ...m });
  const resolve = (language: string): string | undefined => {
    if (flaw === "inheritedLookup") return language in providers ? (providers[language] ?? "prov-a") : undefined;
    if (flaw === "dropsRegistered") return undefined;
    if (flaw === "fallback") return providers[language] ?? "prov-a";
    return Object.hasOwn(providers, language) ? providers[language] : undefined;
  };
  return {
    registered: Object.entries(providers).map(([language, provider]) => ({ language, provider })),
    send(id, language) {
      jobs.push({ id, language });
    },
    cancel(id) {
      cancelled.add(id);
      if (flaw === "ignoreCancel") return;
      if (done.has(id)) return;
      if (jobs.some((j) => j.id === id)) {
        jobs.splice(0, jobs.length, ...jobs.filter((j) => j.id !== id));
        done.add(id);
        emit({ type: "cancel-ack", id });
      }
    },
    async flush() {
      for (const { id, language } of jobs.splice(0)) {
        done.add(id);
        const p = resolve(language);
        if (p === undefined) {
          if (flaw === "initOnUnknown") load("prov-a");
          if (flaw === "assetsOnUnknown") assets++;
          calls++;
          const reason = flaw === "unstableUnsupported" && calls % 2 === 0 ? "analyzer-error" : "unsupported-language";
          emit({
            type: "result",
            id,
            verdict: { status: "unavailable", reason, ...(flaw === "unstableUnsupported" ? { n: calls } : {}) },
          });
          continue;
        }
        load(p);
        if (flaw === "aliasLoadsAll") for (const q of new Set(Object.values(providers))) load(q);
        if (flaw === "sharedAcrossSubjects") shared.n++;
        if (flaw === "crossLanguageLeak") state++;
        const f = failing.get(language);
        failing.delete(language);
        if (f !== undefined) {
          emit({ type: "error", id, code: "internal", ...(flaw === "errorLeak" ? { message: "boom /home/x" } : {}) });
          continue;
        }
        if (flaw === "ignoreCancel" && cancelled.has(id)) {
          emit({ type: "result", id, verdict: { status: "complete", shards: [] } });
          continue;
        }
        const bytes = new Uint8Array([1, 2, 3]);
        const verdict = {
          status: "complete",
          shards: [{ path: "a", bytes }],
          ...(flaw === "sharedAcrossSubjects" ? { n: shared.n } : {}),
          ...(flaw === "crossLanguageLeak" ? { n: state } : {}),
        };
        emit({ type: "result", id, verdict });
        if (flaw === "doubleTerminal") emit({ type: "result", id, verdict });
      }
    },
    terminals: (id) => sent.filter((m) => m.id === id && TERMINAL.has(m.type)),
    loaded: () => [...loaded],
    assetsRequested: () => assets,
    failNext: (language, mode) => void failing.set(language, mode),
  };
}

describe("provider conformance rules: real dispatcher (TypeScript, JavaScript, Python via the fake engine)", () => {
  it.each(RULES)(
    "$name",
    async (rule) => {
      await rule.check(realSubject);
    },
    60_000,
  );
});

describe("provider conformance rules: a correct fake registry passes every rule", () => {
  it.each(RULES)("$name", async (rule) => {
    await rule.check(() => fakeSubject());
  });
});

// Each flaw names the rule(s) that must reject it. A flaw that no rule rejects would mean a rule checks nothing.
const NEGATIVE: [Flaw, string][] = [
  ["dropsRegistered", "lookup: each registered language"],
  ["fallback", "unsupported: an unknown language id"],
  ["inheritedLookup", "unsupported: an unknown language id"],
  ["eagerLoad", "zero-initialization: constructing a subject"],
  ["initOnUnknown", "zero-initialization: an unknown language"],
  ["assetsOnUnknown", "zero-initialization: an unknown language"],
  ["aliasLoadsAll", "lazy: selecting one language"],
  ["crossLanguageLeak", "isolation: another language's work"],
  ["sharedAcrossSubjects", "isolation: separate subjects"],
  ["ignoreCancel", "cancel: a job cancelled before it starts"],
  ["doubleTerminal", "cancel: cancelling an unknown or finished job"],
  ["errorLeak", "error shape: a provider that throws"],
  ["unstableUnsupported", "error shape: the unsupported and success shapes"],
];

describe("provider conformance rules: negative controls (each broken provider must FAIL its rule)", () => {
  it.each(NEGATIVE)("%s fails %s", async (flaw, rulePrefix) => {
    shared.n = 0;
    const matching = RULES.filter((r) => r.name.startsWith(rulePrefix));
    expect(matching.length).toBeGreaterThan(0);
    for (const rule of matching) await expect(rule.check(() => fakeSubject(flaw))).rejects.toThrow();
  });
  it("covers every rule with at least one negative control", () => {
    for (const rule of RULES) expect(NEGATIVE.some(([, prefix]) => rule.name.startsWith(prefix))).toBe(true);
  });
});
