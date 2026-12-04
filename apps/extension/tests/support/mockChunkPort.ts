// TEST-ONLY mock of the chunk's message port (CIB-31 slice B). It stands in for the service worker: every message is validated by the
// REAL request parser (a malformed one is answered `bad-href`, as the worker does, and never reaches the handler) and the reply is
// whatever the test's handler builds. It must never be imported by production code: `lazy/testOnlySeal.test.ts` fails on that.

import type { ChunkPort, ChunkRequest } from "../../src/lazy/port";
import { parseShardRequest } from "../../src/messages";
import { parseUsagesRequest } from "../../src/usagesMessages";

/** Unique marker: it must appear in no non-test source file. */
export const TEST_ONLY_MARKER = "__CIB_TEST_ONLY_MOCK_PORT__";

export type MockChunkPort = ChunkPort & {
  readonly marker: typeof TEST_ONLY_MARKER;
  /** Every message passed to sendMessage, as given. */
  readonly sent: unknown[];
};

export function mockChunkPort(handler: (request: ChunkRequest) => unknown): MockChunkPort {
  const sent: unknown[] = [];
  return {
    marker: TEST_ONLY_MARKER,
    sent,
    async sendMessage(m) {
      sent.push(m);
      const wire: unknown = JSON.parse(JSON.stringify(m)); // the channel serialises, as Chromium does
      const kind = (wire as { kind?: unknown } | null)?.kind;
      const parsed = kind === "usages" ? parseUsagesRequest(wire) : kind === "shard" ? parseShardRequest(wire) : null;
      if (parsed === null) return { ok: false, reason: "bad-href" };
      return handler(parsed.request);
    },
  };
}
