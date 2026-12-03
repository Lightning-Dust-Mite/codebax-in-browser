import { describe, expect, it } from "vitest";
// The overlay is built separately and shipped code may not import it; a test may, to pin that the driver's key rules are never looser.
import { snapshotKeyProblem, validateSnapshotKeys } from "../../../../../tools/pyright-browser/overlay/paths";
import { firstInvalidSnapshotKey } from "./driver";

const KEYS = [
  "a.py",
  "dir/b.pyi",
  "café.py",
  "café.py",
  "\u{1F600}.py",
  "a b.py",
  "",
  "/abs.py",
  "../x.py",
  "a/./b.py",
  "a//b.py",
  "a\\b.py",
  "C:x.py",
  "a\u0000b.py",
  "a\u007fb.py",
  "a\u0085b.py",
  "a​b.py",
  "a‮b.py",
  "a﻿b.py",
  "a\ud800b.py",
  `${"x".repeat(1020)}.py`,
  `${"x".repeat(1025)}.py`,
  `${"€".repeat(400)}.py`,
];

describe("driver snapshot key rules versus the overlay's validateSnapshotKeys", () => {
  it.each(KEYS)("a key the driver accepts is accepted by the overlay: %j", (key) => {
    if (firstInvalidSnapshotKey([key]) === undefined) expect(snapshotKeyProblem(key)).toBeUndefined();
  });

  it("agrees that case-only collisions are invalid", () => {
    expect(firstInvalidSnapshotKey(["A.py", "a.py"])).toBeDefined();
    expect(validateSnapshotKeys(["A.py", "a.py"])).toBeDefined();
  });

  it("accepts the same plain snapshot", () => {
    const plain = ["a.py", "pkg/__init__.py", "pkg/mod.pyi"];
    expect(firstInvalidSnapshotKey(plain)).toBeUndefined();
    expect(validateSnapshotKeys(plain)).toBeUndefined();
  });
});
