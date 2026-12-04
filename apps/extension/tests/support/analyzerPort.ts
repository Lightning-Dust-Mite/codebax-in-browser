// Test doubles for the analyzer protocol port: an in-memory endpoint that records sends and lets a test deliver messages with an
// arbitrary sender, plus builders for valid keys and requests.

import type { AnalyzerPort, MessageSender } from "../../src/analyzer/protocol";
import { SNAPSHOT_SCHEMA_VERSION, type SnapshotKey } from "../../src/snapshot";

export const RUNTIME_ID = "abcdefghijklmnopabcdefghijklmnop";
export const OFFSCREEN_URL = `chrome-extension://${RUNTIME_ID}/offscreen.html`;
export const SW_URL = `chrome-extension://${RUNTIME_ID}/background.js`;
export const FROM_OFFSCREEN: MessageSender = { id: RUNTIME_ID, url: OFFSCREEN_URL };
export const FROM_SW: MessageSender = { id: RUNTIME_ID, url: SW_URL };

export type FakePort = AnalyzerPort & {
  sent: unknown[];
  /** Deliver a message to every subscriber, as the runtime would. */
  deliver(message: unknown, sender: MessageSender): void;
  failNextSend(): void;
};

export function fakePort(): FakePort {
  const handlers = new Set<(m: unknown, s: MessageSender) => void>();
  const sent: unknown[] = [];
  let fail = false;
  return {
    sent,
    send(message) {
      if (fail) {
        fail = false;
        return Promise.reject(new Error("port closed"));
      }
      sent.push(message);
      return Promise.resolve();
    },
    subscribe(h) {
      handlers.add(h);
      return () => void handlers.delete(h);
    },
    deliver(message, sender) {
      for (const h of [...handlers]) h(message, sender);
    },
    failNextSend() {
      fail = true;
    },
  };
}

export function key(sha = "a".repeat(40)): SnapshotKey {
  return {
    host: "github.com",
    repoId: 7,
    sha,
    configFingerprint: "cfg1",
    analyzer: { id: "ts", version: "1" },
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
  };
}
