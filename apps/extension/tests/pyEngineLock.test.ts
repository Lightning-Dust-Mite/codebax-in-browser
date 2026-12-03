import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { type EngineLock, validateLock } from "../scripts/pyEngine.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), "utf8");
const lock = JSON.parse(read("apps/extension/py-engine.lock.json")) as EngineLock;

describe("committed py-engine.lock.json", () => {
  it("is a valid lock (closed vocabulary, justifications, unverified shared-memory status)", () => {
    expect(validateLock(lock)).toEqual([]);
  });

  it("pins the same engine and typeshed hashes as the overlay manifest pins in node-smoke.ts", () => {
    const smoke = read("tools/pyright-browser/src/node-smoke.ts");
    const pin = (file: string): string | undefined =>
      new RegExp(`"${file.replaceAll(".", "\\.")}":\\s*"([0-9a-f]{64})"`).exec(smoke)?.[1];
    expect(pin("codebaxEngine.js")).toBe(lock.files["codebaxEngine.js"].sha256);
    expect(pin("typeshed-stdlib.js")).toBe(lock.files["typeshed-stdlib.js"].sha256);
  });

  it("pins the Pyright version and commit the build driver pins", () => {
    const manifest = read("tools/pyright-browser/src/manifest.ts");
    expect(/PYRIGHT_TAG = "([^"]+)"/.exec(manifest)?.[1]).toBe(lock.pyright.version);
    expect(/PYRIGHT_COMMIT = "([0-9a-f]{40})"/.exec(manifest)?.[1]).toBe(lock.pyright.commit);
  });

  it("pins the sha256 of every committed overlay source file", () => {
    const dir = path.join(root, "tools/pyright-browser/overlay");
    const files = fs.readdirSync(dir).filter((f) => fs.statSync(path.join(dir, f)).isFile());
    expect(files.sort()).toEqual(Object.keys(lock.overlaySources).sort());
    for (const f of files)
      expect(
        createHash("sha256")
          .update(fs.readFileSync(path.join(dir, f)))
          .digest("hex"),
        f,
      ).toBe(lock.overlaySources[f]);
  });

  it("lists the rspack global helper exactly once", () => {
    const helpers = lock.reviewedFindings.filter((f) => f.detail.startsWith("rspack global helper"));
    expect(helpers.map((h) => h.count)).toEqual([1]);
  });
});
