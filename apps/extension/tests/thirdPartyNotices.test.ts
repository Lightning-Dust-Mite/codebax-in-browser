import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  components,
  NOTICES_FILE,
  type NoticesLockHolder,
  noticesProblems,
  pinsOf,
  readThirdParty,
  renderNotices,
  sourceFiles,
  THIRD_PARTY_DIR,
  writeNotices,
} from "../scripts/thirdPartyNotices.ts";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const committedLock = (): NoticesLockHolder =>
  JSON.parse(fs.readFileSync(path.join(pkgRoot, "py-engine.lock.json"), "utf8")) as NoticesLockHolder;

const made: string[] = [];
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "notices-test-"));
  made.push(d);
  return d;
};
afterEach(() => {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

/** A copy of the committed licence texts, for tests that change one. */
function copyThirdParty(): string {
  const dir = tmp();
  for (const f of fs.readdirSync(THIRD_PARTY_DIR)) fs.copyFileSync(path.join(THIRD_PARTY_DIR, f), path.join(dir, f));
  return dir;
}

/** A build output holding the notices exactly as the build step writes them. */
function builtOutput(lock = committedLock()): string {
  const out = tmp();
  expect(writeNotices(out, lock).ok).toBe(true);
  return out;
}

describe("committed notices inputs", () => {
  it("passes the check on the output the build step writes", () => {
    const r = noticesProblems(builtOutput(), committedLock());
    expect(r.problems).toEqual([]);
    expect(r.lines.join("\n")).toContain(NOTICES_FILE);
  });

  it("names every committed licence text and no other file", () => {
    const pins = pinsOf(committedLock());
    if (typeof pins === "string") throw new Error(pins);
    expect(fs.readdirSync(THIRD_PARTY_DIR).sort()).toEqual(sourceFiles(pins));
  });

  it("carries the engine, the typeshed stubs and the compiler, each with its licence text", () => {
    const pins = pinsOf(committedLock());
    if (typeof pins === "string") throw new Error(pins);
    const text = renderNotices(pins, (f) => readThirdParty(f));
    expect(text).toContain(`Pyright ${pins.pyrightVersion} (commit ${pins.pyrightCommit})`);
    expect(text).toContain(`commit ${pins.typeshedCommit}`);
    expect(text).toContain("TypeScript 5.9.3");
    expect(text).toContain("Apache License");
    expect(text).toContain("Permission is hereby granted, free of charge");
    for (const c of components(pins)) expect(text).toContain(`${c.name} ${c.version}`);
  });

  it("is deterministic: LF only, no timestamp, one trailing newline", () => {
    const pins = pinsOf(committedLock());
    if (typeof pins === "string") throw new Error(pins);
    const a = renderNotices(pins, (f) => readThirdParty(f));
    expect(renderNotices(pins, (f) => readThirdParty(f))).toBe(a);
    expect(a).not.toContain("\r");
    expect(a.endsWith("\n")).toBe(true);
    expect(a.endsWith("\n\n")).toBe(false);
    expect(a).not.toMatch(/\b20\d\d-\d\d-\d\dT/);
  });
});

describe("noticesProblems fails closed", () => {
  it("fails when the notices file is missing", () => {
    const out = builtOutput();
    fs.rmSync(path.join(out, NOTICES_FILE));
    expect(noticesProblems(out, committedLock()).problems.join("\n")).toContain(
      `${NOTICES_FILE} is missing from the build output`,
    );
  });

  it("fails when the notices file has one changed byte of the same size", () => {
    const out = builtOutput();
    const file = path.join(out, NOTICES_FILE);
    const bytes = fs.readFileSync(file);
    const at = bytes.indexOf("MIT");
    bytes[at] = bytes[at] === 0x4d ? 0x4e : 0x4d;
    fs.writeFileSync(file, bytes);
    const problems = noticesProblems(out, committedLock()).problems.join("\n");
    expect(problems).toContain("in the build output has sha256");
    expect(problems).not.toContain("bytes, locked");
  });

  it("fails when the notices file is empty", () => {
    const out = builtOutput();
    fs.writeFileSync(path.join(out, NOTICES_FILE), "");
    expect(noticesProblems(out, committedLock()).problems.length).toBeGreaterThan(0);
  });

  it("fails when the notices file is a symlink", () => {
    const out = builtOutput();
    const real = path.join(tmp(), "real.txt");
    fs.copyFileSync(path.join(out, NOTICES_FILE), real);
    fs.rmSync(path.join(out, NOTICES_FILE));
    fs.symlinkSync(real, path.join(out, NOTICES_FILE));
    expect(noticesProblems(out, committedLock()).problems.join("\n")).toContain("is not a regular file");
  });

  it("fails when a committed licence text differs from its locked hash", () => {
    const dir = copyThirdParty();
    fs.appendFileSync(path.join(dir, "pyright-LICENSE.txt"), "extra\n");
    const out = builtOutput();
    const problems = noticesProblems(out, committedLock(), dir).problems.join("\n");
    expect(problems).toContain("third-party/pyright-LICENSE.txt: sha256");
  });

  it("fails when a licence text is missing", () => {
    const dir = copyThirdParty();
    fs.rmSync(path.join(dir, "typeshed-LICENSE.txt"));
    const problems = noticesProblems(builtOutput(), committedLock(), dir).problems.join("\n");
    expect(problems).toContain("third-party/typeshed-LICENSE.txt");
  });

  it("fails when the lock has no notices section", () => {
    const { notices: _notices, ...lock } = committedLock();
    expect(noticesProblems(builtOutput(), lock).problems.join("\n")).toContain("notices is missing");
    expect(writeNotices(tmp(), lock).ok).toBe(false);
  });

  it("fails when the Pyright pin moves without a new notices hash", () => {
    const lock = committedLock();
    const moved = { ...lock, pyright: { ...lock.pyright, version: "1.1.416" } };
    expect(noticesProblems(builtOutput(), moved).problems.join("\n")).toContain("sha256");
  });

  it("fails when the lock lists a licence text no component uses", () => {
    const lock = committedLock();
    if (lock.notices === undefined) throw new Error("lock has no notices");
    const sources = { ...lock.notices.sources, "stray.txt": "0".repeat(64) };
    const extra = { ...lock, notices: { ...lock.notices, sources } };
    expect(noticesProblems(builtOutput(), extra).problems.join("\n")).toContain("stray.txt");
  });
});

describe("build wiring", () => {
  it("runs the notices step after copyPyEngine and before check-built", () => {
    const raw = fs.readFileSync(path.join(pkgRoot, "package.json"), "utf8");
    const pkg = JSON.parse(raw) as { scripts: { build: string } };
    const steps = pkg.scripts.build.split("&&").map((s) => s.trim());
    const at = (s: string): number => steps.findIndex((x) => x.includes(s));
    expect(at("scripts/copyPyEngine.ts")).toBeGreaterThan(at("wxt build"));
    expect(at("scripts/thirdPartyNotices.ts")).toBeGreaterThan(at("scripts/copyPyEngine.ts"));
    expect(at("scripts/check-built.ts")).toBeGreaterThan(at("scripts/thirdPartyNotices.ts"));
  });

  it("has check-built judge the notices and add their problems to the build errors", () => {
    const text = fs.readFileSync(path.join(pkgRoot, "scripts", "check-built.ts"), "utf8");
    expect(text).toContain("noticesProblems(");
    expect(text).toContain("offscreenErrors.push(...notices.problems)");
  });
});
