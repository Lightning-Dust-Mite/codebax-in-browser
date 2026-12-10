// Handler behaviour when the TypeScript libs arrive lazily as a promise (CIB-121, ADR-0018 gap G5). Spies only: no compiler, no network.
import { describe, expect, it, vi } from "vitest";
import { FROM_SW, fakePort, key, RUNTIME_ID, SW_URL } from "../../../tests/support/analyzerPort";
import { CHANNEL, PROTOCOL_VERSION } from "../../analyzer/protocol";
import type { AnalyzeVerdict } from "./analyzerHost";
import type { LibFiles } from "./host";
import { startOffscreenHandler } from "./offscreenHandler";

const enc = new TextEncoder();
const files = { kind: "bytes", entries: [{ path: "a.ts", bytes: enc.encode("export const x = 1;\n") }] };
const analyzeMsg = (id: string, language: string): unknown => ({
  channel: CHANNEL,
  v: PROTOCOL_VERSION,
  type: "analyze",
  id,
  key: key(),
  language,
  files,
  inputComplete: true,
});
const cancelMsg = (id: string): unknown => ({ channel: CHANNEL, v: PROTOCOL_VERSION, type: "cancel", id });
const flush = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

function setup(getLibFiles: () => Promise<LibFiles | null>) {
  const port = fakePort();
  const queue: (() => void)[] = [];
  const order: string[] = [];
  const tsAnalyze = vi.fn((r: { files: unknown }): AnalyzeVerdict => {
    order.push("ts");
    void r;
    return { status: "unavailable", reason: "analyzer-error" };
  });
  const pyAnalyze = vi.fn(() => Promise.resolve({ status: "unavailable", reason: "analyzer-error" } as const));
  startOffscreenHandler({
    port,
    runtimeId: RUNTIME_ID,
    swUrl: SW_URL,
    getLibFiles,
    resolveRef: () => null,
    analyze: tsAnalyze,
    python: { analyze: pyAnalyze, cancel: () => false },
    schedule: (fn) => void queue.push(fn),
  });
  const send = async (msg: unknown): Promise<void> => {
    port.deliver(msg, FROM_SW);
    for (const fn of queue.splice(0)) fn();
    await flush();
  };
  return { port, send, tsAnalyze, pyAnalyze };
}

const types = (port: ReturnType<typeof fakePort>, id: string): string[] =>
  port.sent
    .map((m) => m as { id?: string; type?: string })
    .filter((m) => m.id === id)
    .map((m) => m.type as string);

describe("offscreen handler with lazily decoded TypeScript libs", () => {
  it("a Python request never calls getLibFiles", async () => {
    const getLibFiles = vi.fn(() => Promise.resolve(new Map<string, string>()));
    const h = setup(getLibFiles);
    await h.send(analyzeMsg("req-00000001", "python"));
    expect(h.pyAnalyze).toHaveBeenCalledTimes(1);
    expect(getLibFiles).not.toHaveBeenCalled();
  });

  it("a TypeScript request waits for the libs, then runs the analyzer", async () => {
    let release: (l: LibFiles | null) => void = () => undefined;
    const h = setup(() => new Promise((r) => (release = r)));
    await h.send(analyzeMsg("req-00000002", "typescript"));
    expect(h.tsAnalyze).not.toHaveBeenCalled();
    release(new Map());
    await flush();
    expect(h.tsAnalyze).toHaveBeenCalledTimes(1);
  });

  it("a cancel while the libs are decoding is acknowledged at once and the job never runs", async () => {
    let release: (l: LibFiles | null) => void = () => undefined;
    const h = setup(() => new Promise((r) => (release = r)));
    await h.send(analyzeMsg("req-00000003", "typescript"));
    await h.send(cancelMsg("req-00000003"));
    expect(types(h.port, "req-00000003")).toContain("cancel-ack");
    release(new Map());
    await flush();
    expect(h.tsAnalyze).not.toHaveBeenCalled();
    expect(types(h.port, "req-00000003").filter((t) => t === "cancel-ack")).toHaveLength(1);
  });

  it("a Python request is served while a TypeScript request is still waiting for the libs", async () => {
    const h = setup(() => new Promise(() => undefined));
    await h.send(analyzeMsg("req-00000004", "typescript"));
    await h.send(analyzeMsg("req-00000005", "python"));
    expect(types(h.port, "req-00000005")).toContain("result");
    expect(h.tsAnalyze).not.toHaveBeenCalled();
  });

  it("a failed decode (null or rejection) answers libs-unavailable instead of hanging", async () => {
    for (const getLibFiles of [() => Promise.resolve(null), () => Promise.reject(new Error("no libs"))]) {
      const h = setup(getLibFiles);
      await h.send(analyzeMsg("req-00000006", "typescript"));
      expect(h.tsAnalyze).not.toHaveBeenCalled();
      const result = h.port.sent
        .map((m) => m as { type?: string; verdict?: { reason?: string } })
        .find((m) => m.type === "result");
      expect(result?.verdict?.reason).toBe("libs-unavailable");
    }
  });

  it("two concurrent TypeScript requests run in arrival order once the libs are ready", async () => {
    let release: (l: LibFiles | null) => void = () => undefined;
    const shared = new Promise<LibFiles | null>((r) => (release = r)); // the entry memoizes one decode
    const h = setup(() => shared);
    await h.send(analyzeMsg("req-00000007", "typescript"));
    await h.send(analyzeMsg("req-00000008", "typescript"));
    release(new Map());
    await flush();
    expect(h.tsAnalyze).toHaveBeenCalledTimes(2);
    const done = h.port.sent
      .map((m) => m as { id?: string; type?: string })
      .filter((m) => m.type === "result")
      .map((m) => m.id);
    expect(done).toEqual(["req-00000007", "req-00000008"]);
  });
});
