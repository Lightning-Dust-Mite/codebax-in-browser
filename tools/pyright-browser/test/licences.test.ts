import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { copyLicences, LICENCE_FILES } from "../src/licences.ts";

const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "licences-"));

function fakeCheckout(skip?: string): string {
  const dir = tmp();
  for (const { from } of LICENCE_FILES) {
    if (from === skip) continue;
    fs.mkdirSync(path.dirname(path.join(dir, from)), { recursive: true });
    fs.writeFileSync(path.join(dir, from), `licence text of ${from}\n`);
  }
  return dir;
}

describe("copyLicences", () => {
  it("copies both texts into <out>/licences and nothing into <out>/bundle", () => {
    const checkout = fakeCheckout();
    const out = tmp();
    try {
      fs.mkdirSync(path.join(out, "bundle"));
      expect(copyLicences(checkout, out)).toEqual(["licences/pyright-LICENSE.txt", "licences/typeshed-LICENSE.txt"]);
      const read = (n: string): string => fs.readFileSync(path.join(out, "licences", n), "utf8");
      expect(read("pyright-LICENSE.txt")).toBe("licence text of LICENSE.txt\n");
      expect(read("typeshed-LICENSE.txt")).toContain("typeshed-fallback/LICENSE");
      expect(fs.readdirSync(path.join(out, "bundle"))).toEqual([]);
    } finally {
      fs.rmSync(checkout, { recursive: true, force: true });
      fs.rmSync(out, { recursive: true, force: true });
    }
  });
  it("writes nothing and throws when a source is missing", () => {
    const checkout = fakeCheckout(LICENCE_FILES[1]?.from);
    const out = tmp();
    try {
      expect(() => copyLicences(checkout, out)).toThrow(/refusing/);
      expect(fs.readdirSync(out)).toEqual([]);
    } finally {
      fs.rmSync(checkout, { recursive: true, force: true });
      fs.rmSync(out, { recursive: true, force: true });
    }
  });
  it("refuses an empty source", () => {
    const checkout = fakeCheckout();
    const out = tmp();
    try {
      fs.writeFileSync(path.join(checkout, "LICENSE.txt"), "");
      expect(() => copyLicences(checkout, out)).toThrow(/empty/);
    } finally {
      fs.rmSync(checkout, { recursive: true, force: true });
      fs.rmSync(out, { recursive: true, force: true });
    }
  });
});
