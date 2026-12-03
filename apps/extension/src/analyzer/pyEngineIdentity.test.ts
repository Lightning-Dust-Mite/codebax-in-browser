import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PY_ANALYZER } from "./analysisKey";
import { PY_ENGINE_SHA256, PYRIGHT_VERSION } from "./pyEngineIdentity";

const lock = JSON.parse(readFileSync(new URL("../../py-engine.lock.json", import.meta.url), "utf8")) as {
  pyright: { version: string };
  files: Record<string, { sha256: string }>;
};

describe("engine identity is the lock", () => {
  it("takes the engine sha256 and Pyright version from py-engine.lock.json", () => {
    expect(PY_ENGINE_SHA256).toBe(lock.files["codebaxEngine.js"]?.sha256);
    expect(PYRIGHT_VERSION).toBe(lock.pyright.version);
    expect(PY_ENGINE_SHA256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("puts the first 12 hex of the lock's engine hash into the shard analyzer version", () => {
    const sha = lock.files["codebaxEngine.js"]?.sha256 ?? "";
    expect(PY_ANALYZER.version).toBe(`${lock.pyright.version}+${sha.slice(0, 12)}`);
  });
});
