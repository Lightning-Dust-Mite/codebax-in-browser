import { describe, expect, it, vi } from "vitest";
import { loadLibFiles, snapshotOf } from "../../../tests/support/tsLibs";
import { cacheClientVerdict } from "../../analyzer/analysisCache";
import { PY_ANALYZER, TS_ANALYZER } from "../../analyzer/analysisKey";
import type { ClientVerdict } from "../../analyzer/client";
import { CHANNEL, PROTOCOL_VERSION, parseOffscreenToSw } from "../../analyzer/protocol";
import { SNAPSHOT_SCHEMA_VERSION, type SnapshotKey } from "../../snapshot";
import { type AnalyzeVerdict, analyze, cacheVerdict } from "./analyzerHost";
import { toWireVerdict } from "./offscreenHandler";

// ADR-0016 section 6.1: `IndexOutcome.partial.tierA` travels as `serving: 1` on the wire verdict and as the store's serving tag. The
// two cache mirrors (cacheVerdict here, cacheClientVerdict in the service worker) must stay identical.

const libFiles = loadLibFiles();
const KEY: SnapshotKey = {
  host: "github.com",
  repoId: 1,
  sha: "a".repeat(40),
  configFingerprint: "f",
  analyzer: { ...TS_ANALYZER },
  schemaVersion: SNAPSHOT_SCHEMA_VERSION,
};
const PY_KEY: SnapshotKey = { ...KEY, analyzer: { ...PY_ANALYZER } };
const KY_LIKE = {
  "tsconfig.json": JSON.stringify({ extends: "@scope/pkg", include: ["src"] }),
  "src/a.ts": "export function foo() {}\nfoo();\n",
  "src/b.ts": "import { foo } from './a.js';\nfoo();\n",
};
const run = (files: Record<string, string>, inputComplete = true): AnalyzeVerdict =>
  analyze({ language: "typescript", files: snapshotOf(files), inputComplete, libFiles, inferredLib: ["lib.es5.d.ts"] });

const asClient = (v: AnalyzeVerdict): ClientVerdict => {
  if (v.status === "cancelled") throw new Error("cancelled");
  const wire = toWireVerdict(v);
  const parsed = parseOffscreenToSw({
    channel: CHANNEL,
    v: PROTOCOL_VERSION,
    type: "result",
    id: "req-0001-abcdef",
    verdict: wire,
  });
  if (!parsed.ok || parsed.value.type !== "result" || parsed.value.verdict.status === "unavailable")
    throw new Error("wire verdict did not parse");
  return parsed.value.verdict;
};
const store = () => ({ putSnapshot: vi.fn(async () => ({ ok: true as const, deduped: false, evicted: 0 })) });

describe("analyze reports tierA on a partial verdict", () => {
  it("a ky-like build (package extends not in the snapshot, input complete) is eligible", () => {
    const v = run(KY_LIKE);
    expect(v).toMatchObject({ status: "partial", reasons: ["index-partial"], tierA: true });
  });

  it("an incomplete input is never eligible", () => {
    expect(run(KY_LIKE, false)).toMatchObject({ status: "partial", tierA: false });
  });

  it("a partial build with no partial config (a skipped file) is not eligible", () => {
    const v = run({ "src/a.ts": "export const a = 1;\n" }, false);
    expect(v).toMatchObject({ status: "partial", tierA: false });
  });

  it("a complete build carries no tierA", () => {
    const v = run({ "src/a.ts": "export const a = 1;\n" });
    expect(v.status).toBe("complete");
    expect(v).not.toHaveProperty("tierA");
  });
});

describe("toWireVerdict", () => {
  const wire = (v: AnalyzeVerdict) => toWireVerdict(v as Exclude<AnalyzeVerdict, { status: "cancelled" }>);
  it("serving 1 only for an eligible partial verdict", () => {
    expect(wire(run(KY_LIKE))).toMatchObject({ status: "partial", serving: 1 });
  });
  it("no serving key for an ineligible partial verdict, a complete one or the Python partial shape (no tierA)", () => {
    expect(wire(run(KY_LIKE, false))).not.toHaveProperty("serving");
    expect(wire(run({ "src/a.ts": "export const a = 1;\n" }))).not.toHaveProperty("serving");
    const base = run(KY_LIKE);
    if (base.status !== "partial") throw new Error("expected a partial verdict");
    const { tierA: _dropped, ...py } = base;
    expect(wire(py)).not.toHaveProperty("serving");
  });
});

describe("cacheVerdict and cacheClientVerdict (mirrors) pass the tag identically", () => {
  const verdicts: [string, () => AnalyzeVerdict][] = [
    ["eligible partial", () => run(KY_LIKE)],
    ["ineligible partial (incomplete input)", () => run(KY_LIKE, false)],
    ["complete", () => run({ "src/a.ts": "export const a = 1;\n" })],
  ];
  it.each(verdicts)("%s: same putSnapshot arguments from both", async (_n, make) => {
    const v = make();
    const host = store();
    const client = store();
    const a = await cacheVerdict(host, KEY, v);
    const b = await cacheClientVerdict(client, KEY, asClient(v));
    expect(a).toEqual(b);
    expect(client.putSnapshot).toHaveBeenCalledTimes(host.putSnapshot.mock.calls.length);
    const [hk, hs, ho] = host.putSnapshot.mock.calls[0] as unknown as [SnapshotKey, Map<string, Uint8Array>, unknown];
    const [ck, cs, co] = client.putSnapshot.mock.calls[0] as unknown as [SnapshotKey, Map<string, Uint8Array>, unknown];
    expect(ck).toEqual(hk);
    // A complete verdict also publishes its CBXR bundle on the client side (refBundle); a partial one is CBXS only on both.
    if (v.status === "partial") expect([...cs.keys()].sort()).toEqual([...hs.keys()].sort());
    else expect([...cs.keys()]).toEqual(expect.arrayContaining([...hs.keys()]));
    expect(co).toEqual(ho);
  });

  it("the eligible partial verdict is published with completeness partial and serving 1; the others without the tag", async () => {
    const s = store();
    await cacheVerdict(s, KEY, run(KY_LIKE));
    expect(s.putSnapshot).toHaveBeenLastCalledWith(KEY, expect.any(Map), { completeness: "partial", serving: 1 });
    await cacheVerdict(s, KEY, run(KY_LIKE, false));
    expect(s.putSnapshot).toHaveBeenLastCalledWith(KEY, expect.any(Map), { completeness: "partial" });
    await cacheVerdict(s, KEY, run({ "src/a.ts": "export const a = 1;\n" }));
    expect(s.putSnapshot).toHaveBeenLastCalledWith(KEY, expect.any(Map));
  });

  it("Python stays not cacheable when partial, tagged or not, in both mirrors", async () => {
    const tagged: ClientVerdict = {
      status: "partial",
      reasons: ["index-partial"],
      shards: [{ path: "a.py", bytes: Uint8Array.of(1) }],
      coverage: { indexed: 1, skipped: 0 },
      serving: 1,
    };
    const s = store();
    expect(await cacheClientVerdict(s, PY_KEY, tagged)).toEqual({ ok: false, reason: "not-cacheable" });
    const v = run(KY_LIKE);
    expect(await cacheVerdict(s, PY_KEY, v)).toEqual({ ok: false, reason: "not-cacheable" });
    expect(s.putSnapshot).not.toHaveBeenCalled();
  });
});
